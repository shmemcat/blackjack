"""Persistent server-authoritative bankroll wallets and local-midnight Daily $1,000 claims.

- Signed-in users (`actor_key = "account:<id>"`) start with a permanent $5,000 bankroll.
- Guests (`actor_key = "guest:<token>"`, bound to the signed HttpOnly session cookie)
  start with a temporary $1,000 bankroll that persists with their browser cookie.
- Daily $1,000 resets at midnight in the user's local timezone while guarding against
  timezone-offset jumping (checking the prior claim timestamp in both the stored local
  date and the current requested offset).
"""

from __future__ import annotations

from datetime import datetime

from .achievements import local_time_from_utc
from .engine import MIN_BET, from_cents, to_cents
from .models import Wallet, db
from .time_utils import utcnow

SIGNED_IN_STARTING_BANKROLL_CENTS = 500_000  # $5,000.00
GUEST_STARTING_BANKROLL_CENTS = 100_000  # $1,000.00
DAILY_BONUS_CENTS = 100_000  # $1,000.00
DAILY_BONUS_DOLLARS = 1000.0
MIN_BET_CENTS = to_cents(MIN_BET)  # $5.00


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
    now: datetime | None = None,
) -> bool:
    if wallet.user_id is None:
        return False
    ts = now or utcnow()
    today_local = local_time_from_utc(ts, utc_offset).date().isoformat()
    if wallet.last_daily_claim_date and today_local <= wallet.last_daily_claim_date:
        return False
    if wallet.last_daily_claim_at is not None:
        prior_in_current_tz = local_time_from_utc(
            wallet.last_daily_claim_at, utc_offset
        ).date().isoformat()
        if today_local <= prior_in_current_tz:
            return False
    return True


def serialize_wallet(
    wallet: Wallet,
    *,
    utc_offset: int = 0,
    now: datetime | None = None,
) -> dict:
    return {
        "balance": from_cents(int(wallet.balance_cents)),
        "balanceCents": int(wallet.balance_cents),
        "isGuest": wallet.user_id is None,
        "dailyAvailable": can_claim_daily(wallet, utc_offset=utc_offset, now=now),
        "dailyAmount": int(DAILY_BONUS_DOLLARS),
        "lastDailyClaimDate": wallet.last_daily_claim_date,
    }


def apply_daily_claim(
    wallet: Wallet,
    *,
    utc_offset: int = 0,
    now: datetime | None = None,
) -> bool:
    """Credit Daily $1,000 to `wallet`. Returns `was_broke` (True if balance was < MIN_BET)."""
    ts = now or utcnow()
    if wallet.user_id is None:
        raise PermissionError("Sign in to claim your Daily $1,000.")
    if not can_claim_daily(wallet, utc_offset=utc_offset, now=ts):
        raise ValueError("You have already claimed today's Daily $1,000.")

    was_broke = int(wallet.balance_cents) < MIN_BET_CENTS
    wallet.balance_cents = int(wallet.balance_cents) + DAILY_BONUS_CENTS
    wallet.last_daily_claim_date = local_time_from_utc(ts, utc_offset).date().isoformat()
    wallet.last_daily_claim_at = ts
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
