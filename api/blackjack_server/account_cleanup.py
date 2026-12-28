"""Idempotent account deletion callback for Cards Private v1 contract.

Invoked by `POST /_internal/games/v1/blackjack/delete-user`:
- Records persistent tombstone in `blackjack_deleted_accounts`.
- Hard-deletes user's `blackjack_hand_results`, `blackjack_practice_stats`, and `blackjack_achievement_unlocks`.
- Anonymizes `blackjack_receipts` principal to `"deleted"`.
- Scrubs and departs user from all `blackjack_rooms` (closing solo rooms or empty lobbies,
  converting active multiplayer seats to departed bots without deadlocking the table).
- Commits atomically BEFORE disconnecting sockets or broadcasting updates.
"""

from __future__ import annotations

import copy
import secrets

from . import bots, engine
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
from .storage_cleanup import mark_closed
from .time_utils import utcnow


def delete_user_data(user_id: int, request_id: str, runtime) -> dict:
    actor_key = f"account:{user_id}"
    touched_rooms: list[dict] = []

    with runtime.lock:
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
                if updated.get("mode") == "solo":
                    for s in updated["seats"]:
                        if s.get("userId") == user_id or s.get("actorKey") == actor_key:
                            _scrub_seat(s)
                    mark_closed(updated, "account_deleted")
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
                else:
                    # Active or closed online table
                    affected_seat_ids = []
                    for s in updated["seats"]:
                        if s.get("userId") == user_id or s.get("actorKey") == actor_key:
                            affected_seat_ids.append(s["id"])
                            _scrub_seat(s)

                    remaining_humans = [
                        s
                        for s in updated["seats"]
                        if not s.get("isBot") and not s.get("left")
                    ]
                    if updated.get("hostActorKey") == actor_key and remaining_humans:
                        updated["hostActorKey"] = remaining_humans[0]["actorKey"]

                    if not remaining_humans and not updated.get("closed"):
                        mark_closed(updated, "empty")
                        row.status = "closed"
                    elif not updated.get("closed"):
                        # Unblock any pending insurance or betting deadlock
                        for sid in affected_seat_ids:
                            if updated.get("phase") == "insurance":
                                updated = engine.resolve_insurance_decision(updated, sid, False)
                        if updated.get("phase") == "betting":
                            if isinstance(updated.get("bettingViewSeatIds"), list):
                                updated["bettingViewSeatIds"] = [
                                    sid
                                    for sid in updated["bettingViewSeatIds"]
                                    if sid not in affected_seat_ids
                                ]
                            any_locked = any(
                                not s["isBot"] and not s.get("left") and s.get("betLocked")
                                for s in updated["seats"]
                            )
                            all_locked = all(
                                s["isBot"]
                                or s.get("left")
                                or s["bankroll"] < engine.MIN_BET
                                or s.get("betLocked")
                                for s in updated["seats"]
                            )
                            if any_locked and all_locked:
                                tc = bots.compute_hi_lo_true_count(
                                    updated["shoe"], updated["dealer"]["cards"]
                                )
                                for s in updated["seats"]:
                                    if s["isBot"] and not s.get("betLocked"):
                                        bet = bots.choose_bot_wager(s, true_count=tc)
                                        s["bet"] = bet
                                        s["lastBet"] = bet or s["lastBet"]
                                        s["betLocked"] = bet >= engine.MIN_BET
                                updated = engine.begin_deal_round(updated)
                        runtime.schedule_next_work(updated)

                updated["revision"] = int(updated.get("revision", 0)) + 1

            row.payload = updated
            row.updated_at = now
            touched_rooms.append(updated)

        db.session.commit()

    # Post-commit side effects: disconnect user's sockets & broadcast updates to other players
    runtime.disconnect_actor(actor_key, reason="account_deleted")
    for room_data in touched_rooms:
        runtime.publish(room_data)

    return {
        "version": 1,
        "deleted": True,
        "request_id": request_id,
    }


def _scrub_seat(seat: dict) -> None:
    seat["actorKey"] = f"deleted:{secrets.token_hex(6)}"
    seat["userId"] = None
    seat["guestKey"] = None
    seat["name"] = "deletedplayer"
    seat["displayName"] = "Deleted player"
    seat["iconKey"] = "user"
    seat["cardBack"] = "midnight-espresso"
    seat["isBot"] = True
    seat["left"] = True
    seat["history"] = []
    seat.setdefault("botStyle", "steady")
