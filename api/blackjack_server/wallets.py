"""Persistent server-authoritative bankroll wallets and local-midnight Daily $1,000 claims.

- Signed-in users (`actor_key = "account:<id>"`) start with a permanent $5,000 bankroll.
- Guests (`actor_key = "guest:<token>"`, bound to the signed HttpOnly session cookie)
  start with a temporary $1,000 bankroll that persists with their browser cookie.
- Daily $1,000 resets at midnight in the user's local timezone while guarding against
  timezone-offset jumping (persisting `last_daily_claim_offset`, verifying midnight passed
  in both the current and prior offsets, allowing DST ±60m transitions seamlessly, and
  gating larger offset shifts behind a 20-hour cooldown).
"""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .achievements import local_time_from_utc
from .engine import MIN_BET, from_cents, to_cents
from .models import Wallet, db
from .time_utils import utcnow

SIGNED_IN_STARTING_BANKROLL_CENTS = 500_000  # $5,000.00
GUEST_STARTING_BANKROLL_CENTS = 100_000  # $1,000.00
DAILY_BONUS_CENTS = 100_000  # $1,000.00
DAILY_BONUS_DOLLARS = 1000.0
MIN_BET_CENTS = to_cents(MIN_BET)  # $5.00
DST_OFFSET_SHIFT_TOLERANCE_MINUTES = 60
TIMEZONE_SHIFT_COOLDOWN_SECONDS = 20 * 3600


def _as_naive_utc(dt: datetime) -> datetime:
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def resolve_utc_offset(
    *,
    utc_offset: int = 0,
    time_zone: str | None = None,
    now: datetime | None = None,
) -> int:
    """Resolve effective JS-style UTC offset minutes (`UTC - local`).

    When an IANA `time_zone` is supplied and available in `zoneinfo`, compute the exact
    offset at `now` (handling DST transitions automatically). Otherwise use `utc_offset`.
    """
    if isinstance(time_zone, str) and time_zone.strip():
        try:
            tz = ZoneInfo(time_zone.strip())
            ts = _as_naive_utc(now or utcnow()).replace(tzinfo=timezone.utc)
            offset_td = ts.astimezone(tz).utcoffset()
            if offset_td is not None:
                return max(-840, min(720, -int(round(offset_td.total_seconds() / 60))))
        except (ZoneInfoNotFoundError, KeyError, ValueError):
            pass
    return max(-840, min(720, int(utc_offset or 0)))


def starting_cents_for_actor(*, is_signed_in: bool) -> int:
    return SIGNED_IN_STARTING_BANKROLL_CENTS if is_signed_in else GUEST_STARTING_BANKROLL_CENTS


def get_or_create_wallet(actor_key: str, *, user_id: int | None = None) -> Wallet:
    wallet = db.session.get(Wallet, actor_key)
    if wallet is None:
        wallet = Wallet(
            actor_key=actor_key,
            user_id=user_id,
            balance_cents=starting_cents_for_actor(is_signed_in=user_id is not None),
            last_daily_claim_date=None,
            last_daily_claim_at=None,
            last_daily_claim_offset=None,
            rebought_from_broke=False,
            updated_at=utcnow(),
        )
        db.session.add(wallet)
        db.session.flush()
    elif user_id is not None and wallet.user_id is None:
        wallet.user_id = user_id
    return wallet


def wallet_balance_dollars(wallet: Wallet) -> float:
    return from_cents(int(wallet.balance_cents))


def can_claim_daily(
    wallet: Wallet,
    *,
    utc_offset: int = 0,
    time_zone: str | None = None,
    now: datetime | None = None,
) -> bool:
    if wallet.user_id is None:
        return False
    ts = _as_naive_utc(now or utcnow())
    effective_offset = resolve_utc_offset(
        utc_offset=utc_offset, time_zone=time_zone, now=ts
    )
    today_local = local_time_from_utc(ts, effective_offset).date().isoformat()
    if wallet.last_daily_claim_date and today_local <= wallet.last_daily_claim_date:
        return False

    if wallet.last_daily_claim_at is not None:
        prior_at = _as_naive_utc(wallet.last_daily_claim_at)
        elapsed = (ts - prior_at).total_seconds()
        if elapsed < 0:
            return False

        prev_offset = wallet.last_daily_claim_offset
        if prev_offset is not None:
            # Verify midnight has also passed in the prior claim's offset.
            # This naturally allows DST Spring Forward / Fall Back (±60m) without lockout,
            # while preventing instant offset jumps from forging a fake midnight.
            now_in_prev_tz = local_time_from_utc(ts, int(prev_offset)).date().isoformat()
            if wallet.last_daily_claim_date and now_in_prev_tz <= wallet.last_daily_claim_date:
                return False

            offset_shift = abs(effective_offset - int(prev_offset))
            if (
                offset_shift > DST_OFFSET_SHIFT_TOLERANCE_MINUTES
                and elapsed < TIMEZONE_SHIFT_COOLDOWN_SECONDS
            ):
                return False
        else:
            # Legacy row without stored offset: allow after 20h cooldown or if prior timestamp
            # is already on an earlier calendar day in the current offset.
            prior_in_current_tz = local_time_from_utc(
                prior_at, effective_offset
            ).date().isoformat()
            if today_local <= prior_in_current_tz and elapsed < TIMEZONE_SHIFT_COOLDOWN_SECONDS:
                return False
    return True


def serialize_wallet(
    wallet: Wallet,
    *,
    utc_offset: int = 0,
    time_zone: str | None = None,
    now: datetime | None = None,
) -> dict:
    return {
        "balance": from_cents(int(wallet.balance_cents)),
        "balanceCents": int(wallet.balance_cents),
        "isGuest": wallet.user_id is None,
        "dailyAvailable": can_claim_daily(
            wallet, utc_offset=utc_offset, time_zone=time_zone, now=now
        ),
        "dailyAmount": int(DAILY_BONUS_DOLLARS),
        "lastDailyClaimDate": wallet.last_daily_claim_date,
    }


def apply_daily_claim(
    wallet: Wallet,
    *,
    utc_offset: int = 0,
    time_zone: str | None = None,
    now: datetime | None = None,
    has_active_hands: bool = False,
) -> bool:
    """Credit Daily $1,000 to `wallet`. Returns `was_broke` (True if balance < MIN_BET and no active hands)."""
    ts = _as_naive_utc(now or utcnow())
    if wallet.user_id is None:
        raise PermissionError("Sign in to claim your Daily $1,000.")
    if not can_claim_daily(
        wallet, utc_offset=utc_offset, time_zone=time_zone, now=ts
    ):
        raise ValueError("You have already claimed today's Daily $1,000.")

    effective_offset = resolve_utc_offset(
        utc_offset=utc_offset, time_zone=time_zone, now=ts
    )
    was_broke = (not has_active_hands) and int(wallet.balance_cents) < MIN_BET_CENTS
    wallet.balance_cents = int(wallet.balance_cents) + DAILY_BONUS_CENTS
    wallet.last_daily_claim_date = local_time_from_utc(ts, effective_offset).date().isoformat()
    wallet.last_daily_claim_at = ts
    wallet.last_daily_claim_offset = effective_offset
    if was_broke:
        wallet.rebought_from_broke = True
    wallet.updated_at = ts
    return was_broke


def debit_wallet(
    actor_key: str,
    amount_dollars: float,
    *,
    user_id: int | None = None,
) -> Wallet:
    wallet = get_or_create_wallet(actor_key, user_id=user_id)
    delta = to_cents(amount_dollars)
    if delta > 0:
        wallet.balance_cents = max(0, int(wallet.balance_cents) - delta)
        wallet.updated_at = utcnow()
    return wallet


def credit_wallet(
    actor_key: str,
    amount_dollars: float,
    *,
    user_id: int | None = None,
) -> Wallet:
    wallet = get_or_create_wallet(actor_key, user_id=user_id)
    delta = to_cents(amount_dollars)
    if delta > 0:
        wallet.balance_cents = int(wallet.balance_cents) + delta
        wallet.updated_at = utcnow()
    return wallet


def is_wallet_actor(seat: dict) -> bool:
    """Return True if a seat belongs to a real human (even if departed mid-hand)."""
    actor_key = seat.get("actorKey") or ""
    if seat.get("isBot"):
        return False
    return actor_key.startswith("account:") or actor_key.startswith("guest:")
