"""Database models for the independent Blackjack game service.

Follows the modern Golf + Hand & Foot architecture:
- No `users` table or cross-service foreign keys; Cards owns shared identity.
- Unified server-authoritative `blackjack_rooms` for both solo and multiplayer.
- Normalized idempotent `blackjack_receipts` (Hand & Foot pattern).
- Normalized per-(room, round, user) `blackjack_hand_results` (Golf/Euchre pattern)
  so leaderboards, monthly windows, profile stats, and account deletion are indexed and atomic.
- Dedicated `blackjack_practice_stats` for Strategy Practice drills & streaks.
- Normalized `blackjack_achievement_unlocks` and `blackjack_deleted_accounts` tombstone.
"""

from flask_sqlalchemy import SQLAlchemy

from .time_utils import utcnow

db = SQLAlchemy()


class Room(db.Model):
    __tablename__ = "blackjack_rooms"

    code = db.Column(db.String(8), primary_key=True)
    mode = db.Column(db.String(16), nullable=False, index=True)  # "solo" | "online"
    status = db.Column(db.String(16), nullable=False, index=True)  # "lobby" | "playing" | "closed"
    payload = db.Column(db.JSON, nullable=False)
    updated_at = db.Column(db.DateTime, nullable=False, default=utcnow, index=True)


class Receipt(db.Model):
    __tablename__ = "blackjack_receipts"

    code = db.Column(db.String(8), primary_key=True)
    action_id = db.Column(db.String(64), primary_key=True)
    principal = db.Column(db.String(64), nullable=False)
    fingerprint = db.Column(db.String(64), nullable=False)
    revision = db.Column(db.Integer, nullable=False)


class HandResult(db.Model):
    """One authoritative settled-round record per signed-in user per round."""

    __tablename__ = "blackjack_hand_results"
    __table_args__ = (
        db.UniqueConstraint(
            "room_code",
            "round_number",
            "user_id",
            name="uq_blackjack_hand_result_round_user",
        ),
        db.Index("ix_blackjack_hand_results_mode_completed", "mode", "completed_at"),
        db.Index(
            "ix_blackjack_hand_results_user_mode_completed",
            "user_id",
            "mode",
            "completed_at",
        ),
        db.Index("ix_blackjack_hand_results_user_shoe", "user_id", "shoe_id"),
    )

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    room_code = db.Column(db.String(8), nullable=False)
    round_number = db.Column(db.Integer, nullable=False)
    shoe_id = db.Column(db.String(40), nullable=False, index=True)
    user_id = db.Column(db.BigInteger, nullable=False, index=True)
    mode = db.Column(db.String(16), nullable=False, index=True)  # "solo" | "online"
    completed_at = db.Column(db.DateTime, nullable=False, default=utcnow, index=True)

    hands_played = db.Column(db.Integer, nullable=False, default=1)
    hands_won = db.Column(db.Integer, nullable=False, default=0)
    hands_lost = db.Column(db.Integer, nullable=False, default=0)
    hands_pushed = db.Column(db.Integer, nullable=False, default=0)
    round_won = db.Column(db.Boolean, nullable=False, default=False)
    natural_blackjacks = db.Column(db.Integer, nullable=False, default=0)
    doubles_played = db.Column(db.Integer, nullable=False, default=0)
    doubles_won = db.Column(db.Integer, nullable=False, default=0)
    splits_played = db.Column(db.Integer, nullable=False, default=0)
    splits_won = db.Column(db.Integer, nullable=False, default=0)

    # Monetary fields stored in integer cents to preserve exact 3:2 ($0.50) payouts
    total_wagered_cents = db.Column(db.BigInteger, nullable=False, default=0)
    net_profit_cents = db.Column(db.BigInteger, nullable=False, default=0)
    bankroll_after_cents = db.Column(db.BigInteger, nullable=False, default=0)
    insurance_wagered_cents = db.Column(db.BigInteger, nullable=False, default=0)
    insurance_net_cents = db.Column(db.BigInteger, nullable=False, default=0)

    # Basic strategy evaluation for this round
    strategy_decisions = db.Column(db.Integer, nullable=False, default=0)
    strategy_optimal = db.Column(db.Integer, nullable=False, default=0)
    best_strategy_streak = db.Column(db.Integer, nullable=False, default=0)

    human_count = db.Column(db.Integer, nullable=False, default=1)
    table_capacity = db.Column(db.Integer, nullable=False, default=1)
    utc_offset_minutes = db.Column(db.Integer, nullable=False, default=0)
    detail = db.Column(db.JSON, nullable=False, default=dict)


class PracticeStats(db.Model):
    """Persisted Strategy Practice drill statistics per signed-in user."""

    __tablename__ = "blackjack_practice_stats"

    user_id = db.Column(db.BigInteger, primary_key=True, autoincrement=False)
    total_answered = db.Column(db.Integer, nullable=False, default=0)
    total_correct = db.Column(db.Integer, nullable=False, default=0)
    current_streak = db.Column(db.Integer, nullable=False, default=0)
    best_streak = db.Column(db.Integer, nullable=False, default=0)
    best_streak_month = db.Column(db.String(7), nullable=True)  # UTC "YYYY-MM"
    monthly_best_streak = db.Column(db.Integer, nullable=False, default=0)
    hard_answered = db.Column(db.Integer, nullable=False, default=0)
    hard_correct = db.Column(db.Integer, nullable=False, default=0)
    soft_answered = db.Column(db.Integer, nullable=False, default=0)
    soft_correct = db.Column(db.Integer, nullable=False, default=0)
    pairs_answered = db.Column(db.Integer, nullable=False, default=0)
    pairs_correct = db.Column(db.Integer, nullable=False, default=0)
    updated_at = db.Column(db.DateTime, nullable=False, default=utcnow)


class AchievementUnlock(db.Model):
    """Persistent achievement unlocks (UI-triggered like geezer + earned gameplay badges)."""

    __tablename__ = "blackjack_achievement_unlocks"

    user_id = db.Column(db.BigInteger, primary_key=True, autoincrement=False)
    achievement_id = db.Column(db.String(64), primary_key=True)
    earned_at = db.Column(db.DateTime, nullable=False, default=utcnow)


class Wallet(db.Model):
    """Persistent permanent bankroll for signed-in users and cookie-scoped guest stacks."""

    __tablename__ = "blackjack_wallets"

    actor_key = db.Column(db.String(64), primary_key=True)
    user_id = db.Column(db.BigInteger, nullable=True, index=True)
    balance_cents = db.Column(db.BigInteger, nullable=False, default=500000)
    last_daily_claim_date = db.Column(db.String(10), nullable=True)  # Local "YYYY-MM-DD"
    last_daily_claim_at = db.Column(db.DateTime, nullable=True)  # UTC timestamp
    last_daily_claim_offset = db.Column(db.Integer, nullable=True)  # JS UTC offset minutes at claim
    rebought_from_broke = db.Column(db.Boolean, nullable=False, default=False)
    updated_at = db.Column(db.DateTime, nullable=False, default=utcnow, index=True)


class DeletedAccount(db.Model):
    """Idempotent account deletion tombstone matching Cards Private v1 contract."""

    __tablename__ = "blackjack_deleted_accounts"

    user_id = db.Column(db.BigInteger, primary_key=True, autoincrement=False)
    request_id = db.Column(db.String(64), nullable=False)
    deleted_at = db.Column(db.DateTime, nullable=False, default=utcnow)
