"""Single-worker Blackjack runtime managing durable rooms, Socket.IO, and move clock.

Combines Golf's `GolfRuntime` (`RLock`, scheduled move clock, per-viewer `actionTokens`,
spectator support, guest-to-account lobby transfer) with Hand & Foot's normalized
`blackjack_receipts` idempotency and server-authoritative solo + multiplayer tables.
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

from . import bots, engine
from .game_limits import CreationLimiter, ensure_capacity
from .models import DeletedAccount, Receipt, Room, db
from .statistics import record_settled_round
from .storage_cleanup import CLEANUP_INTERVAL_SECONDS, cleanup_closed_rooms, mark_closed
from .time_utils import utcnow

logger = logging.getLogger(__name__)

NAMESPACE = "/blackjack"
SOCKET_PATH = "/blackjack/socket.io"
ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
LOBBY_RECONNECT_SECONDS = 120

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
    "start",
    "close",
    "leave",
    "remove_player",
    "add_chip",
    "clear_bet",
    "rebet",
    "lock_bet",
    "hit",
    "stand",
    "double",
    "split",
    "insurance_take",
    "insurance_decline",
    "next_round",
    "rebuy",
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


class BlackjackRuntime:
    def __init__(self, app, socketio):
        self.app = app
        self.socketio = socketio
        self.lock = threading.RLock()
        self.limiter = CreationLimiter()
        self.connections: dict[str, tuple[str, str]] = {}  # sid -> (code, actor_key)
        self.spectators: dict[str, tuple[str, str]] = {}  # sid -> (code, actor_key)
        self.user_sockets: dict[str, set[str]] = {}  # actor_key -> {sid}
        self.lobby_departures: dict[tuple[str, str], float] = {}
        self.worker: threading.Thread | None = None
        self.stop_event = threading.Event()
        self.next_storage_cleanup = time.monotonic() + CLEANUP_INTERVAL_SECONDS

    def timings(self) -> dict[str, float]:
        configured = self.app.config.get("BLACKJACK_TIMINGS") or {}
        return {**DEFAULT_TIMINGS, **configured}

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
        """Close stale disconnected waiting lobbies left over from a prior process."""
        closed = 0
        with self.lock:
            connected_codes = {code for code, _ in self.connections.values()}
            rows = Room.query.filter_by(status="lobby").all()
            for row in rows:
                if row.code in connected_codes:
                    continue
                data = copy.deepcopy(row.payload or {})
                if data.get("_storage_pruned") or data.get("closed"):
                    continue
                mark_closed(data, "empty")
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
            self.next_storage_cleanup = time.monotonic() + CLEANUP_INTERVAL_SECONDS
            return result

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

    def action_token(self, data: dict, seat_index: int, action: str) -> str:
        seat = data["seats"][seat_index]
        context = [data["code"], seat["actorKey"], action, data["status"], data["phase"]]
        if action in ("leave", "close"):
            context.append(data.get("closed", False))
        elif action in ("start", "remove_player"):
            context.append([s["actorKey"] for s in data["seats"] if not s.get("left")])
        elif action in ("add_chip", "clear_bet", "rebet", "lock_bet"):
            context += [data["roundNumber"], seat["bet"], seat["betLocked"], seat["bankroll"]]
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
            context += [data["roundNumber"]]
        elif action == "rebuy":
            context += [seat["bankroll"]]
        return hashlib.sha256(json.dumps(context, sort_keys=True).encode()).hexdigest()

    def view(self, data: dict, actor_key: str) -> dict:
        mine = self._viewer_seat_index(data, actor_key)
        tokens = (
            {act: self.action_token(data, mine, act) for act in ACTIONS}
            if mine is not None and not data.get("_storage_pruned")
            else {}
        )
        return engine.project_room(
            data, actor_key, self._connected_actors(data["code"]), tokens
        )

    def _peer_cue_delay(self, data: dict, timings: dict[str, float]) -> float:
        """Hold the next scheduled bot/dealer step until clients finish showing a peer's action cue."""
        if data.get("mode") != "online":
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

        if phase == "betting" and data["mode"] == "online":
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
                delay = t["deal_step_online"] if data["mode"] == "online" else t["deal_step_solo"]
            data["next"] = {"kind": "deal_step", "at": ts + delay}
            return

        if phase == "player_turn":
            idx = data.get("activeSeatIndex", 0)
            active = data["seats"][idx] if 0 <= idx < len(data["seats"]) else None
            if active and (active["isBot"] or active.get("left")):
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

    def _validate_bankroll(self, value) -> float:
        if type(value) is bool:
            raise Rejected(
                "Choose a supported starting bankroll ($500, $1,000, $2,500, or $5,000).",
                code="INVALID_BANKROLL",
                status=400,
            )
        try:
            amount = int(value)
        except (TypeError, ValueError, OverflowError):
            amount = 1000
        if amount not in engine.ALLOWED_STARTING_BANKROLLS:
            raise Rejected(
                "Choose a supported starting bankroll ($500, $1,000, $2,500, or $5,000).",
                code="INVALID_BANKROLL",
                status=400,
            )
        return float(amount)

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
            if db.session.get(DeletedAccount, user.id) is not None:
                raise Rejected("This account has been deleted.", code="ACCOUNT_DELETED", status=403)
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

        return engine.make_seat(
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

    def create_solo(
        self,
        actor: dict,
        *,
        starting_bankroll: int = 1000,
        utc_offset: int = 0,
        request_id: str | None = None,
    ) -> dict:
        bankroll = self._validate_bankroll(starting_bankroll)
        with self.lock:
            if request_id:
                existing = self._find_created_room(actor["key"], request_id)
                if existing:
                    return self.view(existing.payload, actor["key"])

            self.limiter.check_rate(actor["key"])
            ensure_capacity(actor["key"])

            code = _generate_code()
            seat = self._seat_from_actor(
                actor, seat_id="self", bankroll=bankroll, utc_offset=utc_offset
            )
            data = engine.create_initial_room(
                code=code,
                mode="solo",
                capacity=1,
                starting_bankroll=bankroll,
                host_actor_key=actor["key"],
                seats=[seat],
                status="playing",
            )
            if request_id:
                data["createRequest"] = [actor["key"], request_id]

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
            return self.view(data, actor["key"])

    def create_lobby(
        self,
        actor: dict,
        *,
        capacity: int = 6,
        starting_bankroll: int = 1000,
        guest_name: str | None = None,
        utc_offset: int = 0,
        request_id: str | None = None,
    ) -> dict:
        bankroll = self._validate_bankroll(starting_bankroll)
        if type(capacity) is bool:
            raise Rejected("Tables support between 2 and 6 players.", code="INVALID_CAPACITY", status=400)
        try:
            cap = int(capacity)
        except (TypeError, ValueError, OverflowError):
            cap = 6
        if not 2 <= cap <= 6:
            raise Rejected("Tables support between 2 and 6 players.", code="INVALID_CAPACITY", status=400)

        with self.lock:
            if request_id:
                existing = self._find_created_room(actor["key"], request_id)
                if existing:
                    return self.view(existing.payload, actor["key"])

            self.limiter.check_rate(actor["key"])
            ensure_capacity(actor["key"])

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
                capacity=cap,
                starting_bankroll=bankroll,
                host_actor_key=actor["key"],
                seats=[seat],
                status="lobby",
            )
            if request_id:
                data["createRequest"] = [actor["key"], request_id]

            row = Room(
                code=code,
                mode="online",
                status="lobby",
                payload=data,
                updated_at=utcnow(),
            )
            db.session.add(row)
            db.session.commit()
            self.limiter.record(actor["key"])
            return self.view(data, actor["key"])

    def _find_created_room(self, actor_key: str, request_id: str) -> Room | None:
        rows = Room.query.order_by(Room.updated_at.desc()).limit(50).all()
        for row in rows:
            req = (row.payload or {}).get("createRequest")
            if isinstance(req, list) and len(req) == 2 and req[0] == actor_key and req[1] == request_id:
                return row
        return None

    def join_lobby(
        self,
        actor: dict,
        code: str,
        *,
        guest_name: str | None = None,
        utc_offset: int = 0,
    ) -> dict:
        disconnected_guest: tuple[str, str, str] | None = None
        publish_data: dict | None = None
        rejected_banned: Rejected | None = None
        with self.lock:
            row = self._get_row(code)
            data = copy.deepcopy(row.payload)
            if data.get("_storage_pruned") or data.get("closed"):
                raise Rejected("This lobby is closed.", code="LOBBY_CLOSED", status=409)
            if data["mode"] != "online":
                raise Rejected("That table is not a multiplayer room.", code="NOT_FOUND", status=404)

            # Prioritize an existing seat matching actor["key"] before matching an
            # anonymous guest seat from this browser, and deduplicate if both exist.
            account_seat = next(
                (
                    s
                    for s in data["seats"]
                    if not s["isBot"]
                    and not s.get("left")
                    and s["actorKey"] == actor["key"]
                ),
                None,
            )
            guest_key = actor.get("guest_key")
            guest_seat = (
                next(
                    (
                        s
                        for s in data["seats"]
                        if not s["isBot"]
                        and not s.get("left")
                        and s.get("userId") is None
                        and s["actorKey"] == guest_key
                        and s.get("guestKey") in (None, guest_key)
                    ),
                    None,
                )
                if data["status"] == "lobby" and actor["user"] is not None and guest_key
                else None
            )

            if (
                account_seat is None
                and guest_seat is not None
                and (data.get("removed") or {}).get(actor["key"]) == "removed_by_host"
            ):
                data["seats"] = [s for s in data["seats"] if s is not guest_seat]
                self.lobby_departures.pop((row.code, guest_key), None)
                if not data["seats"]:
                    mark_closed(data, "empty")
                    row.status = "closed"
                elif data["hostActorKey"] == guest_key:
                    data["hostActorKey"] = data["seats"][0]["actorKey"]
                data["revision"] += 1
                row.payload = data
                row.updated_at = utcnow()
                db.session.commit()
                disconnected_guest = (row.code, guest_key, "removed_by_host")
                publish_data = data
                rejected_banned = Rejected(
                    "The host removed you from this lobby.",
                    code="REMOVED_BY_HOST",
                    status=403,
                    reason="removed_by_host",
                )
            elif account_seat is not None or guest_seat is not None:
                if (
                    account_seat is not None
                    and guest_seat is not None
                    and account_seat is not guest_seat
                ):
                    data["seats"] = [s for s in data["seats"] if s is not guest_seat]
                    seat = account_seat
                    if data["hostActorKey"] in (guest_key, actor["key"]):
                        data["hostActorKey"] = actor["key"]
                        data["seats"] = [seat, *[s for s in data["seats"] if s is not seat]]
                    self.lobby_departures.pop((row.code, guest_key), None)
                    disconnected_guest = (row.code, guest_key, "signed_in")
                elif account_seat is not None:
                    seat = account_seat
                else:
                    seat = guest_seat
                    if data["hostActorKey"] == guest_key:
                        data["hostActorKey"] = actor["key"]
                    self.lobby_departures.pop((row.code, guest_key), None)
                    disconnected_guest = (row.code, guest_key, "signed_in")

                if actor["user"] is not None:
                    seat["actorKey"] = actor["key"]
                    seat["userId"] = actor["user"].id
                    seat["guestKey"] = None
                    seat["displayName"] = actor["user"].username
                    seat["name"] = "".join(actor["user"].username.lower().split()) or "player"
                    seat["iconKey"] = actor["user"].profile_icon or "crown"
                    seat["cardBack"] = actor["user"].blackjack_card_back or "midnight-espresso"
                if isinstance(data.get("removed"), dict):
                    data["removed"].pop(actor["key"], None)
                seat["utcOffsetMinutes"] = utc_offset
                seat["lastSeen"] = time.time()
                self.lobby_departures.pop((row.code, actor["key"]), None)
                data["revision"] += 1
                row.payload = data
                row.updated_at = utcnow()
                db.session.commit()
                publish_data = data
                view = self.view(data, actor["key"])
            else:
                if data["status"] != "lobby":
                    raise Rejected("This game has already started.", code="GAME_STARTED", status=409)
                if (data.get("removed") or {}).get(actor["key"]) == "removed_by_host":
                    raise Rejected(
                        "The host removed you from this lobby.",
                        code="REMOVED_BY_HOST",
                        status=403,
                        reason="removed_by_host",
                    )
                if len(data["seats"]) >= data["capacity"]:
                    raise Rejected("This lobby is full.", code="LOBBY_FULL", status=409)

                ensure_capacity(actor["key"])

                # Disambiguate identical guest display names
                new_seat = self._seat_from_actor(
                    actor,
                    seat_id=f"seat-{len(data['seats'])}-{secrets.token_hex(2)}",
                    bankroll=data["startingBankroll"],
                    guest_name=guest_name,
                    utc_offset=utc_offset,
                )
                taken = {s["displayName"].lower() for s in data["seats"]}
                if actor["user"] is None and new_seat["displayName"].lower() in taken:
                    base = new_seat["displayName"]
                    suffix = 2
                    while f"{base} {suffix}".lower() in taken:
                        suffix += 1
                    new_seat["displayName"] = f"{base} {suffix}"[:24]
                    new_seat["name"] = "".join(new_seat["displayName"].lower().split())

                data["seats"].append(new_seat)
                if isinstance(data.get("removed"), dict):
                    data["removed"].pop(actor["key"], None)
                data["revision"] += 1
                row.payload = data
                row.updated_at = utcnow()
                db.session.commit()
                publish_data = data
                view = self.view(data, actor["key"])

        if disconnected_guest is not None:
            self.disconnect_from_room(
                disconnected_guest[0],
                disconnected_guest[1],
                reason=disconnected_guest[2],
            )
        if publish_data is not None:
            self.publish(publish_data)
        if rejected_banned is not None:
            raise rejected_banned
        return view

    def transfer_guest_lobbies(self, actor: dict, guest_key: str) -> None:
        """Upgrade waiting lobby seats from a guest browser key to the signed-in account.

        Started games are never transferred (matches Golf & Hand & Foot).
        """
        user = actor.get("user")
        if not user or not guest_key:
            return
        account_key = actor["key"]
        touched: list[dict] = []
        disconnected: list[tuple[str, str, str]] = []

        with self.lock:
            rows = Room.query.filter_by(mode="online", status="lobby").all()
            for row in rows:
                data = copy.deepcopy(row.payload)
                if data.get("closed") or data.get("_storage_pruned"):
                    continue
                guest_seat = next(
                    (
                        s
                        for s in data["seats"]
                        if not s["isBot"]
                        and not s.get("left")
                        and s.get("userId") is None
                        and s["actorKey"] == guest_key
                        and s.get("guestKey") in (None, guest_key)
                    ),
                    None,
                )
                if not guest_seat:
                    continue

                if (data.get("removed") or {}).get(account_key) == "removed_by_host":
                    data["seats"] = [s for s in data["seats"] if s is not guest_seat]
                    self.lobby_departures.pop((row.code, guest_key), None)
                    if not data["seats"]:
                        mark_closed(data, "empty")
                        row.status = "closed"
                    elif data["hostActorKey"] == guest_key:
                        data["hostActorKey"] = data["seats"][0]["actorKey"]
                    data["revision"] += 1
                    row.payload = data
                    row.updated_at = utcnow()
                    touched.append(data)
                    disconnected.append((row.code, guest_key, "removed_by_host"))
                    continue

                account_seat = next(
                    (
                        s
                        for s in data["seats"]
                        if not s["isBot"] and not s.get("left") and s["actorKey"] == account_key
                    ),
                    None,
                )

                if account_seat and account_seat is not guest_seat:
                    data["seats"] = [s for s in data["seats"] if s is not guest_seat]
                    target = account_seat
                else:
                    target = guest_seat

                target["actorKey"] = account_key
                target["userId"] = user.id
                target["guestKey"] = None
                target["displayName"] = user.username
                target["name"] = "".join(user.username.lower().split()) or "player"
                target["iconKey"] = user.profile_icon or "crown"
                target["cardBack"] = user.blackjack_card_back or "midnight-espresso"
                target["lastSeen"] = time.time()

                if isinstance(data.get("removed"), dict):
                    data["removed"].pop(account_key, None)
                self.lobby_departures.pop((row.code, guest_key), None)
                self.lobby_departures.pop((row.code, account_key), None)

                if data["hostActorKey"] in (guest_key, account_key):
                    data["hostActorKey"] = account_key
                    data["seats"] = [target, *[s for s in data["seats"] if s is not target]]

                data["revision"] += 1
                row.payload = data
                row.updated_at = utcnow()
                touched.append(data)
                disconnected.append((row.code, guest_key, "signed_in"))

            if touched:
                db.session.commit()

        if touched:
            for code, target_key, reason in disconnected:
                self.disconnect_from_room(code, target_key, reason=reason)
            for data in touched:
                self.publish(data)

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
            row = self._get_row(code)
            data = copy.deepcopy(row.payload)
            if data.get("_storage_pruned"):
                self._find_seat_index(data, actor["key"])
                return self.view(data, actor["key"])
            mine = self._viewer_seat_index(data, actor["key"])
            if mine is not None:
                changed = self._refresh_appearance(data, mine, actor, utc_offset=utc_offset)
                data["seats"][mine]["lastSeen"] = time.time()
                if changed:
                    data["revision"] += 1
                    row.payload = data
                    row.updated_at = utcnow()
                    db.session.commit()
                    publish_data = data
            view = self.view(data, actor["key"])
        if publish_data is not None:
            self.publish(publish_data)
        return view

    def active_rooms(self, actor: dict) -> list[dict]:
        with self.lock:
            rows = (
                Room.query.filter(Room.status != "closed")
                .order_by(Room.updated_at.desc())
                .all()
            )
            result = []
            for row in rows:
                data = row.payload or {}
                if data.get("closed") or data.get("_storage_pruned"):
                    continue
                seat = next(
                    (
                        s
                        for s in data.get("seats", [])
                        if s.get("actorKey") == actor["key"]
                        and not s.get("left")
                        and not s.get("isBot")
                    ),
                    None,
                )
                if not seat:
                    continue

                is_online = data["mode"] == "online"
                shoe_pct = (
                    round((len(data.get("shoe", [])) / data["shoeTotal"]) * 100)
                    if data.get("shoeTotal")
                    else 100
                )
                net = round(seat["bankroll"] - seat.get("startingBankroll", 1000), 2)
                delta = f" ({engine.format_signed_currency(net)})" if abs(net) >= 0.01 else ""
                active_seat = (
                    data["seats"][data["activeSeatIndex"]]
                    if data.get("phase") == "player_turn"
                    and 0 <= data.get("activeSeatIndex", 0) < len(data["seats"])
                    else None
                )
                your_turn = bool(
                    (data.get("phase") == "player_turn" and active_seat and active_seat["id"] == seat["id"])
                    or (data.get("phase") == "betting" and not seat.get("betLocked"))
                    or (data.get("phase") == "insurance" and engine.can_take_insurance(seat, data))
                )

                if data["status"] == "lobby":
                    title = f"Online Lobby · {row.code}"
                    mode_label = f"Multiplayer · {len(data['seats'])}/{data['capacity']} Players"
                    progress = f"Starting bankroll {engine.format_currency(data['startingBankroll'])}"
                    status_text = "Waiting in lobby to start"
                    route = f"/game/lobby/{row.code}"
                elif is_online:
                    title = f"Online Table · {row.code}"
                    mode_label = f"Multiplayer · {len(data['seats'])}/{data['capacity']} Seats"
                    progress = f"Hand {data['roundNumber']} · Your stack {engine.format_currency(seat['bankroll'])}{delta}"
                    status_text = "Your turn" if your_turn else data.get("statusMessage", "In progress")
                    route = f"/room/{row.code}"
                else:
                    title = "Solo Shoe"
                    mode_label = "6-Deck · H17 · 3:2"
                    progress = f"Hand {data['roundNumber']} · Bankroll {engine.format_currency(seat['bankroll'])}{delta}"
                    status_text = f"{'Your turn' if your_turn else data.get('statusMessage', 'In progress')} · {shoe_pct}% shoe remaining"
                    route = f"/room/{row.code}"

                result.append(
                    {
                        "id": row.code,
                        "code": row.code,
                        "title": title,
                        "mode": mode_label,
                        "progress": progress,
                        "status": status_text,
                        "multiplayer": is_online,
                        "stage": data["status"],
                        "yourTurn": your_turn,
                        "route": route,
                        "concedeMessage": (
                            f"Leave table {row.code}? Other seated players will continue playing."
                            if is_online
                            else "Leave this solo shoe? Your completed hands are already recorded."
                        ),
                    }
                )
            return result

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
            row = self._get_row(code)
            data = copy.deepcopy(row.payload)
            if data.get("_storage_pruned"):
                raise Rejected("This table is no longer active.", code="ROOM_CLOSED", status=409)

            seat_idx = self._find_seat_index(data, actor["key"])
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
                    return self.view(data, actor["key"])

            # Optional revision / actionToken concurrency guard
            req_revision = payload.get("revision")
            if req_revision is not None:
                if type(req_revision) is not int or req_revision < 0:
                    raise Rejected("Invalid table revision.", code="INVALID_REVISION", status=400)
            if req_revision is not None and req_revision != data["revision"]:
                # Allow non-conflicting actions if matching actionToken is provided
                req_token = payload.get("actionToken")
                expected_token = self.action_token(data, seat_idx, action)
                if not req_token or req_token != expected_token:
                    raise Rejected(
                        "Table state changed. Please try again.",
                        code="STALE_STATE",
                        status=409,
                        state=self.view(data, actor["key"]),
                    )
            elif payload.get("actionToken") is not None:
                expected_token = self.action_token(data, seat_idx, action)
                if payload["actionToken"] != expected_token:
                    raise Rejected(
                        "That move is no longer valid.",
                        code="STALE_STATE",
                        status=409,
                        state=self.view(data, actor["key"]),
                    )

            data, disconnected_actor = self._apply_action(data, seat_idx, actor, action, payload)

            newly_unlocked = self._record_settled_round_if_needed(data)

            self.schedule_next_work(data)

            row.status = data["status"]
            row.payload = data
            row.updated_at = utcnow()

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

            # Compute response view before releasing lock (if actor left, return minimal closed/left view)
            if action in ("leave", "close"):
                response_view = engine.project_room(
                    data, actor["key"], self._connected_actors(row.code), {}
                )
            else:
                response_view = self.view(data, actor["key"])

        if disconnected_actor:
            self.disconnect_from_room(row.code, disconnected_actor[0], reason=disconnected_actor[1])
        self.publish(data)
        self._emit_achievements(newly_unlocked)
        return response_view

    def _apply_action(
        self, data: dict, seat_idx: int, actor: dict, action: str, payload: dict
    ) -> tuple[dict, tuple[str, str] | None]:
        seat = data["seats"][seat_idx]
        seat_id = seat["id"]

        if action == "close":
            if data["hostActorKey"] != actor["key"]:
                raise Rejected("Only the host can close this lobby.", code="FORBIDDEN", status=403)
            if data["status"] != "lobby":
                raise Rejected("Only waiting lobbies can be closed.", code="INVALID_STATE", status=409)
            mark_closed(data, "host_closed")
            data["revision"] += 1
            return data, None

        if action == "remove_player":
            if data["hostActorKey"] != actor["key"]:
                raise Rejected(
                    "Only the host can remove players from this lobby.",
                    code="FORBIDDEN",
                    status=403,
                )
            if data["status"] != "lobby" or data.get("closed"):
                raise Rejected(
                    "Players can only be removed while waiting in the lobby.",
                    code="INVALID_STATE",
                    status=409,
                )
            target_seat = None
            if payload.get("seatId") is not None:
                target_id = str(payload["seatId"])
                target_seat = next((s for s in data["seats"] if s["id"] == target_id), None)
            elif payload.get("seatIndex") is not None:
                raw_idx = payload["seatIndex"]
                if type(raw_idx) is int and 0 <= raw_idx < len(data["seats"]):
                    target_seat = data["seats"][raw_idx]
            if target_seat is None:
                raise Rejected("Choose a seated player to remove.", code="INVALID_TARGET", status=400)
            if target_seat["actorKey"] in (actor["key"], data["hostActorKey"]):
                raise Rejected(
                    "The host cannot remove themselves. Leave or close the lobby instead.",
                    code="INVALID_TARGET",
                    status=400,
                )
            target_actor = target_seat["actorKey"]
            data["seats"] = [s for s in data["seats"] if s["id"] != target_seat["id"]]
            data.setdefault("removed", {})[target_actor] = "removed_by_host"
            self.lobby_departures.pop((data["code"], target_actor), None)
            data["revision"] += 1
            return data, (target_actor, "removed_by_host")

        if action == "start":
            if data["hostActorKey"] != actor["key"]:
                raise Rejected("Only the host can start the game.", code="FORBIDDEN", status=403)
            if data["status"] != "lobby" or data.get("closed"):
                raise Rejected("This lobby cannot be started.", code="INVALID_STATE", status=409)
            fill_bots = bool(payload.get("fillBots")) or len(data["seats"]) < 2
            if len(data["seats"]) < 2 and not fill_bots:
                raise Rejected("Need at least 2 players or bots to start.", code="INVALID_STATE", status=400)
            if fill_bots and len(data["seats"]) < data["capacity"]:
                used = {s["displayName"].lower() for s in data["seats"]}
                available = [
                    p for p in bots.ONLINE_BOT_PROFILES if p["displayName"].lower() not in used
                ]
                bot_idx = 0
                while len(data["seats"]) < data["capacity"]:
                    profile = (
                        available[bot_idx]
                        if bot_idx < len(available)
                        else bots.ONLINE_BOT_PROFILES[bot_idx % len(bots.ONLINE_BOT_PROFILES)]
                    )
                    bot_idx += 1
                    data["seats"].append(
                        bots.create_bot_seat(
                            profile,
                            seat_index=len(data["seats"]),
                            bankroll=data["startingBankroll"],
                        )
                    )
            data["status"] = "playing"
            data["phase"] = "betting"
            data["fillBots"] = fill_bots
            data["statusMessage"] = "Place your wager to begin"
            data["revision"] += 1
            return data, None

        if action == "leave":
            if data["mode"] == "solo":
                mark_closed(data, "left")
                seat["left"] = True
                data["revision"] += 1
                return data, (actor["key"], "left")

            if data["status"] == "lobby":
                data["seats"] = [s for s in data["seats"] if s["actorKey"] != actor["key"]]
                data.setdefault("removed", {})[actor["key"]] = "left"
                if not data["seats"]:
                    mark_closed(data, "empty")
                elif data["hostActorKey"] == actor["key"]:
                    data["hostActorKey"] = data["seats"][0]["actorKey"]
                data["revision"] += 1
                return data, (actor["key"], "left")

            # Leaving an active online table: seat converts to bot so others can finish
            seat["left"] = True
            seat["isBot"] = True
            seat.setdefault("botStyle", "steady")
            data.setdefault("removed", {})[actor["key"]] = "left"
            remaining_humans = [
                s for s in data["seats"] if not s["isBot"] and not s.get("left")
            ]
            if not remaining_humans:
                mark_closed(data, "empty")
            else:
                if data["hostActorKey"] == actor["key"]:
                    data["hostActorKey"] = remaining_humans[0]["actorKey"]
                if data["phase"] == "insurance" and not seat.get("insuranceDecided"):
                    data = engine.resolve_insurance_decision(data, seat_id, False)
                elif data["phase"] == "betting":
                    data = self._maybe_deal_if_all_humans_locked(data)
            data["revision"] += 1
            return data, (actor["key"], "left")

        if data["status"] != "playing" or data.get("closed"):
            raise Rejected("This table is not actively playing.", code="INVALID_STATE", status=409)

        if action == "add_chip":
            if data["phase"] != "betting":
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
            if data["phase"] != "betting":
                raise Rejected("Wagers can only be cleared during betting.", code="INVALID_PHASE", status=409)
            seat["bet"] = 0
            seat["betLocked"] = False
            data["revision"] += 1
            return data, None

        if action == "rebet":
            if data["phase"] != "betting":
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
            if data["phase"] != "betting":
                raise Rejected("Betting is already closed.", code="INVALID_PHASE", status=409)
            if seat["bet"] < engine.MIN_BET:
                raise Rejected("Place at least the minimum $5 wager first.", code="INVALID_BET", status=400)
            seat["betLocked"] = True
            seat["lastBet"] = seat["bet"]
            data = self._maybe_deal_if_all_humans_locked(data)
            if data["phase"] == "betting":
                data["revision"] += 1
                data["statusMessage"] = "Waiting for other players to place bets"
            return data, None

        if action in ("insurance_take", "insurance_decline"):
            if data["phase"] != "insurance":
                raise Rejected("Insurance is not being offered right now.", code="INVALID_PHASE", status=409)
            return engine.resolve_insurance_decision(
                data, seat_id, take=(action == "insurance_take")
            ), None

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
                return engine.apply_hit(data, seat_id), None
            if action == "stand":
                return engine.apply_stand(data, seat_id), None
            if action == "double":
                return engine.apply_double(data, seat_id), None
            return engine.apply_split(data, seat_id), None

        if action == "next_round":
            if data["phase"] != "settled":
                raise Rejected("Wait for the round to settle first.", code="INVALID_PHASE", status=409)
            auto_rebet = bool(payload.get("autoRebet"))
            last_bet = seat.get("lastBet", 50)
            reset = engine.reset_for_next_betting_round(
                data, keep_last_bet_for_seat_id=seat_id, rebet_amount=last_bet
            )
            if auto_rebet and last_bet >= engine.MIN_BET:
                updated_seat = next(s for s in reset["seats"] if s["id"] == seat_id)
                if updated_seat["bet"] >= engine.MIN_BET:
                    updated_seat["betLocked"] = True
                    reset = self._maybe_deal_if_all_humans_locked(reset)
                    if reset["phase"] == "betting":
                        reset["statusMessage"] = "Waiting for other players to place bets"
            return reset, None

        if action == "rebuy":
            if data["phase"] not in ("betting", "settled"):
                raise Rejected("Top up between hands.", code="INVALID_PHASE", status=409)
            raw_rebuy = payload.get("amount")
            if raw_rebuy is not None:
                if (
                    type(raw_rebuy) is bool
                    or not isinstance(raw_rebuy, (int, float))
                    or not math.isfinite(raw_rebuy)
                ):
                    raise Rejected("Rebuy amount must be between $50 and $5,000.", code="INVALID_AMOUNT", status=400)
                amount = float(raw_rebuy)
            else:
                amount = float(data["startingBankroll"] or 1000)
            if not 50 <= amount <= 5000:
                raise Rejected("Rebuy amount must be between $50 and $5,000.", code="INVALID_AMOUNT", status=400)
            was_broke = seat["bankroll"] < engine.MIN_BET
            seat["bankroll"] = engine.round_money(seat["bankroll"] + amount)
            if was_broke:
                seat["reboughtThisRound"] = True
            if (
                data["phase"] == "betting"
                and not seat.get("betLocked")
                and seat["bet"] < engine.MIN_BET
            ):
                seat["bet"] = engine.floor_to_min_bet(min(50, seat["bankroll"]))
            data["revision"] += 1
            return data, None

        raise Rejected("Unsupported action.", code="INVALID_ACTION", status=400)

    def _record_settled_round_if_needed(self, data: dict) -> dict[int, list[dict]]:
        if data.get("phase") != "settled":
            return {}
        round_num = data.get("roundNumber")
        if round_num in data.get("recordedRounds", []):
            return {}
        newly_unlocked = record_settled_round(data)
        data.setdefault("recordedRounds", []).append(round_num)
        for s in data.get("seats", []):
            if s.get("hands"):
                s["reboughtThisRound"] = False
        return newly_unlocked

    def _maybe_deal_if_all_humans_locked(self, data: dict) -> dict:
        all_humans_locked = all(
            s["isBot"] or s.get("left") or s["bankroll"] < engine.MIN_BET or s.get("betLocked")
            for s in data["seats"]
        )
        any_human_locked = any(
            not s["isBot"] and not s.get("left") and s.get("betLocked")
            for s in data["seats"]
        )
        if not (all_humans_locked and any_human_locked):
            return data

        tc = bots.compute_hi_lo_true_count(data["shoe"], data["dealer"]["cards"])
        for s in data["seats"]:
            if s["isBot"] and not s.get("betLocked"):
                bet = s["bet"] if s["bet"] >= engine.MIN_BET else bots.choose_bot_wager(s, true_count=tc)
                s["bet"] = bet
                s["lastBet"] = bet or s["lastBet"]
                s["betLocked"] = bet >= engine.MIN_BET
        return engine.begin_deal_round(data)

    def tick(self, now: float | None = None) -> int:
        """Advance all due scheduled table steps (bot bets, deal cards, bot turns, dealer)."""
        ts = time.time() if now is None else now
        advanced = 0
        to_publish: list[dict] = []
        to_emit_achievements: list[dict[int, list[dict]]] = []

        with self.lock:
            # 1. Process waiting lobby disconnect expirations
            expired_departures = [
                (code, actor_key)
                for (code, actor_key), deadline in list(self.lobby_departures.items())
                if ts >= deadline
            ]
            for code, actor_key in expired_departures:
                self.lobby_departures.pop((code, actor_key), None)
                if actor_key in self._connected_actors(code):
                    continue
                row = db.session.get(Room, code)
                if not row or row.status != "lobby":
                    continue
                data = copy.deepcopy(row.payload)
                if data.get("closed"):
                    continue
                before = len(data["seats"])
                data["seats"] = [s for s in data["seats"] if s["actorKey"] != actor_key]
                if len(data["seats"]) == before:
                    continue
                if not data["seats"]:
                    mark_closed(data, "empty", now=ts)
                    row.status = "closed"
                elif data["hostActorKey"] == actor_key:
                    data["hostActorKey"] = data["seats"][0]["actorKey"]
                data["revision"] += 1
                row.payload = data
                row.updated_at = utcnow()
                db.session.commit()
                to_publish.append(data)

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
                    updated = engine.advance_deal_step(updated)

                elif kind == "bot_turn" and updated["phase"] == "player_turn":
                    seat = updated["seats"][updated["activeSeatIndex"]]
                    if seat and (seat["isBot"] or seat.get("left")):
                        tc = bots.compute_hi_lo_true_count(
                            updated["shoe"], updated["dealer"]["cards"]
                        )
                        move = bots.choose_bot_action(
                            seat,
                            engine.get_dealer_upcard(updated["dealer"]),
                            true_count=tc,
                        )
                        if move == "hit":
                            updated = engine.apply_hit(updated, seat["id"], track_strategy=False)
                        elif move == "double":
                            updated = engine.apply_double(updated, seat["id"], track_strategy=False)
                        elif move == "split":
                            updated = engine.apply_split(updated, seat["id"], track_strategy=False)
                        else:
                            updated = engine.apply_stand(updated, seat["id"], track_strategy=False)

                elif kind == "dealer_step" and updated["phase"] == "dealer_turn":
                    updated = engine.advance_dealer_step(updated)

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

    def subscribe(self, sid: str, code: str, actor: dict) -> dict:
        clean = str(code or "").strip().upper()
        with self.lock:
            row = self._get_row(clean)
            data = copy.deepcopy(row.payload)
            mine = self._viewer_seat_index(data, actor["key"])
            if mine is not None and not data.get("_storage_pruned"):
                changed = self._refresh_appearance(data, mine, actor)
                data["seats"][mine]["lastSeen"] = time.time()
                if changed:
                    data["revision"] += 1
                    row.payload = data
                    row.updated_at = utcnow()
                    db.session.commit()
            self.unsubscribe(sid)
            if mine is not None:
                self.connections[sid] = (clean, actor["key"])
                self.lobby_departures.pop((clean, actor["key"]), None)
            else:
                self.spectators[sid] = (clean, actor["key"])
            self.user_sockets.setdefault(actor["key"], set()).add(sid)
            view = self.view(data, actor["key"])
        self.publish(data)
        return view

    def unsubscribe(self, sid: str) -> None:
        publish_data = None
        with self.lock:
            conn = self.connections.pop(sid, None)
            spec = self.spectators.pop(sid, None)
            entry = conn or spec
            if entry:
                code, actor_key = entry
                sids = self.user_sockets.get(actor_key)
                if sids:
                    sids.discard(sid)
                    if not sids:
                        self.user_sockets.pop(actor_key, None)
                if conn and actor_key not in self._connected_actors(code):
                    row = db.session.get(Room, code)
                    if row and row.status == "lobby" and not (row.payload or {}).get("closed"):
                        self.lobby_departures[(code, actor_key)] = (
                            time.time() + LOBBY_RECONNECT_SECONDS
                        )
                    if row:
                        publish_data = row.payload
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
        with self.lock:
            for sid, (code, a) in list(self.connections.items()):
                if a == actor_key:
                    self.connections.pop(sid, None)
                    sids.append((sid, code))
            for sid, (code, a) in list(self.spectators.items()):
                if a == actor_key:
                    self.spectators.pop(sid, None)
                    sids.append((sid, code))
            self.user_sockets.pop(actor_key, None)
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

    def disconnect_spectators(self, code: str, reason: str = "room_closed") -> None:
        sids_to_drop: list[str] = []
        with self.lock:
            for sid, (c, actor_key) in list(self.spectators.items()):
                if c == code:
                    self.spectators.pop(sid, None)
                    sids_to_drop.append(sid)
                    user_sids = self.user_sockets.get(actor_key)
                    if user_sids:
                        user_sids.discard(sid)
                        if not user_sids:
                            self.user_sockets.pop(actor_key, None)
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
