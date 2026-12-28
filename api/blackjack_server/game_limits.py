"""Creation rate limits and open-game capacity guards matching Golf & Hand & Foot."""

from __future__ import annotations

import time
from collections import OrderedDict, deque

from .models import Room

MAX_OPEN_GAMES = 20
CREATION_WINDOW_SECONDS = 60
MAX_CREATIONS_PER_WINDOW = 5
MAX_TRACKED_ACTORS = 2048


class LimitExceeded(ValueError):
    def __init__(self, message: str, code: str = "RATE_LIMITED", status: int = 429):
        super().__init__(message)
        self.code = code
        self.status = status


class CreationLimiter:
    def __init__(self, max_actors: int = MAX_TRACKED_ACTORS):
        self._events: OrderedDict[str, deque[float]] = OrderedDict()
        self._max_actors = max(1, int(max_actors))

    def _prune_expired(self, cutoff: float) -> None:
        for key in list(self._events):
            bucket = self._events[key]
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if not bucket:
                del self._events[key]

    def check_rate(self, actor_key: str, now: float | None = None) -> None:
        current = time.monotonic() if now is None else now
        cutoff = current - CREATION_WINDOW_SECONDS
        bucket = self._events.get(actor_key)
        if bucket is None:
            return
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if not bucket:
            self._events.pop(actor_key, None)
            return
        if len(bucket) >= MAX_CREATIONS_PER_WINDOW:
            raise LimitExceeded(
                "You are creating tables too quickly. Please wait a moment.",
                code="RATE_LIMITED",
                status=429,
            )

    def record(self, actor_key: str, now: float | None = None) -> None:
        current = time.monotonic() if now is None else now
        cutoff = current - CREATION_WINDOW_SECONDS
        if len(self._events) >= self._max_actors and actor_key not in self._events:
            self._prune_expired(cutoff)
            while len(self._events) >= self._max_actors:
                self._events.popitem(last=False)
        bucket = self._events.get(actor_key)
        if bucket is None:
            bucket = deque()
            self._events[actor_key] = bucket
        else:
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            self._events.move_to_end(actor_key)
        bucket.append(current)


def count_open_games(actor_key: str) -> int:
    rows = Room.query.filter(Room.status != "closed").all()
    total = 0
    for row in rows:
        data = row.payload or {}
        if data.get("closed") or data.get("_storage_pruned"):
            continue
        for seat in data.get("seats", []):
            if seat.get("actorKey") == actor_key and not seat.get("left") and not seat.get("isBot"):
                total += 1
                break
    return total


def ensure_capacity(actor_key: str, max_open: int = MAX_OPEN_GAMES) -> None:
    if count_open_games(actor_key) >= max_open:
        raise LimitExceeded(
            f"You already have {max_open} open tables. Leave or finish one first.",
            code="GAME_LIMIT_REACHED",
            status=409,
        )
