"""Server-authoritative statistics, Strategy Practice, achievements, and leaderboards.

Combines the best of the sibling card games:
- Normalized per-(room, round, user) `blackjack_hand_results` (Golf / Euchre pattern)
  so monthly/all-time SQL leaderboards, profile breakdowns, and account deletions are fast & atomic.
- Automatic server-side recording on every settled round (no client-submitted game scores).
- Live Cards `public_profiles` batch lookup outside the room lock, omitting guests & deleted users.
- Deterministic tie-breaking `(-score, username.lower(), user_id)` and Top 10 cap across all tabs.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime
import threading

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError

from .achievements import (
    CLIENT_UNLOCKABLE_ACHIEVEMENTS,
    HOLIDAY_IDS,
    MAX_ACHIEVEMENT_SCORE,
    TOTAL_ACHIEVEMENT_COUNT,
    compute_achievement_score,
    evaluate_achievements,
    holidays_for_local_date,
    local_time_from_utc,
)
from .engine import (
    evaluate_hand,
    format_currency,
    format_signed_currency,
    from_cents,
    summarize_seat_settlement,
    to_cents,
)
from .models import (
    AchievementUnlock,
    DeletedAccount,
    HandResult,
    PracticeStats,
    db,
)
from .time_utils import iso_utc, utc_month_key, utc_month_start, utcfromtimestamp, utcnow

LEADERBOARD_CATEGORIES = (
    "solo_classic",
    "high_roller",
    "strategy_streak",
    "multiplayer",
    "achievements",
)

LEADERBOARD_LIMIT = 10
_stats_write_lock = threading.RLock()


class AccountDeletedError(ValueError):
    """Raised when a stats/practice/achievement mutation targets a deleted account."""


def _deleted_user_ids() -> set[int]:
    return {uid for (uid,) in db.session.query(DeletedAccount.user_id).all()}


def _compute_round_flags(room_data: dict, seat: dict, summary: dict, completed_at: datetime) -> dict:
    dealer_cards = room_data["dealer"]["cards"]
    dealer_eval = evaluate_hand(dealer_cards, False)
    hands = seat["hands"]
    round_flags = seat.get("roundFlags") or {}
    streaks = seat.get("streaks") or {}

    winning_hands = [h for h in hands if h.get("outcome") in ("win", "blackjack")]
    double_10_11_win = any(
        h.get("isDoubled") and h.get("doubledOn10Or11") and h.get("outcome") == "win"
        for h in hands
    )
    clean_split_win = (
        len(hands) >= 2
        and all(h.get("isSplit") for h in hands)
        and all(h.get("outcome") in ("win", "blackjack") for h in hands)
    )
    triple_split_2wins = (
        len(hands) >= 3
        and len(winning_hands) >= 2
    )
    split_aces_21 = (
        len(hands) >= 2
        and all(h.get("splitAces") for h in hands)
        and all(evaluate_hand(h["cards"], True)["total"] == 21 for h in hands)
    )
    five_card_charlie = any(
        len(h["cards"]) >= 5
        and not evaluate_hand(h["cards"], h["isSplit"])["isBust"]
        and h.get("outcome") in ("win", "blackjack")
        for h in hands
    )
    double_after_split_win = any(
        h.get("isSplit") and h.get("isDoubled") and h.get("outcome") == "win"
        for h in hands
    )
    soft_double_win = any(
        h.get("isDoubled") and h.get("doubledSoft") and h.get("outcome") == "win"
        for h in hands
    )
    stand_pat_bust = bool(round_flags.get("stoodOn12To16")) and dealer_eval["isBust"] and len(winning_hands) > 0
    close_call_12 = bool(round_flags.get("stoodOn12")) and dealer_eval["isBust"] and len(winning_hands) > 0
    tragic_twenty = any(
        evaluate_hand(h["cards"], h["isSplit"])["total"] == 20
        and h.get("outcome") == "loss"
        and dealer_eval["total"] == 21
        for h in hands
    )
    photo_finish = (
        not dealer_eval["isBust"]
        and any(
            h.get("outcome") in ("win", "blackjack")
            and evaluate_hand(h["cards"], h["isSplit"])["total"] - dealer_eval["total"] == 1
            for h in hands
        )
    )
    high_roller_win = any(
        h.get("wager", 0) >= 500 and h.get("outcome") in ("win", "blackjack")
        for h in hands
    )
    comeback_rebuy = bool(seat.get("reboughtThisRound")) and summary["totalNet"] > 0

    started_ts = room_data.get("roundStartedAt")
    started_dt = utcfromtimestamp(started_ts) if started_ts else completed_at
    utc_offset = int(seat.get("utcOffsetMinutes", 0))
    local_start = local_time_from_utc(started_dt, utc_offset)
    local_end = local_time_from_utc(completed_at, utc_offset)

    early_bird = 5 <= local_start.hour < 8
    night_owl = 0 <= local_start.hour < 5
    holidays = sorted(holidays_for_local_date(local_end))

    human_count = sum(
        1 for s in room_data["seats"] if not s["isBot"] and s["hands"]
    )
    is_online = room_data["mode"] == "online"
    better_with_friends = is_online and human_count >= 2
    full_house = is_online and human_count >= room_data.get("capacity", 2) and human_count >= 2

    last_summary = seat.get("lastSummary") or {}

    return {
        "started_at": iso_utc(started_dt),
        "double_10_11_win": double_10_11_win,
        "clean_split_win": clean_split_win,
        "triple_split_2wins": triple_split_2wins,
        "split_aces_21": split_aces_21,
        "five_card_charlie": five_card_charlie,
        "double_after_split_win": double_after_split_win,
        "soft_double_win": soft_double_win,
        "stand_pat_bust": stand_pat_bust,
        "close_call_12": close_call_12,
        "tragic_twenty": tragic_twenty,
        "photo_finish": photo_finish,
        "high_roller_win": high_roller_win,
        "insurance_saved": bool(summary.get("insuranceSaved")),
        "even_money": bool(summary.get("isEvenMoney")),
        "comeback_rebuy": comeback_rebuy,
        "fresh_shoe": bool(round_flags.get("freshShuffle")),
        "back_to_back_bj": streaks.get("blackjacks", 0) >= 2,
        "push_streak": streaks.get("pushes", 0) >= 3,
        "hot_streak": streaks.get("wins", 0) >= 5,
        "early_bird": early_bird,
        "night_owl": night_owl,
        "holidays": holidays,
        "better_with_friends": better_with_friends,
        "full_house": full_house,
        "your_cards": last_summary.get("yourCards"),
        "dealer_cards": last_summary.get("dealerCards"),
        "outcome_label": summary["outcomeLabel"],
        "bet_note": last_summary.get("betNote"),
    }


def _flags_from_detail(detail: dict) -> set[str]:
    flags: set[str] = set()
    mapping = {
        "double_10_11_win": "double-down-darling",
        "clean_split_win": "clean-split",
        "triple_split_2wins": "triple_split",
        "split_aces_21": "royal-pair",
        "five_card_charlie": "five-card-charlie",
        "double_after_split_win": "double_after_split",
        "soft_double_win": "soft_double",
        "stand_pat_bust": "stand-pat",
        "close_call_12": "close_call",
        "tragic_twenty": "tragic_twenty",
        "photo_finish": "photo_finish",
        "high_roller_win": "high_roller_bet",
        "insurance_saved": "insurance_payoff",
        "even_money": "even_money",
        "comeback_rebuy": "comeback_rebuy",
        "fresh_shoe": "fresh_shoe",
        "back_to_back_bj": "back-to-back-bj",
        "push_streak": "push_streak",
        "hot_streak": "hot_streak",
        "early_bird": "early_bird",
        "night_owl": "night_owl",
        "better_with_friends": "better_with_friends",
        "full_house": "full_house",
    }
    for detail_key, ach_id in mapping.items():
        if detail.get(detail_key):
            flags.add(ach_id)
    for holiday in detail.get("holidays") or []:
        if holiday in HOLIDAY_IDS:
            flags.add(holiday)
    return flags


def record_settled_round(room_data: dict) -> dict[int, list[dict]]:
    """Persist settled-round `HandResult` rows for all signed-in human seats.

    Idempotent on `(room_code, round_number, user_id)`.
    Returns `{user_id: [newly_unlocked_achievement_dicts]}` for live toast notifications.
    """
    if room_data.get("phase") != "settled":
        return {}

    round_number = int(room_data.get("roundNumber") or 0)
    if round_number <= 0:
        return {}

    room_code = room_data["code"]
    shoe_id = room_data.get("shoeId") or f"{room_code}-s{room_data.get('shoeNumber', 1)}"
    mode = "online" if room_data.get("mode") == "online" else "solo"
    dealer_cards = room_data["dealer"]["cards"]
    now = utcnow()
    human_count = sum(
        1 for s in room_data["seats"] if not s["isBot"] and s["hands"]
    )
    capacity = int(room_data.get("capacity") or len(room_data["seats"]) or 1)

    newly_unlocked_by_user: dict[int, list[dict]] = {}

    with _stats_write_lock:
        deleted_ids = _deleted_user_ids()
        for seat in room_data["seats"]:
            user_id = seat.get("userId")
            if seat["isBot"] or not user_id or not seat["hands"]:
                continue
            if user_id in deleted_ids:
                continue

            existing = HandResult.query.filter_by(
                room_code=room_code, round_number=round_number, user_id=user_id
            ).first()
            if existing:
                continue

            summary = summarize_seat_settlement(seat, dealer_cards)
            if not summary:
                continue

            hands = seat["hands"]
            hands_played = len(hands)
            hands_won = sum(1 for h in hands if h.get("outcome") in ("win", "blackjack"))
            hands_lost = sum(1 for h in hands if h.get("outcome") in ("loss", "bust"))
            hands_pushed = sum(1 for h in hands if h.get("outcome") == "push")
            natural_bjs = sum(1 for h in hands if h.get("outcome") == "blackjack")
            doubles_played = sum(1 for h in hands if h.get("isDoubled"))
            doubles_won = sum(
                1 for h in hands if h.get("isDoubled") and h.get("outcome") == "win"
            )
            splits_played = 1 if len(hands) > 1 else 0
            splits_won = (
                1
                if len(hands) > 1
                and all(h.get("outcome") in ("win", "blackjack") for h in hands)
                else 0
            )

            strat = seat.get("strategyStats") or {}
            detail = _compute_round_flags(room_data, seat, summary, now)

            # Snapshot prior unlocked IDs so we can detect newly earned achievements
            prior_unlocks = {
                row.achievement_id
                for row in AchievementUnlock.query.filter_by(user_id=user_id).all()
            }

            row = HandResult(
                room_code=room_code,
                round_number=round_number,
                shoe_id=shoe_id,
                user_id=user_id,
                mode=mode,
                completed_at=now,
                hands_played=hands_played,
                hands_won=hands_won,
                hands_lost=hands_lost,
                hands_pushed=hands_pushed,
                round_won=summary["totalNet"] > 0,
                natural_blackjacks=natural_bjs,
                doubles_played=doubles_played,
                doubles_won=doubles_won,
                splits_played=splits_played,
                splits_won=splits_won,
                total_wagered_cents=to_cents(summary["totalBet"]),
                net_profit_cents=to_cents(summary["totalNet"]),
                bankroll_after_cents=to_cents(seat["bankroll"]),
                insurance_wagered_cents=to_cents(seat.get("insuranceBet", 0)),
                insurance_net_cents=to_cents(summary["insuranceNet"]),
                strategy_decisions=int(strat.get("roundDecisions", 0)),
                strategy_optimal=int(strat.get("roundOptimal", 0)),
                best_strategy_streak=int(strat.get("roundBestStreak", 0)),
                human_count=human_count,
                table_capacity=capacity,
                utc_offset_minutes=int(seat.get("utcOffsetMinutes", 0)),
                detail=detail,
            )
            db.session.add(row)
            db.session.flush()

            # Re-evaluate achievements & persist any newly earned unlocks
            _, achievements_list, _ = _compute_user_profile_bundle(user_id)
            earned_now: list[dict] = []
            for ach in achievements_list:
                if ach["unlocked"] and ach["id"] not in prior_unlocks:
                    if db.session.get(AchievementUnlock, (user_id, ach["id"])) is not None:
                        prior_unlocks.add(ach["id"])
                        continue
                    try:
                        with db.session.begin_nested():
                            db.session.add(
                                AchievementUnlock(
                                    user_id=user_id,
                                    achievement_id=ach["id"],
                                    earned_at=now,
                                )
                            )
                            db.session.flush()
                    except IntegrityError:
                        prior_unlocks.add(ach["id"])
                        continue
                    prior_unlocks.add(ach["id"])
                    earned_now.append(
                        {
                            "id": ach["id"],
                            "name": ach["name"],
                            "description": ach["description"],
                            "icon": ach["icon"],
                            **({"tier": ach["tier"]} if ach.get("tier") else {}),
                        }
                    )
            if earned_now:
                newly_unlocked_by_user[user_id] = earned_now

    return newly_unlocked_by_user


def record_practice_answer(
    user_id: int, category: str, correct: bool
) -> tuple[dict, list[dict]]:
    """Record a Strategy Practice drill answer for a signed-in user."""
    if category not in ("hard", "soft", "pairs"):
        raise ValueError("Invalid practice category")

    with _stats_write_lock:
        for attempt in range(3):
            if user_id in _deleted_user_ids():
                raise AccountDeletedError("Account deleted")

            now = utcnow()
            month_key = utc_month_key(now)
            row = db.session.get(PracticeStats, user_id)
            if row is None:
                row = PracticeStats(user_id=user_id, updated_at=now)
                db.session.add(row)

            prior_unlocks = {
                u.achievement_id
                for u in AchievementUnlock.query.filter_by(user_id=user_id).all()
            }

            row.total_answered = (row.total_answered or 0) + 1
            if correct:
                row.total_correct = (row.total_correct or 0) + 1
                row.current_streak = (row.current_streak or 0) + 1
            else:
                row.current_streak = 0

            row.best_streak = max(row.best_streak or 0, row.current_streak)
            if row.best_streak_month != month_key:
                row.best_streak_month = month_key
                row.monthly_best_streak = row.current_streak
            else:
                row.monthly_best_streak = max(row.monthly_best_streak or 0, row.current_streak)

            if category == "hard":
                row.hard_answered = (row.hard_answered or 0) + 1
                if correct:
                    row.hard_correct = (row.hard_correct or 0) + 1
            elif category == "soft":
                row.soft_answered = (row.soft_answered or 0) + 1
                if correct:
                    row.soft_correct = (row.soft_correct or 0) + 1
            else:
                row.pairs_answered = (row.pairs_answered or 0) + 1
                if correct:
                    row.pairs_correct = (row.pairs_correct or 0) + 1

            row.updated_at = now
            newly_unlocked: list[dict] = []
            try:
                db.session.flush()
                if (
                    row.best_streak >= 10
                    and "practice_streak" not in prior_unlocks
                    and db.session.get(AchievementUnlock, (user_id, "practice_streak")) is None
                ):
                    db.session.add(
                        AchievementUnlock(
                            user_id=user_id,
                            achievement_id="practice_streak",
                            earned_at=now,
                        )
                    )
                    newly_unlocked.append(
                        {
                            "id": "practice_streak",
                            "name": "Sharp Study",
                            "description": "Reach a Strategy Practice streak of 10 in a row.",
                            "icon": "graduation-cap",
                            "tier": "bronze",
                        }
                    )
                db.session.commit()
                return serialize_practice_stats(row), newly_unlocked
            except IntegrityError:
                db.session.rollback()
                if attempt == 2:
                    raise
    raise RuntimeError("Failed to record practice answer")


def unlock_client_achievement(user_id: int, achievement_id: str) -> list[str]:
    if achievement_id not in CLIENT_UNLOCKABLE_ACHIEVEMENTS:
        raise ValueError("Achievement cannot be unlocked directly")

    with _stats_write_lock:
        if user_id in _deleted_user_ids():
            raise AccountDeletedError("Account deleted")
        existing = db.session.get(AchievementUnlock, (user_id, achievement_id))
        if existing is None:
            try:
                db.session.add(
                    AchievementUnlock(
                        user_id=user_id,
                        achievement_id=achievement_id,
                        earned_at=utcnow(),
                    )
                )
                db.session.commit()
            except IntegrityError:
                db.session.rollback()

        return sorted(
            u.achievement_id
            for u in AchievementUnlock.query.filter_by(user_id=user_id).all()
        )


def serialize_practice_stats(row: PracticeStats | None) -> dict:
    if row is None:
        return {
            "totalAnswered": 0,
            "totalCorrect": 0,
            "currentStreak": 0,
            "bestStreak": 0,
            "byCategory": {
                "hard": {"answered": 0, "correct": 0},
                "soft": {"answered": 0, "correct": 0},
                "pairs": {"answered": 0, "correct": 0},
            },
        }
    return {
        "totalAnswered": row.total_answered,
        "totalCorrect": row.total_correct,
        "currentStreak": row.current_streak,
        "bestStreak": row.best_streak,
        "byCategory": {
            "hard": {"answered": row.hard_answered, "correct": row.hard_correct},
            "soft": {"answered": row.soft_answered, "correct": row.soft_correct},
            "pairs": {"answered": row.pairs_answered, "correct": row.pairs_correct},
        },
    }


def _aggregate_hand_rows(rows: list[HandResult]) -> dict:
    hands_played = 0
    hands_won = 0
    hands_lost = 0
    hands_pushed = 0
    rounds_played = 0
    rounds_won = 0
    blackjacks = 0
    doubles_won = 0
    splits_won = 0
    net_cents = 0
    peak_bankroll_cents = 0
    strat_decisions = 0
    strat_optimal = 0
    best_strat_streak = 0
    current_win_streak = 0
    best_win_streak = 0
    shoe_nets: dict[str, int] = defaultdict(int)

    for row in rows:
        rounds_played += 1
        if row.round_won:
            rounds_won += 1
            current_win_streak += 1
            if current_win_streak > best_win_streak:
                best_win_streak = current_win_streak
        else:
            current_win_streak = 0

        hands_played += row.hands_played
        hands_won += row.hands_won
        hands_lost += row.hands_lost
        hands_pushed += row.hands_pushed
        blackjacks += row.natural_blackjacks
        doubles_won += row.doubles_won
        splits_won += row.splits_won
        net_cents += row.net_profit_cents
        if row.bankroll_after_cents > peak_bankroll_cents:
            peak_bankroll_cents = row.bankroll_after_cents
        strat_decisions += row.strategy_decisions
        strat_optimal += row.strategy_optimal
        if row.best_strategy_streak > best_strat_streak:
            best_strat_streak = row.best_strategy_streak
        shoe_nets[row.shoe_id] += row.net_profit_cents

    win_rate = f"{(hands_won / hands_played) * 100:.1f}%" if hands_played > 0 else "—"
    strategy_acc = (
        f"{(strat_optimal / strat_decisions) * 100:.1f}%"
        if strat_decisions > 0
        else "—"
    )
    best_shoe_net_cents = max(shoe_nets.values(), default=0)

    return {
        "roundsPlayed": rounds_played,
        "roundsWon": rounds_won,
        "handsPlayed": hands_played,
        "handsWon": hands_won,
        "handsLost": hands_lost,
        "handsPushed": hands_pushed,
        "winRate": win_rate,
        "blackjacks": blackjacks,
        "doublesWon": doubles_won,
        "splitsWon": splits_won,
        "currentStreak": current_win_streak,
        "bestStreak": best_win_streak,
        "bestStrategyStreak": best_strat_streak,
        "peakBankrollCents": peak_bankroll_cents,
        "peakBankroll": format_currency(from_cents(peak_bankroll_cents))
        if peak_bankroll_cents > 0
        else "$0",
        "bestShoeNetCents": best_shoe_net_cents,
        "bestShoeNet": format_signed_currency(from_cents(best_shoe_net_cents)),
        "strategyAccuracy": strategy_acc,
        "netProfitCents": net_cents,
        "netProfit": format_signed_currency(from_cents(net_cents)),
    }


def _compute_user_profile_bundle(user_id: int) -> tuple[dict, list[dict], int]:
    rows = (
        HandResult.query.filter_by(user_id=user_id)
        .order_by(HandResult.completed_at.asc(), HandResult.id.asc())
        .all()
    )
    practice_row = db.session.get(PracticeStats, user_id)
    practice_data = serialize_practice_stats(practice_row)

    unlock_rows = AchievementUnlock.query.filter_by(user_id=user_id).all()
    persistent_unlocks = {u.achievement_id: u.earned_at for u in unlock_rows}

    solo_rows = [r for r in rows if r.mode == "solo"]
    online_rows = [r for r in rows if r.mode == "online"]

    all_agg = _aggregate_hand_rows(rows)
    solo_agg = _aggregate_hand_rows(solo_rows)
    online_agg = _aggregate_hand_rows(online_rows)

    flags: set[str] = set()
    for r in rows:
        flags.update(_flags_from_detail(r.detail or {}))

    best_combined_strategy = max(
        all_agg["bestStrategyStreak"], practice_data["bestStreak"]
    )
    achievements_list, unlocked_count = evaluate_achievements(
        rounds_played=all_agg["roundsPlayed"],
        rounds_won=all_agg["roundsWon"],
        hands_played=all_agg["handsPlayed"],
        natural_blackjacks=all_agg["blackjacks"],
        peak_bankroll=from_cents(all_agg["peakBankrollCents"]),
        best_win_streak=all_agg["bestStreak"],
        best_strategy_streak=best_combined_strategy,
        best_practice_streak=practice_data["bestStreak"],
        flags=flags,
        persistent_unlocks=persistent_unlocks,
    )

    ach_score = compute_achievement_score(achievements_list)

    bundle = {
        "allTime": all_agg,
        "byPreset": {
            "Solo": solo_agg,
            "Online": online_agg,
        },
        "practice": practice_data,
        "achievements": achievements_list,
        "unlockedCount": unlocked_count,
        "totalAchievements": TOTAL_ACHIEVEMENT_COUNT,
        "achievementScore": ach_score,
        "maxAchievementScore": MAX_ACHIEVEMENT_SCORE,
    }
    return bundle, achievements_list, ach_score


def user_profile_stats(user_id: int) -> dict:
    bundle, _, _ = _compute_user_profile_bundle(user_id)
    return bundle


def recent_results(user_id: int, offset: int = 0, limit: int = 25) -> dict:
    rows = (
        HandResult.query.filter_by(user_id=user_id)
        .order_by(HandResult.completed_at.desc(), HandResult.id.desc())
        .offset(offset)
        .limit(limit + 1)
        .all()
    )
    has_more = len(rows) > limit
    page = rows[:limit]
    results = []
    for r in page:
        detail = r.detail or {}
        results.append(
            {
                "id": f"{r.room_code}-{r.round_number}",
                "roomCode": r.room_code,
                "roundNumber": r.round_number,
                "mode": r.mode,
                "completedAt": iso_utc(r.completed_at),
                "handsPlayed": r.hands_played,
                "handsWon": r.hands_won,
                "roundWon": r.round_won,
                "naturalBlackjacks": r.natural_blackjacks,
                "wager": from_cents(r.total_wagered_cents),
                "netProfit": from_cents(r.net_profit_cents),
                "bankrollAfter": from_cents(r.bankroll_after_cents),
                "yourCards": detail.get("your_cards"),
                "dealerCards": detail.get("dealer_cards"),
                "outcomeLabel": detail.get("outcome_label"),
                "betNote": detail.get("bet_note"),
            }
        )
    return {
        "results": results,
        "next_offset": offset + limit if has_more else None,
    }


def _collect_leaderboard_scores(category: str, month_start: datetime, month_key: str) -> tuple[dict[int, int], dict[int, int]]:
    """Return `(monthly_scores, all_time_scores)` keyed by `user_id` (excluding deleted)."""
    deleted = _deleted_user_ids()
    monthly: dict[int, int] = {}
    all_time: dict[int, int] = {}

    if category == "solo_classic":
        # Peak bankroll in Solo mode (stored in integer cents)
        all_rows = (
            db.session.query(
                HandResult.user_id,
                func.max(HandResult.bankroll_after_cents),
            )
            .filter(HandResult.mode == "solo")
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, val in all_rows:
            if uid not in deleted and val and val > 0:
                all_time[uid] = int(val)

        month_rows = (
            db.session.query(
                HandResult.user_id,
                func.max(HandResult.bankroll_after_cents),
            )
            .filter(HandResult.mode == "solo", HandResult.completed_at >= month_start)
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, val in month_rows:
            if uid not in deleted and val and val > 0:
                monthly[uid] = int(val)

    elif category == "high_roller":
        # Best single-shoe cumulative net profit across all shoes (positive net only, in cents)
        all_shoes = (
            db.session.query(
                HandResult.user_id,
                HandResult.shoe_id,
                func.sum(HandResult.net_profit_cents),
            )
            .group_by(HandResult.user_id, HandResult.shoe_id)
            .all()
        )
        for uid, _, shoe_net in all_shoes:
            if uid not in deleted and shoe_net and shoe_net > 0:
                all_time[uid] = max(all_time.get(uid, 0), int(shoe_net))

        month_shoes = (
            db.session.query(
                HandResult.user_id,
                HandResult.shoe_id,
                func.sum(HandResult.net_profit_cents),
            )
            .filter(HandResult.completed_at >= month_start)
            .group_by(HandResult.user_id, HandResult.shoe_id)
            .all()
        )
        for uid, _, shoe_net in month_shoes:
            if uid not in deleted and shoe_net and shoe_net > 0:
                monthly[uid] = max(monthly.get(uid, 0), int(shoe_net))

    elif category == "strategy_streak":
        # Best optimal basic strategy streak across table play AND Strategy Practice
        all_table = (
            db.session.query(
                HandResult.user_id,
                func.max(HandResult.best_strategy_streak),
            )
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, streak in all_table:
            if uid not in deleted and streak and streak > 0:
                all_time[uid] = max(all_time.get(uid, 0), int(streak))

        month_table = (
            db.session.query(
                HandResult.user_id,
                func.max(HandResult.best_strategy_streak),
            )
            .filter(HandResult.completed_at >= month_start)
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, streak in month_table:
            if uid not in deleted and streak and streak > 0:
                monthly[uid] = max(monthly.get(uid, 0), int(streak))

        for prow in PracticeStats.query.all():
            if prow.user_id in deleted:
                continue
            if prow.best_streak and prow.best_streak > 0:
                all_time[prow.user_id] = max(all_time.get(prow.user_id, 0), int(prow.best_streak))
            if prow.best_streak_month == month_key and prow.monthly_best_streak and prow.monthly_best_streak > 0:
                monthly[prow.user_id] = max(monthly.get(prow.user_id, 0), int(prow.monthly_best_streak))

    elif category == "multiplayer":
        # Table wins (net-positive settled rounds in online multiplayer tables)
        all_rows = (
            db.session.query(
                HandResult.user_id,
                func.count(HandResult.id),
            )
            .filter(HandResult.mode == "online", HandResult.round_won.is_(True))
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, wins in all_rows:
            if uid not in deleted and wins and wins > 0:
                all_time[uid] = int(wins)

        month_rows = (
            db.session.query(
                HandResult.user_id,
                func.count(HandResult.id),
            )
            .filter(
                HandResult.mode == "online",
                HandResult.round_won.is_(True),
                HandResult.completed_at >= month_start,
            )
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, wins in month_rows:
            if uid not in deleted and wins and wins > 0:
                monthly[uid] = int(wins)

    elif category == "achievements":
        candidate_ids = (
            {uid for (uid,) in db.session.query(HandResult.user_id).distinct().all()}
            | {uid for (uid,) in db.session.query(PracticeStats.user_id).all()}
            | {uid for (uid,) in db.session.query(AchievementUnlock.user_id).distinct().all()}
        ) - deleted
        for uid in candidate_ids:
            _, _, score = _compute_user_profile_bundle(uid)
            if score > 0:
                all_time[uid] = score

    return monthly, all_time


def _format_leaderboard_entry(category: str, rank: int, username: str, profile_icon: str, raw_value: int) -> dict:
    base = {
        "rank": rank,
        "username": username,
        "profile_icon": profile_icon,
    }
    if category == "solo_classic":
        dollars = from_cents(raw_value)
        base["peak_bankroll"] = dollars
        base["score_label"] = format_currency(dollars)
    elif category == "high_roller":
        dollars = from_cents(raw_value)
        base["single_shoe_net"] = dollars
        base["score_label"] = format_signed_currency(dollars)
    elif category == "strategy_streak":
        base["optimal_streak"] = raw_value
        base["score_label"] = f"{raw_value} {'hand' if raw_value == 1 else 'hands'}"
    elif category == "multiplayer":
        base["games_won"] = raw_value
        base["score_label"] = f"{raw_value} {'win' if raw_value == 1 else 'wins'}"
    elif category == "achievements":
        base["achievement_count"] = raw_value
        base["total_achievements"] = MAX_ACHIEVEMENT_SCORE
        base["score_label"] = f"{raw_value} / {MAX_ACHIEVEMENT_SCORE}"
    return base


def leaderboard_data(category: str, accounts) -> dict:
    """Compute public Top 10 monthly & all-time leaderboard for a category.

    Must be called OUTSIDE any room lock because it performs a batch RPC to Cards
    `accounts.public_profiles()` to resolve live usernames and profile icons.
    """
    if category not in LEADERBOARD_CATEGORIES:
        category = "solo_classic"

    if accounts is None:
        return {"category": category, "monthly": [], "all_time": []}

    now = utcnow()
    monthly_scores, all_time_scores = _collect_leaderboard_scores(
        category, utc_month_start(now), utc_month_key(now)
    )
    all_uids = set(monthly_scores) | set(all_time_scores)
    if not all_uids:
        return {"category": category, "monthly": [], "all_time": []}

    profiles = accounts.public_profiles(all_uids)
    # Re-check tombstones after remote lookup (matches Hand & Foot race protection)
    deleted_after = _deleted_user_ids()

    def build_ranked(score_map: dict[int, int]) -> list[dict]:
        visible = []
        for uid, val in score_map.items():
            if uid in deleted_after:
                continue
            prof = profiles.get(uid)
            if prof is None or not prof.email_verified:
                continue
            visible.append((uid, val, prof))
        visible.sort(key=lambda item: (-item[1], item[2].username.lower(), item[0]))
        return [
            _format_leaderboard_entry(
                category, idx + 1, prof.username, prof.profile_icon, val
            )
            for idx, (_, val, prof) in enumerate(visible[:LEADERBOARD_LIMIT])
        ]

    return {
        "category": category,
        "monthly": [] if category == "achievements" else build_ranked(monthly_scores),
        "all_time": build_ranked(all_time_scores),
    }
