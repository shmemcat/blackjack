"""Idempotent account deletion callback for Cards Private v1 contract.

Invoked by `POST /_internal/games/v1/blackjack/delete-user`:
- Records persistent tombstone in `blackjack_deleted_accounts`.
- Hard-deletes user's `blackjack_hand_results`, `blackjack_practice_stats`, `blackjack_wallets`,
  and `blackjack_achievement_unlocks`.
- Anonymizes `blackjack_receipts` principal to `"deleted"`.
- Scrubs and departs user from all `blackjack_rooms` through wallet-synced runtime departure:
  closes solo rooms or empty tables (force-settling any unsettled round first), removes idle
  multiplayer seats immediately, and scrubs mid-hand multiplayer seats with `isBot=False, left=True`
  so they auto-stand and strip on the next round without becoming ghost bots.
- Commits atomically BEFORE disconnecting sockets or broadcasting updates.
"""

from __future__ import annotations

import copy
import secrets

from .models import (
    AchievementUnlock,
    DeletedAccount,
    HandResult,
    PracticeStats,
    Receipt,
    Room,
    Wallet,
    db,
)
from .statistics import _stats_write_lock
from .storage_cleanup import mark_closed
from .time_utils import utcnow


def delete_user_data(user_id: int, request_id: str, runtime) -> dict:
    actor_key = f"account:{user_id}"
    touched_rooms: list[dict] = []
    achievements_to_emit: list[dict[int, list[dict]]] = []

    with runtime.lock, _stats_write_lock:
        existing = db.session.get(DeletedAccount, user_id)
        if existing is not None:
            return {
                "version": 1,
                "deleted": True,
                "request_id": existing.request_id,
            }

        now = utcnow()
        db.session.add(
            DeletedAccount(
                user_id=user_id,
                request_id=request_id,
                deleted_at=now,
            )
        )

        # Hard-delete all user-owned stats, practice records, wallet, and achievement unlocks
        HandResult.query.filter_by(user_id=user_id).delete(synchronize_session=False)
        PracticeStats.query.filter_by(user_id=user_id).delete(synchronize_session=False)
        AchievementUnlock.query.filter_by(user_id=user_id).delete(synchronize_session=False)
        Wallet.query.filter_by(user_id=user_id).delete(synchronize_session=False)
        Wallet.query.filter_by(actor_key=actor_key).delete(synchronize_session=False)

        # Anonymize command receipts
        Receipt.query.filter_by(principal=actor_key).update(
            {"principal": "deleted"}, synchronize_session=False
        )

        # Clear any pending disconnect-departure timers and cached actor prefs for this actor
        for dep_key in [k for k in runtime.seat_departures if k[1] == actor_key]:
            runtime.seat_departures.pop(dep_key, None)
        if hasattr(runtime, "forget_actor_prefs"):
            runtime.forget_actor_prefs(actor_key)
        else:
            runtime.actor_utc_offsets.pop(actor_key, None)
            runtime.actor_time_zones.pop(actor_key, None)
        if hasattr(runtime, "limiter") and hasattr(runtime.limiter, "_events"):
            runtime.limiter._events.pop(actor_key, None)

        # Scrub and depart active/lobby/closed rooms
        rooms = Room.query.all()
        for row in rooms:
            data = row.payload or {}
            seats = data.get("seats") or []
            matched = any(
                s.get("userId") == user_id or s.get("actorKey") == actor_key
                for s in seats
            )
            has_meta = (
                actor_key in (data.get("removed") or {})
                or (
                    isinstance(data.get("createRequest"), list)
                    and len(data["createRequest"]) >= 1
                    and data["createRequest"][0] == actor_key
                )
            )
            if not matched and not has_meta:
                continue

            updated = copy.deepcopy(data)
            removed_map = updated.get("removed")
            if isinstance(removed_map, dict):
                removed_map.pop(actor_key, None)
            if (
                isinstance(updated.get("createRequest"), list)
                and updated["createRequest"]
                and updated["createRequest"][0] == actor_key
            ):
                updated.pop("createRequest", None)

            if matched:
                if updated.get("closed") or updated.get("_storage_pruned"):
                    for s in updated["seats"]:
                        if s.get("userId") == user_id or s.get("actorKey") == actor_key:
                            _scrub_seat(s, mark_left=True)
                    updated["revision"] = int(updated.get("revision", 0)) + 1
                elif updated.get("mode") == "solo":
                    for s in updated["seats"]:
                        if s.get("userId") == user_id or s.get("actorKey") == actor_key:
                            _scrub_seat(s, mark_left=True)
                    mark_closed(updated, "account_deleted")
                    updated["revision"] = int(updated.get("revision", 0)) + 1
                    row.status = "closed"
                elif updated.get("status") == "lobby":
                    remaining = [
                        s
                        for s in updated["seats"]
                        if not (s.get("userId") == user_id or s.get("actorKey") == actor_key)
                    ]
                    updated["seats"] = remaining
                    if not remaining:
                        mark_closed(updated, "empty")
                        row.status = "closed"
                    elif updated.get("hostActorKey") == actor_key:
                        updated["hostActorKey"] = remaining[0]["actorKey"]
                    updated["revision"] = int(updated.get("revision", 0)) + 1
                else:
                    # Active online table: scrub PII first (so wallet sync ignores the deleted
                    # seat and never recreates its wallet), then route departure through runtime
                    # so peer wallets sync, activeSeatIndex adjusts, and mid-hand seats auto-stand.
                    while True:
                        idx = next(
                            (
                                i
                                for i, s in enumerate(updated["seats"])
                                if s.get("userId") == user_id or s.get("actorKey") == actor_key
                            ),
                            None,
                        )
                        if idx is None:
                            break
                        seat = updated["seats"][idx]
                        was_left = bool(seat.get("left"))
                        _scrub_seat(seat, mark_left=was_left)
                        if updated.get("hostActorKey") == actor_key:
                            updated["hostActorKey"] = seat["actorKey"]
                        if not was_left and not updated.get("closed"):
                            updated, _ = runtime._depart_seat(updated, idx, ban_by_host=False)
                        else:
                            seat["left"] = True
                            updated["revision"] = int(updated.get("revision", 0)) + 1

                    remaining_humans = [
                        s
                        for s in updated["seats"]
                        if not s.get("isBot") and not s.get("left")
                    ]
                    if not remaining_humans and not updated.get("closed"):
                        if updated.get("phase") in (
                            "dealing",
                            "insurance",
                            "player_turn",
                            "dealer_turn",
                        ):
                            updated = runtime._force_settle_round(updated)
                        mark_closed(updated, "empty")
                        updated["revision"] = int(updated.get("revision", 0)) + 1
                    elif remaining_humans and updated.get("hostActorKey") == actor_key:
                        updated["hostActorKey"] = remaining_humans[0]["actorKey"]

                    newly = runtime._record_settled_round_if_needed(updated)
                    if newly:
                        achievements_to_emit.append(newly)
                    runtime.schedule_next_work(updated)
                    row.status = updated["status"]

            if updated.get("closed") or row.status == "closed":
                if hasattr(runtime, "room_last_poll"):
                    runtime.room_last_poll.pop(row.code, None)

            row.payload = updated
            row.updated_at = now
            touched_rooms.append(updated)

        db.session.commit()

    # Post-commit side effects: disconnect user's sockets & broadcast updates to other players
    runtime.disconnect_actor(actor_key, reason="account_deleted")
    for room_data in touched_rooms:
        runtime.publish(room_data)
    for unlocked_map in achievements_to_emit:
        runtime._emit_achievements(unlocked_map)

    return {
        "version": 1,
        "deleted": True,
        "request_id": request_id,
    }


def _scrub_seat(seat: dict, *, mark_left: bool = False) -> None:
    seat["actorKey"] = f"deleted:{secrets.token_hex(6)}"
    seat["userId"] = None
    seat["guestKey"] = None
    seat["name"] = "deletedplayer"
    seat["displayName"] = "Deleted player"
    seat["iconKey"] = "user"
    seat["cardBack"] = "midnight-espresso"
    seat["isBot"] = False
    if mark_left:
        seat["left"] = True
    seat["history"] = []
    seat.pop("botStyle", None)
