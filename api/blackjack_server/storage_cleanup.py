"""Periodic compaction of closed/abandoned rooms and stale receipts.

Matches Golf & Hand & Foot `storage_cleanup.py`:
- Runs at startup and hourly.
- Compacts closed rooms older than 24h (`_storage_pruned: True`), stripping shoe/cards/history
  while retaining summary metadata & `createRequest`.
- Deletes receipts (`blackjack_receipts`) for compacted rooms.
- Closes and compacts abandoned waiting lobbies with no connected players past grace period.
"""

from __future__ import annotations

import copy
import time
from datetime import timedelta

from .models import Receipt, Room, Wallet, db
from .time_utils import utcnow

CLEANUP_INTERVAL_SECONDS = 3600
RETENTION_SECONDS = 24 * 3600
LOBBY_ABANDON_SECONDS = 120
GUEST_WALLET_RETENTION_DAYS = 30
BATCH_LIMIT = 200


def mark_closed(data: dict, reason: str, now: float | None = None) -> None:
    ts = time.time() if now is None else now
    data["status"] = "closed"
    data["closed"] = True
    data["closedReason"] = reason
    data["next"] = None
    data.setdefault("_closed_at", ts)


def cleanup_closed_rooms(runtime, now: float | None = None, *, limit: int = BATCH_LIMIT) -> dict:
    ts = time.time() if now is None else now
    cutoff_dt = utcnow() - timedelta(seconds=RETENTION_SECONDS)
    connected_codes = {code for code, _ in runtime.connections.values()} | {
        code for code, _ in runtime.spectators.values()
    }

    compacted = 0
    receipts_deleted = 0
    lobbies_closed = 0

    rows = (
        Room.query.filter(
            (Room.status == "closed") | (Room.status == "lobby"),
            Room.payload["_storage_pruned"].as_boolean().is_not(True),
        )
        .order_by(Room.updated_at.asc())
        .all()
    )

    for row in rows:
        if compacted + lobbies_closed >= limit:
            break
        data = row.payload or {}
        if data.get("_storage_pruned"):
            continue

        if row.status == "lobby" and not data.get("closed"):
            if row.code in connected_codes:
                continue
            seats = [s for s in data.get("seats", []) if not s.get("isBot") and not s.get("left")]
            last_seen = max((s.get("lastSeen", data.get("createdAt", 0)) for s in seats), default=0)
            if ts - last_seen < LOBBY_ABANDON_SECONDS:
                continue
            updated = copy.deepcopy(data)
            mark_closed(updated, "empty", now=ts)
            row.status = "closed"
            row.payload = updated
            row.updated_at = utcnow()
            lobbies_closed += 1
            data = updated

        if row.status != "closed" or row.code in connected_codes:
            continue

        closed_at = data.get("_closed_at")
        if closed_at is not None and (ts - float(closed_at)) < RETENTION_SECONDS:
            continue
        if closed_at is None and row.updated_at > cutoff_dt:
            continue

        pruned = {
            "id": data.get("id"),
            "code": row.code,
            "mode": data.get("mode", row.mode),
            "status": "closed",
            "closed": True,
            "closedReason": data.get("closedReason"),
            "roundNumber": data.get("roundNumber", 0),
            "createRequest": data.get("createRequest"),
            "_closed_at": closed_at or ts,
            "_storage_pruned": True,
            "seats": [],
            "dealer": {"cards": [], "holeRevealed": True},
        }
        row.payload = pruned
        row.updated_at = utcnow()
        deleted_count = Receipt.query.filter_by(code=row.code).delete(synchronize_session=False)
        receipts_deleted += deleted_count
        compacted += 1

    stale_guest_cutoff = utcnow() - timedelta(days=GUEST_WALLET_RETENTION_DAYS)
    deleted_guest_wallets = (
        Wallet.query.filter(
            Wallet.user_id.is_(None),
            Wallet.updated_at < stale_guest_cutoff,
        ).delete(synchronize_session=False)
    )

    if compacted or lobbies_closed or deleted_guest_wallets:
        db.session.commit()

    return {
        "compacted_rooms": compacted,
        "deleted_receipts": receipts_deleted,
        "closed_lobbies": lobbies_closed,
        "deleted_guest_wallets": deleted_guest_wallets,
    }
