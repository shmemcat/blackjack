"""Single-worker Blackjack runtime managing live rooms, permanent wallets, Socket.IO, and move clock.

Architecture:
- Permanent server-authoritative wallets (`blackjack_wallets`): $5,000 for signed-in users,
  $1,000 cookie-scoped temporary stack for guests, local-midnight Daily $1,000 claims.
- Every wager, double, split, insurance bet, and settlement debits/credits the player's
  single shared wallet atomically inside `runtime.lock`.
- Three table modes:
  1. Solo (`mode="solo", botCount=0`): 1 human vs Dealer.
  2. Versus Bots (`mode="solo", botCount=1..5`): 1 human + canned bots.
  3. Online (`mode="online", capacity=6`): 6-seat human-only drop-in/drop-out table (no waiting lobby).
- Online tables auto-leave after a short disconnect grace window so other players are never
  stalled, auto-standing and settling any in-progress hand so bankroll always settles accurately.
- Solo tables (1v1 and Versus Bots) stay open across socket disconnects (e.g., mobile app/tab
  switching or locking the phone) and close on explicit leave, navigation away, or prolonged
  inactivity.
"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import math
import secrets
import threading
import time
from collections import OrderedDict

from . import bots, engine, wallets
from .game_limits import CreationLimiter, ensure_capacity
from .models import DeletedAccount, Receipt, Room, db
from .statistics import persist_bankroll_milestones, record_settled_round
from .storage_cleanup import CLEANUP_INTERVAL_SECONDS, cleanup_closed_rooms, mark_closed
from .time_utils import utcnow

logger = logging.getLogger(__name__)

NAMESPACE = "/blackjack"
SOCKET_PATH = "/blackjack/socket.io"
ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
DEFAULT_DISCONNECT_LEAVE_SECONDS = 8.0
MAX_ACTOR_PREF_ENTRIES = 2048
FORCE_SETTLE_MAX_STEPS = 400
FORCE_SETTLE_STAND_THRESHOLD = 320

DEFAULT_TIMINGS = {
    "tick": 0.1,
    "bot_bet": 0.42,
    "deal_shuffle": 1.5,
    "deal_step_solo": 0.21,
    "deal_step_online": 0.18,
    "deal_land": 0.52,
    "bot_turn": 0.9,
    "peer_cue_stand": 0.65,
    "peer_cue_hit": 0.75,
    "peer_cue_double": 0.8,
    "peer_cue_split": 0.85,
    "dealer_flip": 0.62,
    "dealer_hit": 0.96,
}

ACTIONS = (
    "leave",
    "remove_player",
    "watch_table",
    "take_seat",
    "add_chip",
    "clear_bet",
    "rebet",
    "lock_bet",
    "unlock_bet",
    "hit",
    "stand",
    "double",
    "split",
    "insurance_take",
    "insurance_decline",
    "next_round",
)


class Rejected(ValueError):
    def __init__(
        self,
        message: str,
        code: str = "INVALID_MOVE",
        status: int = 400,
        reason: str | None = None,
        state: dict | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.status = status
        self.reason = reason
        self.state = state


def _generate_code() -> str:
    for _ in range(32):
        code = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(6))
        if db.session.get(Room, code) is None:
            return code
    raise RuntimeError("Unable to allocate unique room code")


def _fingerprint(payload: dict) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


def _user_id_from_actor_key(actor_key: str) -> int | None:
    if actor_key.startswith("account:"):
        try:
            return int(actor_key.split(":", 1)[1])
        except ValueError:
            return None
    return None


class BlackjackRuntime:
    def __init__(self, app, socketio):
        self.app = app
        self.socketio = socketio
        self.lock = threading.RLock()
        self.limiter = CreationLimiter()
        self.connections: dict[str, tuple[str, str]] = {}  # sid -> (code, actor_key)
        self.spectators: dict[str, tuple[str, str]] = {}  # sid -> (code, actor_key)
        self.user_sockets: dict[str, set[str]] = {}  # actor_key -> {sid}
        self.actor_profiles: OrderedDict[str, dict[str, str]] = OrderedDict()  # actor_key -> {"name", "icon"}
        self.seat_departures: dict[tuple[str, str], float] = {}
        self.room_last_poll: dict[str, float] = {}  # code -> last HTTP poll / subscribe unix ts
        self.actor_utc_offsets: OrderedDict[str, int] = OrderedDict()
        self.actor_time_zones: OrderedDict[str, str | None] = OrderedDict()
        self.worker: threading.Thread | None = None
        self.stop_event = threading.Event()
        self.next_storage_cleanup = time.monotonic() + CLEANUP_INTERVAL_SECONDS

    def timings(self) -> dict[str, float]:
        configured = self.app.config.get("BLACKJACK_TIMINGS") or {}
        return {**DEFAULT_TIMINGS, **configured}

    def disconnect_leave_seconds(self) -> float:
        configured = self.app.config.get("BLACKJACK_DISCONNECT_LEAVE_SECONDS")
        if configured is not None:
            return float(configured)
        return DEFAULT_DISCONNECT_LEAVE_SECONDS

    def start_worker(self) -> None:
        if self.worker is not None and self.worker.is_alive():
            return
        self.stop_event.clear()
        self.worker = threading.Thread(
            target=self._loop, name="blackjack-clock", daemon=True
        )
        self.worker.start()

    def stop_worker(self) -> None:
        self.stop_event.set()
        if self.worker is not None and self.worker.is_alive():
            self.worker.join(timeout=2.0)

    def _loop(self) -> None:
        with self.app.app_context():
            try:
                self.cleanup_storage()
            except Exception:
                db.session.rollback()
                logger.exception("Initial Blackjack storage cleanup failed")
            finally:
                db.session.remove()
            while not self.stop_event.is_set():
                try:
                    self.tick()
                except Exception:
                    db.session.rollback()
                    logger.exception("Blackjack clock tick failed")
                finally:
                    db.session.remove()
                self.stop_event.wait(self.timings()["tick"])

    def recover_on_startup(self) -> int:
        """Close any open rooms left over from a prior process, settling active hands first."""
        closed = 0
        with self.lock:
            connected_codes = {code for code, _ in self.connections.values()}
            rows = Room.query.filter(Room.status != "closed").all()
            for row in rows:
                if row.code in connected_codes:
                    continue
                data = copy.deepcopy(row.payload or {})
                if data.get("_storage_pruned") or data.get("closed"):
                    continue
                if data.get("status") == "playing":
                    data = self._force_settle_round(data)
                mark_closed(data, "empty")
                self.room_last_poll.pop(row.code, None)
                data["revision"] = int(data.get("revision", 0)) + 1
                row.status = "closed"
                row.payload = data
                row.updated_at = utcnow()
                closed += 1
            if closed:
                db.session.commit()
        return closed

    def cleanup_storage(self, now: float | None = None) -> dict:
        with self.lock:
            result = cleanup_closed_rooms(self, now=now)
            self._prune_inactive_actor_profiles()
            self.next_storage_cleanup = time.monotonic() + CLEANUP_INTERVAL_SECONDS
            return result

    def _assert_not_deleted(self, actor: dict) -> None:
        user = actor.get("user")
        if user is not None and db.session.get(DeletedAccount, user.id) is not None:
            raise Rejected(
                "This account is no longer available.",
                code="ACCOUNT_DELETED",
                status=401,
            )

    def _remember_actor_prefs(
        self,
        actor_key: str,
        *,
        utc_offset: int | None = None,
        time_zone: str | None = None,
    ) -> None:
        if utc_offset is not None:
            self.actor_utc_offsets[actor_key] = utc_offset
            self.actor_utc_offsets.move_to_end(actor_key)
            while len(self.actor_utc_offsets) > MAX_ACTOR_PREF_ENTRIES:
                self.actor_utc_offsets.popitem(last=False)
        if time_zone is not None:
            self.actor_time_zones[actor_key] = time_zone
            self.actor_time_zones.move_to_end(actor_key)
            while len(self.actor_time_zones) > MAX_ACTOR_PREF_ENTRIES:
                self.actor_time_zones.popitem(last=False)

    def forget_actor_prefs(self, actor_key: str) -> None:
        self.actor_utc_offsets.pop(actor_key, None)
        self.actor_time_zones.pop(actor_key, None)
        self.actor_profiles.pop(actor_key, None)

    def _active_socket_actors(self) -> set[str]:
        active = {actor_key for _, actor_key in self.connections.values()}
        active.update(actor_key for _, actor_key in self.spectators.values())
        return active

    def _prune_inactive_actor_profiles(self) -> int:
        active = self._active_socket_actors()
        stale = [key for key in self.actor_profiles if key not in active]
        for key in stale:
            self.actor_profiles.pop(key, None)
        return len(stale)

    def _set_actor_profile(self, actor_key: str, name: str, icon: str) -> None:
        self.actor_profiles[actor_key] = {
            "name": name,
            "icon": icon,
        }
        self.actor_profiles.move_to_end(actor_key)
        if len(self.actor_profiles) > MAX_ACTOR_PREF_ENTRIES:
            active = self._active_socket_actors()
            for candidate in list(self.actor_profiles.keys()):
                if len(self.actor_profiles) <= MAX_ACTOR_PREF_ENTRIES:
                    break
                if candidate not in active:
                    self.actor_profiles.pop(candidate, None)

    def _remember_actor_profile(self, actor: dict) -> None:
        user = actor.get("user")
        if user is not None:
            self._set_actor_profile(
                actor["key"],
                user.username,
                user.profile_icon or "user",
            )

    def _remember_seat_profile(self, seat: dict) -> None:
        actor_key = seat.get("actorKey")
        if isinstance(actor_key, str) and actor_key.startswith("account:"):
            self._set_actor_profile(
                actor_key,
                seat.get("displayName") or "Player",
                seat.get("iconKey") or "user",
            )

    def spectators_view(self, data: dict, viewer_actor_key: str) -> dict:
        if (
            data.get("mode") != "online"
            or data.get("status") != "playing"
            or data.get("closed")
            or data.get("_storage_pruned")
        ):
            return {"users": [], "guestCount": 0}

        code = data.get("code")
        seated_actors = {
            s.get("actorKey")
            for s in data.get("seats", [])
            if not s.get("isBot") and not s.get("left")
        }
        seen_actors: set[str] = set()
        users: list[dict] = []
        guest_count = 0

        for c, actor_key in self.spectators.values():
            if c != code or actor_key in seated_actors or actor_key in seen_actors:
                continue
            seen_actors.add(actor_key)
            if actor_key.startswith("account:"):
                prof = self.actor_profiles.get(actor_key)
                if prof is not None:
                    self.actor_profiles.move_to_end(actor_key)
                users.append(
                    {
                        "name": (prof or {}).get("name") or "Player",
                        "icon": (prof or {}).get("icon") or "user",
                        "you": actor_key == viewer_actor_key,
                    }
                )
            else:
                guest_count += 1

        users.sort(key=lambda u: (not u["you"], u["name"].casefold(), u["name"]))
        return {"users": users, "guestCount": guest_count}

    def _connected_actors(self, code: str) -> set[str]:
        return {actor for c, actor in self.connections.values() if c == code}

    def _get_row(self, code: str) -> Room:
        clean = str(code or "").strip().upper()
        row = db.session.get(Room, clean)
        if not row:
            raise Rejected("This table was not found.", code="NOT_FOUND", status=404)
        return row

    def _find_seat_index(self, data: dict, actor_key: str) -> int:
        for idx, seat in enumerate(data["seats"]):
            if seat["actorKey"] == actor_key and not seat.get("left") and not seat["isBot"]:
                return idx
        reason = (data.get("removed") or {}).get(actor_key)
        raise Rejected(
            "You are not seated at this table.",
            code="NOT_SEATED",
            status=403,
            reason=reason,
        )

    def _viewer_seat_index(self, data: dict, actor_key: str) -> int | None:
        try:
            return self._find_seat_index(data, actor_key)
        except Rejected:
            if (
                data.get("mode") == "online"
                and data.get("status") == "playing"
                and not data.get("_storage_pruned")
                and actor_key not in (data.get("removed") or {})
            ):
                return None
            raise

    def _sync_seats_from_wallets(self, data: dict) -> None:
        for seat in data.get("seats", []):
            if wallets.is_wallet_actor(seat):
                w = wallets.get_or_create_wallet(
                    seat["actorKey"], user_id=seat.get("userId")
                )
                seat["bankroll"] = wallets.wallet_balance_dollars(w)

    def _run_engine_with_wallets(self, data: dict, fn) -> dict:
        self._sync_seats_from_wallets(data)
        before_bankrolls = {
            s["id"]: float(s["bankroll"])
            for s in data.get("seats", [])
            if wallets.is_wallet_actor(s)
        }
        updated = fn(data)
        for s in updated.get("seats", []):
            if wallets.is_wallet_actor(s) and s["id"] in before_bankrolls:
                delta = engine.round_money(float(s["bankroll"]) - before_bankrolls[s["id"]])
                if delta < 0:
                    w = wallets.debit_wallet(
                        s["actorKey"], -delta, user_id=s.get("userId")
                    )
                elif delta > 0:
                    w = wallets.credit_wallet(
                        s["actorKey"], delta, user_id=s.get("userId")
                    )
                else:
                    w = wallets.get_or_create_wallet(
                        s["actorKey"], user_id=s.get("userId")
                    )
                s["bankroll"] = wallets.wallet_balance_dollars(w)
        return updated

    def _auto_stand_departed_turns(self, data: dict) -> dict:
        guard = 0
        while data.get("phase") == "player_turn" and guard < 40:
            idx = data.get("activeSeatIndex", 0)
            if not (0 <= idx < len(data["seats"])):
                break
            active = data["seats"][idx]
            if not active.get("left") or active.get("isBot"):
                break
            sid = active["id"]
            data = self._run_engine_with_wallets(
                data, lambda d, seat_id=sid: engine.apply_stand(d, seat_id, track_strategy=False)
            )
            guard += 1
        return data

    def _force_settle_round(self, data: dict) -> dict:
        """Resolve any active hand to settlement (auto-standing humans) and settle wallets."""
        if data.get("phase") not in ("dealing", "insurance", "player_turn", "dealer_turn"):
            return data
        for step in range(FORCE_SETTLE_MAX_STEPS):
            phase = data.get("phase")
            if phase == "dealing":
                data = self._run_engine_with_wallets(data, engine.advance_deal_step)
            elif phase == "insurance":
                pending = next(
                    (
                        s["id"]
                        for s in data["seats"]
                        if s.get("hands") and not s.get("insuranceDecided")
                    ),
                    None,
                )
                if not pending:
                    break
                data = self._run_engine_with_wallets(
                    data,
                    lambda d, sid=pending: engine.resolve_insurance_decision(d, sid, False),
                )
            elif phase == "player_turn":
                idx = data.get("activeSeatIndex", 0)
                if not (0 <= idx < len(data["seats"])):
                    break
                active = data["seats"][idx]
                sid = active["id"]
                prev_rev = data.get("revision")
                if active.get("isBot") and step < FORCE_SETTLE_STAND_THRESHOLD:
                    tc = bots.compute_hi_lo_true_count(data["shoe"], data["dealer"]["cards"])
                    move = bots.choose_bot_action(
                        active,
                        engine.get_dealer_upcard(data["dealer"]),
                        true_count=tc,
                    )
                    if move == "hit":
                        data = self._run_engine_with_wallets(
                            data, lambda d, s=sid: engine.apply_hit(d, s, track_strategy=False)
                        )
                    elif move == "double":
                        data = self._run_engine_with_wallets(
                            data, lambda d, s=sid: engine.apply_double(d, s, track_strategy=False)
                        )
                    elif move == "split":
                        data = self._run_engine_with_wallets(
                            data, lambda d, s=sid: engine.apply_split(d, s, track_strategy=False)
                        )
                    else:
                        data = self._run_engine_with_wallets(
                            data, lambda d, s=sid: engine.apply_stand(d, s, track_strategy=False)
                        )
                    if data.get("revision") == prev_rev:
                        data = self._run_engine_with_wallets(
                            data, lambda d, s=sid: engine.apply_stand(d, s, track_strategy=False)
                        )
                else:
                    # Human hands (and bots once approaching the step bound) stand deterministically
                    data = self._run_engine_with_wallets(
                        data, lambda d, s=sid: engine.apply_stand(d, s, track_strategy=False)
                    )
                if data.get("revision") == prev_rev:
                    break
            elif phase == "dealer_turn":
                data = self._run_engine_with_wallets(data, engine.advance_dealer_step)
            else:
                break

        # Deterministic fallback if the main loop exited before reaching settlement
        if data.get("phase") != "settled":
            for _ in range(64):
                if data.get("phase") != "dealing":
                    break
                data = self._run_engine_with_wallets(data, engine.advance_deal_step)
            for _ in range(16):
                if data.get("phase") != "insurance":
                    break
                pending = next(
                    (
                        s["id"]
                        for s in data["seats"]
                        if s.get("hands") and not s.get("insuranceDecided")
                    ),
                    None,
                )
                if not pending:
                    break
                data = self._run_engine_with_wallets(
                    data,
                    lambda d, sid=pending: engine.resolve_insurance_decision(d, sid, False),
                )
            if data.get("phase") == "player_turn":
                for _ in range(64):
                    if data.get("phase") != "player_turn":
                        break
                    idx = data.get("activeSeatIndex", 0)
                    if not (0 <= idx < len(data["seats"])):
                        break
                    sid = data["seats"][idx]["id"]
                    prev_rev = data.get("revision")
                    data = self._run_engine_with_wallets(
                        data, lambda d, s=sid: engine.apply_stand(d, s, track_strategy=False)
                    )
                    if data.get("revision") == prev_rev:
                        break
                if data.get("phase") == "player_turn":
                    for seat in data.get("seats", []):
                        for hand in seat.get("hands", []):
                            if hand.get("status") == "active":
                                hand["status"] = "stood"
                    data = engine.start_dealer_turn(data)
            for _ in range(64):
                if data.get("phase") != "dealer_turn":
                    break
                data = self._run_engine_with_wallets(data, engine.advance_dealer_step)
            if data.get("phase") != "settled":
                data = self._run_engine_with_wallets(data, engine.settle_table_round)

        self._record_settled_round_if_needed(data)
        return data

    def _move_actor_to_spectator(self, code: str, actor_key: str) -> None:
        for sid, (c, a) in list(self.connections.items()):
            if c == code and a == actor_key:
                self.connections.pop(sid, None)
                self.spectators[sid] = (code, actor_key)

    def _move_actor_to_seated(self, code: str, actor_key: str) -> None:
        for sid, (c, a) in list(self.spectators.items()):
            if c == code and a == actor_key:
                self.spectators.pop(sid, None)
                self.connections[sid] = (code, actor_key)

    def _wallet_view_for_actor(
        self,
        actor_key: str,
        *,
        utc_offset: int | None = None,
        time_zone: str | None = None,
    ) -> dict | None:
        if not (actor_key.startswith("account:") or actor_key.startswith("guest:")):
            return None
        uid = _user_id_from_actor_key(actor_key)
        if uid is not None and db.session.get(DeletedAccount, uid) is not None:
            return None
        w = wallets.get_or_create_wallet(actor_key, user_id=uid)
        if utc_offset is not None:
            offset = utc_offset
        elif actor_key in self.actor_utc_offsets:
            self.actor_utc_offsets.move_to_end(actor_key)
            offset = self.actor_utc_offsets[actor_key]
        else:
            offset = 0
        if time_zone is not None:
            tz = time_zone
        elif actor_key in self.actor_time_zones:
            self.actor_time_zones.move_to_end(actor_key)
            tz = self.actor_time_zones[actor_key]
        else:
            tz = None
        return wallets.serialize_wallet(w, utc_offset=offset, time_zone=tz)

    def get_wallet_view(
        self,
        actor: dict,
        *,
        utc_offset: int = 0,
        time_zone: str | None = None,
    ) -> dict:
        with self.lock:
            self._assert_not_deleted(actor)
            self._remember_actor_prefs(
                actor["key"], utc_offset=utc_offset, time_zone=time_zone
            )
            uid = actor["user"].id if actor.get("user") is not None else None
            w = wallets.get_or_create_wallet(actor["key"], user_id=uid)
            db.session.commit()
            return wallets.serialize_wallet(
                w, utc_offset=utc_offset, time_zone=time_zone
            )

    def _has_active_in_flight_hand(
        self, actor_key: str, open_rows: list[Room]
    ) -> bool:
        for row in open_rows:
            data = row.payload or {}
            if data.get("closed") or data.get("_storage_pruned"):
                continue
            if data.get("phase") not in ("dealing", "insurance", "player_turn", "dealer_turn"):
                continue
            for seat in data.get("seats", []):
                if (
                    seat.get("actorKey") == actor_key
                    and not seat.get("isBot")
                    and bool(seat.get("hands"))
                ):
                    return True
        return False

    def claim_daily(
        self,
        actor: dict,
        *,
        utc_offset: int = 0,
        time_zone: str | None = None,
        room_code: str | None = None,
    ) -> tuple[dict, dict | None]:
        if actor.get("user") is None:
            raise Rejected(
                "Sign in to claim your Daily $1,000.",
                code="SIGNED_OUT",
                status=401,
            )

        touched_rooms: list[dict] = []
        response_room_view: dict | None = None
        target_code = str(room_code).strip().upper() if room_code else None

        with self.lock:
            self._assert_not_deleted(actor)
            self._remember_actor_prefs(
                actor["key"], utc_offset=utc_offset, time_zone=time_zone
            )
            w = wallets.get_or_create_wallet(actor["key"], user_id=actor["user"].id)
            rows = Room.query.filter_by(status="playing").all()
            has_active_hands = self._has_active_in_flight_hand(actor["key"], rows)
            try:
                was_broke = wallets.apply_daily_claim(
                    w,
                    utc_offset=utc_offset,
                    time_zone=time_zone,
                    has_active_hands=has_active_hands,
                )
            except ValueError as err:
                raise Rejected(str(err), code="DAILY_ALREADY_CLAIMED", status=409) from err

            new_balance = wallets.wallet_balance_dollars(w)
            for row in rows:
                data = row.payload or {}
                if data.get("closed") or data.get("_storage_pruned"):
                    continue
                seat_idx = next(
                    (
                        i
                        for i, s in enumerate(data.get("seats", []))
                        if s.get("actorKey") == actor["key"]
                        and not s.get("isBot")
                        and not s.get("left")
                    ),
                    None,
                )
                if seat_idx is None:
                    continue
                updated = copy.deepcopy(data)
                seat = updated["seats"][seat_idx]
                seat["bankroll"] = new_balance
                if was_broke:
                    # Reset lastBet to $50 so claiming Daily $1,000 while broke never auto-fills an old all-in bet
                    seat["lastBet"] = 50
                    if updated["phase"] == "betting" and not seat.get("betLocked"):
                        seat["bet"] = engine.floor_to_min_bet(min(50, new_balance))
                updated["revision"] = int(updated.get("revision", 0)) + 1
                row.payload = updated
                row.updated_at = utcnow()
                touched_rooms.append(updated)

            persist_bankroll_milestones(actor["user"].id, new_balance)
            db.session.commit()

            wallet_view = wallets.serialize_wallet(
                w, utc_offset=utc_offset, time_zone=time_zone
            )
            if target_code:
                row = db.session.get(Room, target_code)
                if row and not (row.payload or {}).get("_storage_pruned"):
                    try:
                        response_room_view = self.view(
                            row.payload, actor["key"], utc_offset=utc_offset
                        )
                    except Rejected:
                        response_room_view = None

        for room_data in touched_rooms:
            self.publish(room_data)
        return wallet_view, response_room_view

    def action_token(self, data: dict, seat_index: int | None, action: str) -> str:
        if seat_index is None:
            context = [data["code"], "spectator", action, data["status"], data["phase"], len(data["seats"])]
            return hashlib.sha256(json.dumps(context, sort_keys=True).encode()).hexdigest()

        seat = data["seats"][seat_index]
        reviewing = engine.is_reviewing_previous_round(data, seat["id"])
        visible_phase = "settled" if reviewing else data["phase"]
        visible_round = (
            data["previousRound"]["roundNumber"]
            if reviewing and data.get("previousRound")
            else data["roundNumber"]
        )
        context = [data["code"], seat["actorKey"], action, data["status"], visible_phase]
        if action in ("leave", "watch_table"):
            context.append(data.get("closed", False))
        elif action == "remove_player":
            context.append([s["actorKey"] for s in data["seats"] if not s.get("left")])
        elif action in ("add_chip", "clear_bet", "rebet", "lock_bet", "unlock_bet"):
            context += [visible_round, seat["bet"], seat["betLocked"], seat["bankroll"]]
        elif action in ("hit", "stand", "double", "split"):
            hand = (
                seat["hands"][seat["activeHandIndex"]]
                if seat["hands"] and seat["activeHandIndex"] < len(seat["hands"])
                else None
            )
            context += [
                data["roundNumber"],
                data["activeSeatIndex"],
                seat["activeHandIndex"],
                hand["id"] if hand else None,
                len(hand["cards"]) if hand else 0,
            ]
        elif action in ("insurance_take", "insurance_decline"):
            context += [data["roundNumber"], seat.get("insuranceDecided", False)]
        elif action == "next_round":
            context += [visible_round, bool(seat.get("betLocked"))]
        return hashlib.sha256(json.dumps(context, sort_keys=True).encode()).hexdigest()

    def view(
        self, data: dict, actor_key: str, *, utc_offset: int | None = None
    ) -> dict:
        uid = _user_id_from_actor_key(actor_key)
        if uid is not None and db.session.get(DeletedAccount, uid) is not None:
            raise Rejected(
                "This account is no longer available.",
                code="ACCOUNT_DELETED",
                status=401,
            )
        mine = self._viewer_seat_index(data, actor_key)
        snapshot = copy.deepcopy(data)
        if not snapshot.get("_storage_pruned"):
            self._sync_seats_from_wallets(snapshot)
        if mine is not None and not snapshot.get("_storage_pruned"):
            tokens = {act: self.action_token(snapshot, mine, act) for act in ACTIONS}
        elif (
            mine is None
            and snapshot.get("mode") == "online"
            and not snapshot.get("_storage_pruned")
            and not snapshot.get("closed")
        ):
            tokens = {"take_seat": self.action_token(snapshot, None, "take_seat")}
        else:
            tokens = {}
        wallet_view = self._wallet_view_for_actor(actor_key, utc_offset=utc_offset)
        return engine.project_room(
            snapshot,
            actor_key,
            self._connected_actors(snapshot["code"]),
            tokens,
            wallet_view=wallet_view,
            spectators=self.spectators_view(snapshot, actor_key),
        )

    def _peer_cue_delay(self, data: dict, timings: dict[str, float]) -> float:
        """Hold the next scheduled bot/dealer step until clients finish showing a peer's action cue."""
        if len(data.get("seats") or []) <= 1:
            return 0.0
        last_event = data.get("lastEvent") or {}
        action = last_event.get("action")
        if action not in ("stand", "hit", "double", "split"):
            return 0.0
        seat_id = last_event.get("seatId")
        if not seat_id or seat_id == "dealer":
            return 0.0
        seats = data.get("seats") or []
        seat = next((s for s in seats if s["id"] == seat_id), None)
        if not seat:
            return 0.0
        live_humans = sum(
            1 for s in seats if not s.get("isBot") and not s.get("left")
        )
        if not (seat.get("isBot") or seat.get("left") or live_humans > 1):
            return 0.0
        return float(timings.get(f"peer_cue_{action}", 0.0))

    def schedule_next_work(self, data: dict, now: float | None = None) -> None:
        if data.get("closed") or data.get("status") != "playing":
            data["next"] = None
            return

        t = self.timings()
        ts = time.time() if now is None else now
        phase = data.get("phase")

        if phase == "betting" and any(s.get("isBot") for s in data["seats"]):
            pending_bot = next(
                (
                    s
                    for s in data["seats"]
                    if s["isBot"] and not s.get("betLocked") and s["bankroll"] >= engine.MIN_BET
                ),
                None,
            )
            if pending_bot:
                data["next"] = {"kind": "bot_bet", "seatId": pending_bot["id"], "at": ts + t["bot_bet"]}
            else:
                data["next"] = None
            return

        if phase == "dealing":
            is_shuffle = data.get("dealingStep", 0) == 0 and (data.get("lastEvent") or {}).get("kind") == "shuffle"
            is_land = data.get("dealingStep", 0) >= len(data.get("dealQueue") or [])
            if is_shuffle:
                delay = t["deal_shuffle"]
            elif is_land:
                delay = t["deal_land"]
            else:
                delay = (
                    t["deal_step_online"]
                    if len(data.get("seats") or []) > 1
                    else t["deal_step_solo"]
                )
            data["next"] = {"kind": "deal_step", "at": ts + delay}
            return

        if phase == "player_turn":
            idx = data.get("activeSeatIndex", 0)
            active = data["seats"][idx] if 0 <= idx < len(data["seats"]) else None
            if active and active.get("left") and not active.get("isBot"):
                data["next"] = {"kind": "departed_stand", "seatId": active["id"], "at": ts}
            elif active and active.get("isBot"):
                base = t["bot_turn"]
                delay = (base + self._peer_cue_delay(data, t)) if base > 0 else 0.0
                data["next"] = {"kind": "bot_turn", "seatId": active["id"], "at": ts + delay}
            else:
                data["next"] = None
            return

        if phase == "dealer_turn":
            if not data["dealer"].get("holeRevealed"):
                base = t["dealer_flip"]
                delay = (base + self._peer_cue_delay(data, t)) if base > 0 else 0.0
            else:
                delay = t["dealer_hit"]
            data["next"] = {"kind": "dealer_step", "at": ts + delay}
            return

        data["next"] = None

    def _validate_bot_count(self, value) -> int:
        if type(value) is bool:
            raise Rejected("Choose between 0 and 5 bots.", code="INVALID_BOT_COUNT", status=400)
        try:
            count = int(value)
        except (TypeError, ValueError, OverflowError):
            count = 0
        if not 0 <= count <= 5:
            raise Rejected("Choose between 0 and 5 bots.", code="INVALID_BOT_COUNT", status=400)
        return count

    def _seat_from_actor(
        self,
        actor: dict,
        *,
        seat_id: str,
        bankroll: float,
        guest_name: str | None = None,
        utc_offset: int = 0,
    ) -> dict:
        user = actor["user"]
        if user is not None:
            self._assert_not_deleted(actor)
            display_name = user.username
            icon_key = user.profile_icon or "crown"
            card_back = user.blackjack_card_back or "midnight-espresso"
            user_id = user.id
        else:
            if guest_name is not None and (not isinstance(guest_name, str) or len(guest_name) > 24):
                raise Rejected("Use a name of up to 24 characters.", code="INVALID_NAME", status=400)
            display_name = (guest_name or "Guest").strip() or "Guest"
            icon_key = "user"
            card_back = "midnight-espresso"
            user_id = None

        seat = engine.make_seat(
            seat_id=seat_id,
            actor_key=actor["key"],
            user_id=user_id,
            guest_key=None if user is not None else actor["guest_key"],
            display_name=display_name,
            icon_key=icon_key,
            is_bot=False,
            bankroll=bankroll,
            utc_offset_minutes=utc_offset,
            card_back=card_back,
        )
        if user is not None:
            seat["emailVerified"] = bool(user.email_verified)
        return seat

    def _require_min_wallet_balance(self, actor: dict, *, utc_offset: int = 0) -> float:
        uid = actor["user"].id if actor.get("user") is not None else None
        w = wallets.get_or_create_wallet(actor["key"], user_id=uid)
        if int(w.balance_cents) < wallets.MIN_BET_CENTS:
            if uid is not None and wallets.can_claim_daily(w, utc_offset=utc_offset):
                raise Rejected(
                    "You're out of chips. Claim your Daily $1,000 on Home first.",
                    code="INSUFFICIENT_FUNDS",
                    status=400,
                )
            if uid is not None:
                raise Rejected(
                    "You're out of chips. Come back tomorrow for your Daily $1,000.",
                    code="INSUFFICIENT_FUNDS",
                    status=400,
                )
            raise Rejected(
                "You're out of guest chips. Sign in for a $5,000 bankroll and Daily $1,000.",
                code="INSUFFICIENT_FUNDS",
                status=400,
            )
        return wallets.wallet_balance_dollars(w)

    def create_solo(
        self,
        actor: dict,
        *,
        bot_count: int = 0,
        utc_offset: int = 0,
        request_id: str | None = None,
    ) -> dict:
        bots_n = self._validate_bot_count(bot_count)
        with self.lock:
            self._assert_not_deleted(actor)
            self._remember_actor_prefs(actor["key"], utc_offset=utc_offset)
            if request_id:
                existing = self._find_created_room(actor["key"], request_id)
                if existing:
                    return self.view(existing.payload, actor["key"], utc_offset=utc_offset)

            self.limiter.check_rate(actor["key"])
            ensure_capacity(actor["key"])
            bankroll = self._require_min_wallet_balance(actor, utc_offset=utc_offset)

            code = _generate_code()
            seat_id = "seat-0" if bots_n > 0 else "self"
            human_seat = self._seat_from_actor(
                actor, seat_id=seat_id, bankroll=bankroll, utc_offset=utc_offset
            )
            seats = [human_seat]
            if bots_n > 0:
                used = {human_seat["displayName"].lower()}
                available = [
                    p for p in bots.ONLINE_BOT_PROFILES if p["displayName"].lower() not in used
                ]
                for idx in range(bots_n):
                    profile = (
                        available[idx]
                        if idx < len(available)
                        else bots.ONLINE_BOT_PROFILES[idx % len(bots.ONLINE_BOT_PROFILES)]
                    )
                    seats.append(
                        bots.create_bot_seat(
                            profile,
                            seat_index=idx + 1,
                            bankroll=profile["startingBankroll"],
                        )
                    )

            data = engine.create_initial_room(
                code=code,
                mode="solo",
                capacity=1 + bots_n,
                starting_bankroll=bankroll,
                host_actor_key=actor["key"],
                seats=seats,
                status="playing",
            )
            if request_id:
                data["createRequest"] = [actor["key"], request_id]
            self.schedule_next_work(data)

            row = Room(
                code=code,
                mode="solo",
                status="playing",
                payload=data,
                updated_at=utcnow(),
            )
            db.session.add(row)
            db.session.commit()
            self.limiter.record(actor["key"])
            return self.view(data, actor["key"], utc_offset=utc_offset)

    def create_lobby(
        self,
        actor: dict,
        *,
        capacity: int = 6,
        guest_name: str | None = None,
        utc_offset: int = 0,
        request_id: str | None = None,
    ) -> dict:
        """Create an immediately-active 6-seat human-only drop-in Online table."""
        del capacity  # Online tables always have 6 open human seats
        with self.lock:
            self._assert_not_deleted(actor)
            self._remember_actor_profile(actor)
            self._remember_actor_prefs(actor["key"], utc_offset=utc_offset)
            if request_id:
                existing = self._find_created_room(actor["key"], request_id)
                if existing:
                    return self.view(existing.payload, actor["key"], utc_offset=utc_offset)

            self.limiter.check_rate(actor["key"])
            ensure_capacity(actor["key"])
            bankroll = self._require_min_wallet_balance(actor, utc_offset=utc_offset)

            code = _generate_code()
            seat = self._seat_from_actor(
                actor,
                seat_id="seat-0",
                bankroll=bankroll,
                guest_name=guest_name,
                utc_offset=utc_offset,
            )
            data = engine.create_initial_room(
                code=code,
                mode="online",
                capacity=6,
                starting_bankroll=bankroll,
                host_actor_key=actor["key"],
                seats=[seat],
                status="playing",
            )
            if request_id:
                data["createRequest"] = [actor["key"], request_id]

            row = Room(
                code=code,
                mode="online",
                status="playing",
                payload=data,
                updated_at=utcnow(),
            )
            db.session.add(row)
            db.session.commit()
            self.limiter.record(actor["key"])
            return self.view(data, actor["key"], utc_offset=utc_offset)

    def _find_created_room(self, actor_key: str, request_id: str) -> Room | None:
        rows = Room.query.order_by(Room.updated_at.desc()).limit(50).all()
        for row in rows:
            req = (row.payload or {}).get("createRequest")
            if isinstance(req, list) and len(req) == 2 and req[0] == actor_key and req[1] == request_id:
                return row
        return None

    def _seat_joining_actor_into_online_room(
        self,
        data: dict,
        actor: dict,
        *,
        bankroll: float,
        guest_name: str | None = None,
        utc_offset: int = 0,
    ) -> dict:
        new_seat = self._seat_from_actor(
            actor,
            seat_id=f"seat-{len(data['seats'])}-{secrets.token_hex(2)}",
            bankroll=bankroll,
            guest_name=guest_name,
            utc_offset=utc_offset,
        )
        taken = {
            s["displayName"].lower()
            for s in data["seats"]
            if not s.get("left")
        }
        if actor["user"] is None and new_seat["displayName"].lower() in taken:
            base = new_seat["displayName"]
            suffix = 2
            while f"{base} {suffix}".lower() in taken:
                suffix += 1
            new_seat["displayName"] = f"{base} {suffix}"[:24]
            new_seat["name"] = "".join(new_seat["displayName"].lower().split())

        if data["phase"] in ("dealing", "insurance", "player_turn", "dealer_turn"):
            new_seat["waitingForNextRound"] = True
            new_seat["bet"] = 0
            new_seat["betLocked"] = False
            new_seat["hands"] = []
        elif data["phase"] == "betting" and data.get("previousRound"):
            views = list(data.get("bettingViewSeatIds") or [])
            if new_seat["id"] not in views:
                views.append(new_seat["id"])
            data["bettingViewSeatIds"] = views

        data["seats"].append(new_seat)
        if isinstance(data.get("removed"), dict):
            data["removed"].pop(actor["key"], None)
        return new_seat

    def join_lobby(
        self,
        actor: dict,
        code: str,
        *,
        guest_name: str | None = None,
        utc_offset: int = 0,
    ) -> dict:
        """Drop into an active Online table (takes an open seat if <6 & >=$5, else spectates)."""
        publish_data: dict | None = None
        with self.lock:
            self._assert_not_deleted(actor)
            self._remember_actor_profile(actor)
            self._remember_actor_prefs(actor["key"], utc_offset=utc_offset)
            row = self._get_row(code)
            data = copy.deepcopy(row.payload)
            if data.get("_storage_pruned") or data.get("closed"):
                raise Rejected("This table is closed.", code="LOBBY_CLOSED", status=409)
            if data["mode"] != "online":
                raise Rejected("That table is not an online multiplayer table.", code="NOT_FOUND", status=404)
            if (data.get("removed") or {}).get(actor["key"]) == "removed_by_host":
                raise Rejected(
                    "The host removed you from this table.",
                    code="REMOVED_BY_HOST",
                    status=403,
                    reason="removed_by_host",
                )

            existing = next(
                (
                    s
                    for s in data["seats"]
                    if not s["isBot"]
                    and not s.get("left")
                    and s["actorKey"] == actor["key"]
                ),
                None,
            )
            if existing is not None:
                existing["utcOffsetMinutes"] = utc_offset
                existing["lastSeen"] = time.time()
                self.seat_departures.pop((row.code, actor["key"]), None)
                row.payload = data
                row.updated_at = utcnow()
                db.session.commit()
                view = self.view(data, actor["key"], utc_offset=utc_offset)
            else:
                uid = actor["user"].id if actor.get("user") is not None else None
                w = wallets.get_or_create_wallet(actor["key"], user_id=uid)
                bankroll = wallets.wallet_balance_dollars(w)
                active_humans = sum(
                    1 for s in data["seats"] if not s["isBot"] and not s.get("left")
                )
                # If the player has an active seat that departed mid-hand in this exact round,
                # don't seat them twice in the same round—let them spectate until next round.
                departed_this_round = any(
                    s["actorKey"] == actor["key"] and s.get("left") and s.get("hands")
                    for s in data["seats"]
                )
                if (
                    active_humans < int(data.get("capacity") or 6)
                    and int(w.balance_cents) >= wallets.MIN_BET_CENTS
                    and not departed_this_round
                ):
                    ensure_capacity(actor["key"])
                    self._seat_joining_actor_into_online_room(
                        data,
                        actor,
                        bankroll=bankroll,
                        guest_name=guest_name,
                        utc_offset=utc_offset,
                    )
                    self.seat_departures.pop((row.code, actor["key"]), None)
                    self._move_actor_to_seated(row.code, actor["key"])
                    data["revision"] += 1
                    row.payload = data
                    row.updated_at = utcnow()
                    db.session.commit()
                    publish_data = data
                    view = self.view(data, actor["key"], utc_offset=utc_offset)
                else:
                    # Table full or broke -> open in spectator mode
                    db.session.commit()
                    view = self.view(data, actor["key"], utc_offset=utc_offset)

        if publish_data is not None:
            self.publish(publish_data)
        return view

    def _refresh_appearance(
        self,
        data: dict,
        seat_idx: int,
        actor: dict,
        utc_offset: int | None = None,
    ) -> bool:
        seat = data["seats"][seat_idx]
        changed = False
        user = actor.get("user")
        if user is not None:
            self._remember_actor_profile(actor)
            if seat["displayName"] != user.username:
                seat["displayName"] = user.username
                seat["name"] = "".join(user.username.lower().split()) or "player"
                changed = True
            icon_key = user.profile_icon or "crown"
            if seat["iconKey"] != icon_key:
                seat["iconKey"] = icon_key
                changed = True
            card_back = user.blackjack_card_back or "midnight-espresso"
            if seat.get("cardBack", "midnight-espresso") != card_back:
                seat["cardBack"] = card_back
                changed = True
        if utc_offset is not None and seat.get("utcOffsetMinutes") != utc_offset:
            seat["utcOffsetMinutes"] = utc_offset
            changed = True
        return changed

    def state(self, actor: dict, code: str, utc_offset: int | None = None) -> dict:
        publish_data = None
        with self.lock:
            self._assert_not_deleted(actor)
            self._remember_actor_profile(actor)
            if utc_offset is not None:
                self._remember_actor_prefs(actor["key"], utc_offset=utc_offset)
            row = self._get_row(code)
            data = copy.deepcopy(row.payload)
            mine = self._viewer_seat_index(data, actor["key"])
            if data.get("_storage_pruned") or data.get("closed"):
                raise Rejected("This table has closed.", code="ROOM_CLOSED", status=409)
            now_ts = time.time()
            self.room_last_poll[row.code] = now_ts
            if mine is not None:
                changed = self._refresh_appearance(data, mine, actor, utc_offset=utc_offset)
                data["seats"][mine]["lastSeen"] = now_ts
                if changed:
                    data["revision"] += 1
                    row.payload = data
                    row.updated_at = utcnow()
                    db.session.commit()
                    publish_data = data
            view = self.view(data, actor["key"], utc_offset=utc_offset)
        if publish_data is not None:
            self.publish(publish_data)
        return view

    def active_rooms(self, actor: dict) -> list[dict]:
        """In-progress tables have been removed for Blackjack."""
        del actor
        return []

    def _remove_seat_at(self, data: dict, removed_idx: int) -> dict:
        """Remove seat at `removed_idx` while keeping `activeSeatIndex` and turn state consistent."""
        removed = data["seats"].pop(removed_idx)
        seat_id = removed["id"]
        if isinstance(data.get("bettingViewSeatIds"), list):
            data["bettingViewSeatIds"] = [
                sid for sid in data["bettingViewSeatIds"] if sid != seat_id
            ]
        active_idx = int(data.get("activeSeatIndex", 0))
        if removed_idx < active_idx:
            data["activeSeatIndex"] = active_idx - 1
        elif removed_idx == active_idx:
            if data.get("phase") == "player_turn":
                next_pos = engine._find_next_active(data["seats"], 0, 0)
                if next_pos is None:
                    data = engine.start_dealer_turn(data)
                else:
                    next_seat_idx, next_hand_idx = next_pos
                    data["activeSeatIndex"] = next_seat_idx
                    data["seats"][next_seat_idx]["activeHandIndex"] = next_hand_idx
                    actor_seat = data["seats"][next_seat_idx]
                    multi_hand = len(actor_seat["hands"]) > 1
                    data["statusMessage"] = (
                        f"{actor_seat['displayName']}'s turn"
                        if actor_seat["isBot"]
                        else (
                            f"Your turn — Hand {next_hand_idx + 1} of {len(actor_seat['hands'])}"
                            if multi_hand
                            else "Your turn"
                        )
                    )
            else:
                data["activeSeatIndex"] = min(active_idx, max(0, len(data["seats"]) - 1))
        return data

    def _depart_seat(
        self,
        data: dict,
        seat_idx: int,
        *,
        ban_by_host: bool = False,
    ) -> tuple[dict, tuple[str, str] | None]:
        """Remove a human seat cleanly, auto-standing and settling bankroll if mid-hand."""
        seat = data["seats"][seat_idx]
        seat_id = seat["id"]
        target_actor = seat["actorKey"]

        if ban_by_host:
            data.setdefault("removed", {})[target_actor] = "removed_by_host"

        if data["mode"] == "solo":
            if data["phase"] in ("dealing", "insurance", "player_turn", "dealer_turn"):
                data = self._force_settle_round(data)
            mark_closed(data, "left")
            data["revision"] += 1
            return data, (target_actor, "left")

        # Online drop-in table
        has_active_hand = (
            data["phase"] in ("dealing", "insurance", "player_turn", "dealer_turn")
            and bool(seat.get("hands"))
        )
        if has_active_hand:
            seat["left"] = True
            remaining_humans = [
                s for s in data["seats"] if not s["isBot"] and not s.get("left")
            ]
            if not remaining_humans:
                data = self._force_settle_round(data)
                mark_closed(data, "empty")
            else:
                if data["hostActorKey"] == target_actor:
                    data["hostActorKey"] = remaining_humans[0]["actorKey"]
                if data["phase"] == "insurance" and not seat.get("insuranceDecided"):
                    data = self._run_engine_with_wallets(
                        data, lambda d: engine.resolve_insurance_decision(d, seat_id, False)
                    )
                data = self._auto_stand_departed_turns(data)
        else:
            data = self._remove_seat_at(data, seat_idx)
            remaining_humans = [
                s for s in data["seats"] if not s["isBot"] and not s.get("left")
            ]
            if not remaining_humans:
                if data["phase"] in ("dealing", "insurance", "player_turn", "dealer_turn"):
                    data = self._force_settle_round(data)
                mark_closed(data, "empty")
            else:
                if data["hostActorKey"] == target_actor:
                    data["hostActorKey"] = remaining_humans[0]["actorKey"]
                if data["phase"] == "betting":
                    data = self._maybe_deal_if_all_humans_locked(data)
                elif data["phase"] == "player_turn":
                    data = self._auto_stand_departed_turns(data)

        data["revision"] += 1
        reason = "removed_by_host" if ban_by_host else "left"
        return data, (target_actor, reason)

    def command(self, actor: dict, code: str, payload: dict, utc_offset: int | None = None) -> dict:
        if not isinstance(payload, dict):
            raise Rejected("Invalid command payload.", code="INVALID_PAYLOAD", status=400)
        action = payload.get("action")
        if action not in ACTIONS:
            raise Rejected("Unsupported table action.", code="INVALID_ACTION", status=400)

        action_id = payload.get("actionId")
        if action_id is not None:
            if not isinstance(action_id, str) or not 1 <= len(action_id) <= 64:
                raise Rejected("Invalid action ID.", code="INVALID_ACTION_ID", status=400)

        newly_unlocked: dict[int, list[dict]] = {}
        disconnected_actor: tuple[str, str] | None = None

        with self.lock:
            self._assert_not_deleted(actor)
            if utc_offset is not None:
                self._remember_actor_prefs(actor["key"], utc_offset=utc_offset)
            row = self._get_row(code)
            data = copy.deepcopy(row.payload)

            if action == "take_seat":
                seat_idx = self._viewer_seat_index(data, actor["key"])
            else:
                seat_idx = self._find_seat_index(data, actor["key"])

            if data.get("_storage_pruned") or data.get("closed"):
                raise Rejected("This table is no longer active.", code="ROOM_CLOSED", status=409)

            self._sync_seats_from_wallets(data)

            if seat_idx is not None:
                seat = data["seats"][seat_idx]
                if utc_offset is not None:
                    seat["utcOffsetMinutes"] = utc_offset
                seat["lastSeen"] = time.time()

            # Check idempotent receipt before state checks
            fp = _fingerprint(
                {k: v for k, v in payload.items() if k not in ("revision", "actionToken")}
            )
            if action_id:
                existing_receipt = db.session.get(Receipt, (row.code, action_id))
                if existing_receipt:
                    if (
                        existing_receipt.principal != actor["key"]
                        or existing_receipt.fingerprint != fp
                    ):
                        raise Rejected(
                            "Action ID was already used for a different request.",
                            code="ACTION_ID_CONFLICT",
                            status=409,
                        )
                    return self.view(data, actor["key"], utc_offset=utc_offset)

            # Optional revision / actionToken concurrency guard
            req_revision = payload.get("revision")
            if req_revision is not None:
                if type(req_revision) is not int or req_revision < 0:
                    raise Rejected("Invalid table revision.", code="INVALID_REVISION", status=400)
            if req_revision is not None and req_revision != data["revision"]:
                req_token = payload.get("actionToken")
                expected_token = self.action_token(data, seat_idx, action)
                if not req_token or req_token != expected_token:
                    raise Rejected(
                        "Table state changed. Please try again.",
                        code="STALE_STATE",
                        status=409,
                        state=self.view(data, actor["key"], utc_offset=utc_offset),
                    )
            elif payload.get("actionToken") is not None:
                expected_token = self.action_token(data, seat_idx, action)
                if payload["actionToken"] != expected_token:
                    raise Rejected(
                        "That move is no longer valid.",
                        code="STALE_STATE",
                        status=409,
                        state=self.view(data, actor["key"], utc_offset=utc_offset),
                    )

            data, disconnected_actor = self._apply_action(
                data, seat_idx, actor, action, payload, utc_offset=utc_offset or 0
            )

            newly_unlocked = self._record_settled_round_if_needed(data)
            self.schedule_next_work(data)

            row.status = data["status"]
            row.payload = data
            row.updated_at = utcnow()
            if data.get("closed") or data.get("status") == "closed":
                self.room_last_poll.pop(row.code, None)
            else:
                self.room_last_poll[row.code] = time.time()

            if action_id:
                db.session.add(
                    Receipt(
                        code=row.code,
                        action_id=action_id,
                        principal=actor["key"],
                        fingerprint=fp,
                        revision=data["revision"],
                    )
                )
            db.session.commit()

            if action == "leave":
                wallet_view = self._wallet_view_for_actor(actor["key"], utc_offset=utc_offset)
                response_view = engine.project_room(
                    data,
                    actor["key"],
                    self._connected_actors(row.code),
                    {},
                    wallet_view=wallet_view,
                    spectators=self.spectators_view(data, actor["key"]),
                )
            else:
                response_view = self.view(data, actor["key"], utc_offset=utc_offset)

        if disconnected_actor:
            self.disconnect_from_room(row.code, disconnected_actor[0], reason=disconnected_actor[1])
        self.publish(data)
        self._emit_achievements(newly_unlocked)
        return response_view

    def _apply_action(
        self,
        data: dict,
        seat_idx: int | None,
        actor: dict,
        action: str,
        payload: dict,
        *,
        utc_offset: int = 0,
    ) -> tuple[dict, tuple[str, str] | None]:
        if action == "take_seat":
            if data["mode"] != "online" or data["status"] != "playing" or data.get("closed"):
                raise Rejected("Cannot take a seat at this table.", code="INVALID_STATE", status=409)
            if (data.get("removed") or {}).get(actor["key"]) == "removed_by_host":
                raise Rejected(
                    "The host removed you from this table.",
                    code="REMOVED_BY_HOST",
                    status=403,
                    reason="removed_by_host",
                )
            already = next(
                (
                    s
                    for s in data["seats"]
                    if not s["isBot"] and not s.get("left") and s["actorKey"] == actor["key"]
                ),
                None,
            )
            if already is not None:
                return data, None
            departed_this_round = any(
                s["actorKey"] == actor["key"] and s.get("left") and s.get("hands")
                for s in data["seats"]
            )
            if departed_this_round:
                raise Rejected(
                    "Wait for the current hand to finish before rejoining your seat.",
                    code="INVALID_STATE",
                    status=409,
                )
            active_humans = sum(
                1 for s in data["seats"] if not s["isBot"] and not s.get("left")
            )
            if active_humans >= int(data.get("capacity") or 6):
                raise Rejected("All 6 seats are currently taken.", code="LOBBY_FULL", status=409)
            ensure_capacity(actor["key"])
            bankroll = self._require_min_wallet_balance(actor, utc_offset=utc_offset)
            self._seat_joining_actor_into_online_room(
                data,
                actor,
                bankroll=bankroll,
                guest_name=payload.get("guestName"),
                utc_offset=utc_offset,
            )
            self._move_actor_to_seated(data["code"], actor["key"])
            data["revision"] += 1
            return data, None

        assert seat_idx is not None
        seat = data["seats"][seat_idx]
        seat_id = seat["id"]

        if action == "leave":
            self.seat_departures.pop((data["code"], actor["key"]), None)
            return self._depart_seat(data, seat_idx, ban_by_host=False)

        if action == "remove_player":
            if data["hostActorKey"] != actor["key"]:
                raise Rejected(
                    "Only the host can remove players from this table.",
                    code="FORBIDDEN",
                    status=403,
                )
            if data["mode"] != "online" or data.get("closed"):
                raise Rejected(
                    "Players can only be removed from an active online table.",
                    code="INVALID_STATE",
                    status=409,
                )
            target_idx = None
            if payload.get("seatId") is not None:
                target_id = str(payload["seatId"])
                target_idx = next(
                    (i for i, s in enumerate(data["seats"]) if s["id"] == target_id and not s.get("left")),
                    None,
                )
            elif payload.get("seatIndex") is not None:
                raw_idx = payload["seatIndex"]
                if type(raw_idx) is int and 0 <= raw_idx < len(data["seats"]):
                    if not data["seats"][raw_idx].get("left"):
                        target_idx = raw_idx
            if target_idx is None:
                raise Rejected("Choose a seated player to remove.", code="INVALID_TARGET", status=400)
            target_seat = data["seats"][target_idx]
            if target_seat["actorKey"] in (actor["key"], data["hostActorKey"]) or target_seat["isBot"]:
                raise Rejected(
                    "The host cannot remove themselves. Leave the table instead.",
                    code="INVALID_TARGET",
                    status=400,
                )
            self.seat_departures.pop((data["code"], target_seat["actorKey"]), None)
            return self._depart_seat(data, target_idx, ban_by_host=True)

        if action == "watch_table":
            if data["mode"] != "online":
                raise Rejected("Spectating is only available on online tables.", code="INVALID_STATE", status=409)
            has_active_hand = (
                data["phase"] in ("dealing", "insurance", "player_turn", "dealer_turn")
                and bool(seat.get("hands"))
            )
            if has_active_hand:
                raise Rejected("Finish the current hand before moving to spectator.", code="INVALID_PHASE", status=409)
            remaining_humans = [
                s for s in data["seats"] if s["id"] != seat_id and not s["isBot"] and not s.get("left")
            ]
            if not remaining_humans:
                raise Rejected("No other players are seated to watch.", code="INVALID_STATE", status=409)

            self._remember_seat_profile(seat)
            self._remember_actor_profile(actor)
            data = self._remove_seat_at(data, seat_idx)
            if data["hostActorKey"] == actor["key"]:
                data["hostActorKey"] = remaining_humans[0]["actorKey"]
            self.seat_departures.pop((data["code"], actor["key"]), None)
            self._move_actor_to_spectator(data["code"], actor["key"])
            if data["phase"] == "betting":
                data = self._maybe_deal_if_all_humans_locked(data)
            elif data["phase"] == "player_turn":
                data = self._auto_stand_departed_turns(data)
            data["revision"] += 1
            return data, None

        if data["status"] != "playing" or data.get("closed"):
            raise Rejected("This table is not actively playing.", code="INVALID_STATE", status=409)

        if action == "add_chip":
            if data["phase"] != "betting" or engine.is_reviewing_previous_round(data, seat_id):
                raise Rejected("Wagers can only be changed during betting.", code="INVALID_PHASE", status=409)
            raw_amount = payload.get("amount", 0)
            if type(raw_amount) is bool:
                raise Rejected("Invalid chip denomination.", code="INVALID_AMOUNT", status=400)
            try:
                amount = int(raw_amount)
            except (TypeError, ValueError, OverflowError):
                raise Rejected("Invalid chip denomination.", code="INVALID_AMOUNT", status=400)
            if isinstance(raw_amount, float) and (not math.isfinite(raw_amount) or raw_amount != amount):
                raise Rejected("Invalid chip denomination.", code="INVALID_AMOUNT", status=400)
            if amount not in engine.CHIP_DENOMINATIONS:
                raise Rejected("Invalid chip denomination.", code="INVALID_AMOUNT", status=400)
            available = seat["bankroll"] - seat["bet"]
            if amount > available:
                raise Rejected("Insufficient bankroll for that chip.", code="INSUFFICIENT_FUNDS", status=400)
            seat["bet"] = engine.round_money(seat["bet"] + amount)
            seat["betLocked"] = False
            data["revision"] += 1
            data["lastEvent"] = {
                "id": engine.next_event_id("chip"),
                "kind": "chip_bet",
                "seatId": seat_id,
                "amount": amount,
                "timestamp": int(time.time() * 1000),
            }
            return data, None

        if action == "clear_bet":
            if data["phase"] != "betting" or engine.is_reviewing_previous_round(data, seat_id):
                raise Rejected("Wagers can only be cleared during betting.", code="INVALID_PHASE", status=409)
            seat["bet"] = 0
            seat["betLocked"] = False
            data["revision"] += 1
            return data, None

        if action == "rebet":
            if data["phase"] != "betting" or engine.is_reviewing_previous_round(data, seat_id):
                raise Rejected("Rebet is only available during betting.", code="INVALID_PHASE", status=409)
            raw_desired = payload.get("amount")
            if raw_desired is not None:
                if (
                    type(raw_desired) is bool
                    or not isinstance(raw_desired, (int, float))
                    or not math.isfinite(raw_desired)
                    or raw_desired < 0
                ):
                    raise Rejected("Invalid rebet amount.", code="INVALID_AMOUNT", status=400)
                desired = float(raw_desired)
            else:
                desired = float(seat.get("lastBet") or 50)
            target = engine.floor_to_min_bet(min(desired, seat["bankroll"]))
            seat["bet"] = target if target >= engine.MIN_BET else 0
            seat["betLocked"] = False
            data["revision"] += 1
            data["lastEvent"] = {
                "id": engine.next_event_id("rebet"),
                "kind": "chip_bet",
                "seatId": seat_id,
                "timestamp": int(time.time() * 1000),
            }
            return data, None

        if action == "lock_bet":
            if data["phase"] != "betting" or engine.is_reviewing_previous_round(data, seat_id):
                raise Rejected("Betting is already closed.", code="INVALID_PHASE", status=409)
            if seat["bet"] < engine.MIN_BET:
                raise Rejected("Place at least the minimum $5 wager first.", code="INVALID_BET", status=400)
            if seat["bet"] > seat["bankroll"]:
                clamped = engine.floor_to_min_bet(seat["bankroll"])
                if clamped < engine.MIN_BET:
                    raise Rejected("Insufficient bankroll to place that wager.", code="INSUFFICIENT_FUNDS", status=400)
                seat["bet"] = clamped
            seat["betLocked"] = True
            seat["lastBet"] = seat["bet"]
            data = self._maybe_deal_if_all_humans_locked(data)
            if data["phase"] == "betting":
                data["revision"] += 1
                data["statusMessage"] = "Waiting for other players to place bets"
            return data, None

        if action == "unlock_bet":
            if data["phase"] != "betting":
                raise Rejected("Betting is already closed.", code="INVALID_PHASE", status=409)
            if not seat.get("betLocked"):
                raise Rejected("Your wager is not locked.", code="INVALID_STATE", status=409)
            seat["betLocked"] = False
            data["revision"] += 1
            any_locked = any(
                not s["isBot"] and not s.get("left") and s.get("betLocked")
                for s in data["seats"]
            )
            data["statusMessage"] = (
                "Waiting for other players to place bets"
                if any_locked
                else "Waiting for wagers"
            )
            return data, None

        if action in ("insurance_take", "insurance_decline"):
            if data["phase"] != "insurance":
                raise Rejected("Insurance is not being offered right now.", code="INVALID_PHASE", status=409)
            updated = self._run_engine_with_wallets(
                data,
                lambda d: engine.resolve_insurance_decision(
                    d, seat_id, take=(action == "insurance_take")
                ),
            )
            return self._auto_stand_departed_turns(updated), None

        if action in ("hit", "stand", "double", "split"):
            if data["phase"] != "player_turn":
                raise Rejected("It is not a player turn right now.", code="INVALID_PHASE", status=409)
            if data["seats"][data["activeSeatIndex"]]["id"] != seat_id:
                raise Rejected("It is not your turn.", code="NOT_YOUR_TURN", status=409)
            hand = seat["hands"][seat["activeHandIndex"]]
            if action == "double" and not engine.can_double_hand(seat, hand):
                raise Rejected("Cannot double down on this hand.", code="INVALID_MOVE", status=400)
            if action == "split" and not engine.can_split_hand(seat, hand):
                raise Rejected("Cannot split this hand.", code="INVALID_MOVE", status=400)
            if action == "hit":
                updated = self._run_engine_with_wallets(data, lambda d: engine.apply_hit(d, seat_id))
            elif action == "stand":
                updated = self._run_engine_with_wallets(data, lambda d: engine.apply_stand(d, seat_id))
            elif action == "double":
                updated = self._run_engine_with_wallets(data, lambda d: engine.apply_double(d, seat_id))
            else:
                updated = self._run_engine_with_wallets(data, lambda d: engine.apply_split(d, seat_id))
            return self._auto_stand_departed_turns(updated), None

        if action == "next_round":
            reviewing = engine.is_reviewing_previous_round(data, seat_id)
            if data["phase"] != "settled" and not reviewing:
                raise Rejected("Wait for the round to settle first.", code="INVALID_PHASE", status=409)
            if seat.get("betLocked"):
                raise Rejected("Your wager is already locked for the next hand.", code="INVALID_STATE", status=409)

            auto_rebet = bool(payload.get("autoRebet"))
            last_bet = seat.get("lastBet") or 50
            rebet_target = engine.floor_to_min_bet(min(last_bet, seat["bankroll"]))
            if auto_rebet and rebet_target < engine.MIN_BET:
                raise Rejected(
                    "Insufficient bankroll to rebet.",
                    code="INSUFFICIENT_FUNDS",
                    status=400,
                )

            if data["phase"] == "settled":
                is_online = data.get("mode") == "online"
                reset = engine.reset_for_next_betting_round(
                    data,
                    keep_last_bet_for_seat_id=seat_id,
                    rebet_amount=last_bet,
                    preserve_previous_round=is_online,
                )
                if auto_rebet:
                    updated_seat = next(s for s in reset["seats"] if s["id"] == seat_id)
                    if updated_seat["bet"] >= engine.MIN_BET:
                        updated_seat["betLocked"] = True
                        reset = self._maybe_deal_if_all_humans_locked(reset)
                        if reset["phase"] == "betting":
                            reset["statusMessage"] = "Waiting for other players to place bets"
                elif is_online:
                    reset["bettingViewSeatIds"] = [seat_id]
                return reset, None

            # Online table already in betting while this player is still reviewing the previous settled hand
            if auto_rebet:
                seat["bet"] = rebet_target
                seat["lastBet"] = rebet_target
                seat["betLocked"] = True
                data = self._maybe_deal_if_all_humans_locked(data)
                if data["phase"] == "betting":
                    data["revision"] += 1
                    data["statusMessage"] = "Waiting for other players to place bets"
                return data, None

            betting_views = list(data.get("bettingViewSeatIds") or [])
            if seat_id not in betting_views:
                betting_views.append(seat_id)
            data["bettingViewSeatIds"] = betting_views
            if seat["bet"] > seat["bankroll"]:
                clamped = engine.floor_to_min_bet(seat["bankroll"])
                seat["bet"] = clamped if clamped >= engine.MIN_BET else 0
            data["revision"] += 1
            return data, None

        raise Rejected("Unsupported action.", code="INVALID_ACTION", status=400)

    def _record_settled_round_if_needed(self, data: dict) -> dict[int, list[dict]]:
        if data.get("phase") != "settled":
            return {}
        round_num = data.get("roundNumber")
        if round_num in data.get("recordedRounds", []):
            return {}
        for s in data.get("seats", []):
            if wallets.is_wallet_actor(s):
                w = wallets.get_or_create_wallet(s["actorKey"], user_id=s.get("userId"))
                s["bankroll"] = wallets.wallet_balance_dollars(w)
                if s.get("hands") and w.rebought_from_broke:
                    s["reboughtThisRound"] = True
                    w.rebought_from_broke = False
                else:
                    s["reboughtThisRound"] = False
        newly_unlocked = record_settled_round(data)
        data.setdefault("recordedRounds", []).append(round_num)
        for s in data.get("seats", []):
            if s.get("hands"):
                s["reboughtThisRound"] = False
        return newly_unlocked

    def _prune_ineligible_seats_before_deal(self, data: dict) -> None:
        if data.get("mode") != "online":
            return
        kept: list[dict] = []
        dropped_actors: list[str] = []
        dropped_seat_ids: set[str] = set()
        for s in data["seats"]:
            if not s["isBot"] and s.get("left"):
                dropped_seat_ids.add(s["id"])
                continue
            if not s["isBot"] and s["bankroll"] < engine.MIN_BET:
                self._remember_seat_profile(s)
                dropped_actors.append(s["actorKey"])
                dropped_seat_ids.add(s["id"])
                continue
            kept.append(s)

        if len(kept) != len(data["seats"]):
            data["seats"] = kept
            data["activeSeatIndex"] = 0
            if isinstance(data.get("bettingViewSeatIds"), list):
                data["bettingViewSeatIds"] = [
                    sid for sid in data["bettingViewSeatIds"] if sid not in dropped_seat_ids
                ]
            remaining_humans = [s for s in kept if not s["isBot"] and not s.get("left")]
            if remaining_humans and data["hostActorKey"] not in {
                s["actorKey"] for s in remaining_humans
            }:
                data["hostActorKey"] = remaining_humans[0]["actorKey"]
            for actor_key in dropped_actors:
                self.seat_departures.pop((data["code"], actor_key), None)
                self._move_actor_to_spectator(data["code"], actor_key)

    def _maybe_deal_if_all_humans_locked(self, data: dict) -> dict:
        self._sync_seats_from_wallets(data)
        all_humans_locked = all(
            s["isBot"] or s.get("left") or s["bankroll"] < engine.MIN_BET or s.get("betLocked")
            for s in data["seats"]
        )
        any_human_locked = any(
            not s["isBot"]
            and not s.get("left")
            and s.get("betLocked")
            and s["bankroll"] >= engine.MIN_BET
            for s in data["seats"]
        )
        if not (all_humans_locked and any_human_locked):
            return data

        self._prune_ineligible_seats_before_deal(data)

        tc = bots.compute_hi_lo_true_count(data["shoe"], data["dealer"]["cards"])
        for s in data["seats"]:
            if s["isBot"] and not s.get("betLocked"):
                bet = s["bet"] if s["bet"] >= engine.MIN_BET else bots.choose_bot_wager(s, true_count=tc)
                s["bet"] = bet
                s["lastBet"] = bet or s["lastBet"]
                s["betLocked"] = bet >= engine.MIN_BET
        return self._run_engine_with_wallets(data, engine.begin_deal_round)

    def tick(self, now: float | None = None) -> int:
        """Advance all due scheduled table steps (disconnect departures, bot bets, deal, turns, dealer)."""
        ts = time.time() if now is None else now
        advanced = 0
        to_publish: list[dict] = []
        to_emit_achievements: list[dict[int, list[dict]]] = []

        with self.lock:
            # 1. Process disconnected tab departures after grace period
            expired_departures = [
                (code, actor_key)
                for (code, actor_key), deadline in list(self.seat_departures.items())
                if ts >= deadline
            ]
            for code, actor_key in expired_departures:
                self.seat_departures.pop((code, actor_key), None)
                if actor_key in self._connected_actors(code):
                    continue
                row = db.session.get(Room, code)
                if not row or row.status != "playing":
                    continue
                data = copy.deepcopy(row.payload or {})
                if data.get("closed") or data.get("_storage_pruned"):
                    continue
                if data.get("mode", row.mode) == "solo":
                    continue
                seat_idx = next(
                    (
                        i
                        for i, s in enumerate(data.get("seats", []))
                        if s.get("actorKey") == actor_key
                        and not s.get("isBot")
                        and not s.get("left")
                    ),
                    None,
                )
                if seat_idx is None:
                    continue
                updated, _ = self._depart_seat(data, seat_idx, ban_by_host=False)
                unlocked = self._record_settled_round_if_needed(updated)
                if unlocked:
                    to_emit_achievements.append(unlocked)
                self.schedule_next_work(updated, now=ts)
                row.status = updated["status"]
                row.payload = updated
                row.updated_at = utcnow()
                if updated.get("closed") or updated.get("status") == "closed":
                    self.room_last_poll.pop(row.code, None)
                db.session.commit()
                to_publish.append(updated)
                advanced += 1

            # 2. Advance active tables whose scheduled step is due
            rows = Room.query.filter_by(status="playing").all()
            for row in rows:
                data = row.payload or {}
                nxt = data.get("next")
                if not nxt or ts < float(nxt.get("at", 0)):
                    continue
                updated = copy.deepcopy(data)
                kind = nxt.get("kind")

                if kind == "bot_bet" and updated["phase"] == "betting":
                    bot = next(
                        (s for s in updated["seats"] if s["id"] == nxt.get("seatId")),
                        None,
                    )
                    if bot and bot["isBot"] and not bot.get("betLocked"):
                        tc = bots.compute_hi_lo_true_count(
                            updated["shoe"], updated["dealer"]["cards"]
                        )
                        wager = bots.choose_bot_wager(bot, true_count=tc)
                        bot["bet"] = wager
                        bot["lastBet"] = wager or bot["lastBet"]
                        bot["betLocked"] = True
                        updated["revision"] += 1

                elif kind == "deal_step" and updated["phase"] == "dealing":
                    updated = self._run_engine_with_wallets(updated, engine.advance_deal_step)
                    updated = self._auto_stand_departed_turns(updated)

                elif kind == "departed_stand" and updated["phase"] == "player_turn":
                    updated = self._auto_stand_departed_turns(updated)

                elif kind == "bot_turn" and updated["phase"] == "player_turn":
                    seat = updated["seats"][updated["activeSeatIndex"]]
                    if seat and seat["isBot"]:
                        tc = bots.compute_hi_lo_true_count(
                            updated["shoe"], updated["dealer"]["cards"]
                        )
                        move = bots.choose_bot_action(
                            seat,
                            engine.get_dealer_upcard(updated["dealer"]),
                            true_count=tc,
                        )
                        sid = seat["id"]
                        if move == "hit":
                            updated = self._run_engine_with_wallets(
                                updated, lambda d, s=sid: engine.apply_hit(d, s, track_strategy=False)
                            )
                        elif move == "double":
                            updated = self._run_engine_with_wallets(
                                updated, lambda d, s=sid: engine.apply_double(d, s, track_strategy=False)
                            )
                        elif move == "split":
                            updated = self._run_engine_with_wallets(
                                updated, lambda d, s=sid: engine.apply_split(d, s, track_strategy=False)
                            )
                        else:
                            updated = self._run_engine_with_wallets(
                                updated, lambda d, s=sid: engine.apply_stand(d, s, track_strategy=False)
                            )
                        updated = self._auto_stand_departed_turns(updated)

                elif kind == "dealer_step" and updated["phase"] == "dealer_turn":
                    updated = self._run_engine_with_wallets(updated, engine.advance_dealer_step)

                unlocked = self._record_settled_round_if_needed(updated)
                if unlocked:
                    to_emit_achievements.append(unlocked)

                self.schedule_next_work(updated, now=ts)
                row.status = updated["status"]
                row.payload = updated
                row.updated_at = utcnow()
                db.session.commit()
                to_publish.append(updated)
                advanced += 1

            # 3. Periodic hourly storage compaction
            if time.monotonic() >= self.next_storage_cleanup:
                cleanup_closed_rooms(self, now=ts)
                self._prune_inactive_actor_profiles()
                self.next_storage_cleanup = time.monotonic() + CLEANUP_INTERVAL_SECONDS

        for data in to_publish:
            self.publish(data)
        for unlocked_map in to_emit_achievements:
            self._emit_achievements(unlocked_map)
        return advanced

    def drain_room(self, code: str, max_steps: int = 120) -> None:
        """Deterministically advance all pending scheduled steps for a room (useful in tests)."""
        for _ in range(max_steps):
            with self.lock:
                row = db.session.get(Room, code.upper())
                if not row or not (row.payload or {}).get("next"):
                    return
                due = float(row.payload["next"]["at"]) + 0.01
            self.tick(now=due)

    # --- Socket.IO presence & broadcasting ---

    def _unsubscribe_locked(self, sid: str, *, prune_profile: bool = True) -> dict | None:
        conn = self.connections.pop(sid, None)
        spec = self.spectators.pop(sid, None)
        entry = conn or spec
        if not entry:
            return None
        code, actor_key = entry
        sids = self.user_sockets.get(actor_key)
        if sids:
            sids.discard(sid)
            if not sids:
                self.user_sockets.pop(actor_key, None)
        if prune_profile and actor_key not in self._active_socket_actors():
            self.actor_profiles.pop(actor_key, None)
        if conn and actor_key not in self._connected_actors(code):
            row = db.session.get(Room, code)
            payload = row.payload if row else None
            if (
                row
                and row.status == "playing"
                and isinstance(payload, dict)
                and not payload.get("closed")
            ):
                if payload.get("mode", row.mode) == "solo":
                    self.room_last_poll[code] = time.time()
                else:
                    self.seat_departures[(code, actor_key)] = (
                        time.time() + self.disconnect_leave_seconds()
                    )
            if row:
                return copy.deepcopy(row.payload)
        if spec:
            row = db.session.get(Room, code)
            payload = row.payload if row else None
            if (
                row
                and row.status == "playing"
                and isinstance(payload, dict)
                and payload.get("mode") == "online"
                and not payload.get("closed")
                and not payload.get("_storage_pruned")
            ):
                return copy.deepcopy(payload)
        return None

    def subscribe(self, sid: str, code: str, actor: dict) -> dict:
        clean = str(code or "").strip().upper()
        prev_publish_data: dict | None = None
        with self.lock:
            self._assert_not_deleted(actor)
            self._remember_actor_profile(actor)
            row = self._get_row(clean)
            data = copy.deepcopy(row.payload)
            mine = self._viewer_seat_index(data, actor["key"])
            if data.get("_storage_pruned") or data.get("closed"):
                raise Rejected("This table has closed.", code="ROOM_CLOSED", status=409)
            now_ts = time.time()
            self.room_last_poll[clean] = now_ts
            if mine is not None:
                changed = self._refresh_appearance(data, mine, actor)
                data["seats"][mine]["lastSeen"] = now_ts
                if changed:
                    data["revision"] += 1
                    row.payload = data
                    row.updated_at = utcnow()
                    db.session.commit()
            prev_publish_data = self._unsubscribe_locked(sid, prune_profile=False)
            if mine is not None:
                self.connections[sid] = (clean, actor["key"])
                self.seat_departures.pop((clean, actor["key"]), None)
            else:
                self.spectators[sid] = (clean, actor["key"])
            self.user_sockets.setdefault(actor["key"], set()).add(sid)
            view = self.view(data, actor["key"])
        if prev_publish_data and prev_publish_data.get("code") != data.get("code"):
            self.publish(prev_publish_data)
        self.publish(data)
        return view

    def unsubscribe(self, sid: str) -> None:
        with self.lock:
            publish_data = self._unsubscribe_locked(sid)
        if publish_data:
            self.publish(publish_data)

    def disconnect_from_room(self, code: str, actor_key: str, reason: str) -> None:
        sids_to_drop = []
        with self.lock:
            for sid, (c, a) in list(self.connections.items()):
                if c == code and a == actor_key:
                    self.connections.pop(sid, None)
                    sids_to_drop.append(sid)
            for sid, (c, a) in list(self.spectators.items()):
                if c == code and a == actor_key:
                    self.spectators.pop(sid, None)
                    sids_to_drop.append(sid)
            user_sids = self.user_sockets.get(actor_key)
            if user_sids:
                for sid in sids_to_drop:
                    user_sids.discard(sid)
                if not user_sids:
                    self.user_sockets.pop(actor_key, None)
            if actor_key not in self._active_socket_actors():
                self.actor_profiles.pop(actor_key, None)
        for sid in sids_to_drop:
            try:
                self.socketio.emit(
                    "blackjack:removed",
                    {"code": code, "reason": reason},
                    to=sid,
                    namespace=NAMESPACE,
                )
                self.socketio.server.disconnect(sid, namespace=NAMESPACE)
            except Exception:
                pass

    def disconnect_actor(self, actor_key: str, reason: str) -> None:
        sids: list[tuple[str, str]] = []
        spectated_rooms: list[dict] = []
        with self.lock:
            self.actor_profiles.pop(actor_key, None)
            spectated_codes: set[str] = set()
            for sid, (code, a) in list(self.connections.items()):
                if a == actor_key:
                    self.connections.pop(sid, None)
                    sids.append((sid, code))
            for sid, (code, a) in list(self.spectators.items()):
                if a == actor_key:
                    self.spectators.pop(sid, None)
                    sids.append((sid, code))
                    spectated_codes.add(code)
            self.user_sockets.pop(actor_key, None)
            for code in spectated_codes:
                row = db.session.get(Room, code)
                payload = row.payload if row else None
                if (
                    row
                    and row.status == "playing"
                    and isinstance(payload, dict)
                    and payload.get("mode") == "online"
                    and not payload.get("closed")
                    and not payload.get("_storage_pruned")
                ):
                    spectated_rooms.append(copy.deepcopy(payload))
        for sid, code in sids:
            try:
                self.socketio.emit(
                    "blackjack:removed",
                    {"code": code, "reason": reason},
                    to=sid,
                    namespace=NAMESPACE,
                )
                self.socketio.server.disconnect(sid, namespace=NAMESPACE)
            except Exception:
                pass
        for room_data in spectated_rooms:
            self.publish(room_data)

    def disconnect_spectators(self, code: str, reason: str = "room_closed") -> None:
        sids_to_drop: list[str] = []
        disconnected_actors: set[str] = set()
        with self.lock:
            for sid, (c, actor_key) in list(self.spectators.items()):
                if c == code:
                    self.spectators.pop(sid, None)
                    sids_to_drop.append(sid)
                    disconnected_actors.add(actor_key)
                    user_sids = self.user_sockets.get(actor_key)
                    if user_sids:
                        user_sids.discard(sid)
                        if not user_sids:
                            self.user_sockets.pop(actor_key, None)
            if disconnected_actors:
                active = self._active_socket_actors()
                for actor_key in disconnected_actors:
                    if actor_key not in active:
                        self.actor_profiles.pop(actor_key, None)
        for sid in sids_to_drop:
            try:
                self.socketio.emit(
                    "blackjack:removed",
                    {"code": code, "reason": reason},
                    to=sid,
                    namespace=NAMESPACE,
                )
                self.socketio.server.disconnect(sid, namespace=NAMESPACE)
            except Exception:
                pass

    def publish(self, data: dict) -> None:
        code = data.get("code")
        if not code:
            return
        if data.get("closed") or data.get("status") == "closed":
            with self.lock:
                self.room_last_poll.pop(code, None)
            self.disconnect_spectators(code, reason="room_closed")
        with self.lock:
            targets = [
                (sid, actor)
                for sid, (c, actor) in [*self.connections.items(), *self.spectators.items()]
                if c == code
            ]
            payloads = []
            for sid, actor in targets:
                try:
                    payloads.append((sid, self.view(data, actor)))
                except Rejected:
                    pass
        for sid, view in payloads:
            try:
                self.socketio.emit("blackjack:state", view, to=sid, namespace=NAMESPACE)
            except Exception:
                pass

    def _emit_achievements(self, unlocked_by_user: dict[int, list[dict]]) -> None:
        if not unlocked_by_user:
            return
        for user_id, items in unlocked_by_user.items():
            actor_key = f"account:{user_id}"
            with self.lock:
                sids = list(self.user_sockets.get(actor_key, ()))
            for sid in sids:
                try:
                    self.socketio.emit(
                        "blackjack:achievements",
                        {"achievements": items},
                        to=sid,
                        namespace=NAMESPACE,
                    )
                except Exception:
                    pass
