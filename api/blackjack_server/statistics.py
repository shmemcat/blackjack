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
    Wallet,
    db,
)
from .time_utils import iso_utc, utc_month_key, utc_month_start, utcfromtimestamp, utcnow

LEADERBOARD_CATEGORIES = (
    "bankroll",
    "net_profit",
    "biggest_hand",
    "strategy_streak",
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

            # Check if this round put a verified player at #1 on any gameplay/bankroll board
            if (
                seat.get("emailVerified", True) is not False
                and "top_of_the_board" not in prior_unlocks
                and _is_top_of_any_gameplay_board(user_id, now)
            ):
                _persist_achievement_unlock(user_id, "top_of_the_board", now)

            # Re-evaluate achievements & persist any newly earned unlocks
            _, achievements_list, _ = _compute_user_profile_bundle(user_id)
            earned_now: list[dict] = []
            for ach in achievements_list:
                if ach["unlocked"] and ach["id"] not in prior_unlocks:
                    if ach["id"] != "top_of_the_board":
                        if not _persist_achievement_unlock(user_id, ach["id"], now):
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
    user_id: int, category: str, correct: bool, *, email_verified: bool = True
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
                if (
                    correct
                    and email_verified
                    and row.best_streak >= 1
                    and "top_of_the_board" not in prior_unlocks
                    and _is_top_of_any_gameplay_board(user_id, now, categories=("strategy_streak",))
                    and _persist_achievement_unlock(user_id, "top_of_the_board", now)
                ):
                    newly_unlocked.append(
                        {
                            "id": "top_of_the_board",
                            "name": "Top of the Felt",
                            "description": "Reach #1 on any Blackjack leaderboard.",
                            "icon": "trophy",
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
    peak_net_cents = 0
    peak_bankroll_cents = 0
    biggest_hand_cents = 0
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
        if net_cents > peak_net_cents:
            peak_net_cents = net_cents
        if row.net_profit_cents > biggest_hand_cents:
            biggest_hand_cents = row.net_profit_cents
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
        "biggestHandCents": biggest_hand_cents,
        "biggestHand": format_signed_currency(from_cents(biggest_hand_cents))
        if biggest_hand_cents > 0
        else "$0",
        "bestShoeNetCents": best_shoe_net_cents,
        "bestShoeNet": format_signed_currency(from_cents(best_shoe_net_cents)),
        "strategyAccuracy": strategy_acc,
        "netProfitCents": net_cents,
        "peakNetProfitCents": peak_net_cents,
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
    wallet_row = db.session.get(Wallet, f"account:{user_id}")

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
    peak_bankroll = max(
        from_cents(all_agg["peakBankrollCents"]),
        from_cents(int(wallet_row.balance_cents)) if wallet_row and rows else 0.0,
    )
    achievements_list, unlocked_count = evaluate_achievements(
        rounds_played=all_agg["roundsPlayed"],
        rounds_won=all_agg["roundsWon"],
        hands_played=all_agg["handsPlayed"],
        natural_blackjacks=all_agg["blackjacks"],
        peak_bankroll=peak_bankroll,
        total_net_profit=from_cents(max(0, all_agg["peakNetProfitCents"])),
        biggest_hand=from_cents(max(0, all_agg["biggestHandCents"])),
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


def _persist_achievement_unlock(user_id: int, achievement_id: str, now: datetime) -> bool:
    """Idempotently persist an AchievementUnlock row without failing on duplicates."""
    existing = db.session.get(AchievementUnlock, (user_id, achievement_id))
    if existing is not None:
        return False
    try:
        with db.session.begin_nested():
            db.session.add(
                AchievementUnlock(
                    user_id=user_id,
                    achievement_id=achievement_id,
                    earned_at=now,
                )
            )
            db.session.flush()
        return True
    except IntegrityError:
        return False


def persist_bankroll_milestones(user_id: int, balance_dollars: float, now: datetime | None = None) -> None:
    """Persist velvet-vip / parlor_tycoon when a played user crosses the threshold via Daily bonus."""
    if balance_dollars < 10000.0:
        return
    ts = now or utcnow()
    with _stats_write_lock:
        if user_id in _deleted_user_ids():
            return
        has_played = db.session.query(HandResult.id).filter_by(user_id=user_id).first() is not None
        if not has_played:
            return
        _persist_achievement_unlock(user_id, "velvet-vip", ts)
        if balance_dollars >= 25000.0:
            _persist_achievement_unlock(user_id, "parlor_tycoon", ts)


def _is_top_of_any_gameplay_board(
    user_id: int,
    now: datetime,
    *,
    categories: tuple[str, ...] = ("bankroll", "net_profit", "biggest_hand", "strategy_streak"),
) -> bool:
    """Return True if `user_id` currently holds the #1 score (> 0) on any gameplay/bankroll board."""
    month_start = utc_month_start(now)
    month_key = utc_month_key(now)
    for cat in categories:
        monthly, all_time = _collect_leaderboard_scores(cat, month_start, month_key)
        for board in (monthly, all_time):
            if not board or user_id not in board:
                continue
            val = board[user_id]
            if val > 0 and val == max(board.values()):
                return True
    return False


def _collect_leaderboard_scores(category: str, month_start: datetime, month_key: str) -> tuple[dict[int, int], dict[int, int]]:
    """Return `(monthly_scores, all_time_scores)` keyed by `user_id` (excluding deleted)."""
    deleted = _deleted_user_ids()
    monthly: dict[int, int] = {}
    all_time: dict[int, int] = {}

    if category == "bankroll":
        # Current permanent bankroll for signed-in users who have played at least 1 settled hand.
        played_uids = {
            uid
            for (uid,) in db.session.query(HandResult.user_id).distinct().all()
            if uid not in deleted
        }
        wallet_rows = (
            db.session.query(Wallet.user_id, Wallet.balance_cents)
            .filter(Wallet.user_id.isnot(None))
            .all()
        )
        seen_wallet_uids: set[int] = set()
        for uid, bal in wallet_rows:
            if uid in deleted or uid not in played_uids:
                continue
            seen_wallet_uids.add(uid)
            if bal and bal > 0:
                all_time[uid] = int(bal)

        # Fallback for legacy/seeded HandResult users without a Wallet row yet
        missing_uids = played_uids - seen_wallet_uids
        if missing_uids:
            latest_sub = (
                db.session.query(
                    HandResult.user_id,
                    func.max(HandResult.id).label("max_id"),
                )
                .filter(HandResult.user_id.in_(missing_uids))
                .group_by(HandResult.user_id)
                .subquery()
            )
            latest_rows = (
                db.session.query(HandResult.user_id, HandResult.bankroll_after_cents)
                .join(latest_sub, HandResult.id == latest_sub.c.max_id)
                .all()
            )
            for uid, bal in latest_rows:
                if uid not in deleted and bal and bal > 0:
                    all_time[uid] = int(bal)

    elif category == "net_profit":
        # Cumulative gameplay net profit (positive net only, excludes Daily $1,000 bonuses)
        all_rows = (
            db.session.query(
                HandResult.user_id,
                func.sum(HandResult.net_profit_cents),
            )
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, total in all_rows:
            if uid not in deleted and total and total > 0:
                all_time[uid] = int(total)

        month_rows = (
            db.session.query(
                HandResult.user_id,
                func.sum(HandResult.net_profit_cents),
            )
            .filter(HandResult.completed_at >= month_start)
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, total in month_rows:
            if uid not in deleted and total and total > 0:
                monthly[uid] = int(total)

    elif category == "biggest_hand":
        # Largest single-round net win across all tables (positive net only, in cents)
        all_rows = (
            db.session.query(
                HandResult.user_id,
                func.max(HandResult.net_profit_cents),
            )
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, best in all_rows:
            if uid not in deleted and best and best > 0:
                all_time[uid] = int(best)

        month_rows = (
            db.session.query(
                HandResult.user_id,
                func.max(HandResult.net_profit_cents),
            )
            .filter(HandResult.completed_at >= month_start)
            .group_by(HandResult.user_id)
            .all()
        )
        for uid, best in month_rows:
            if uid not in deleted and best and best > 0:
                monthly[uid] = int(best)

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
    if category == "bankroll":
        dollars = from_cents(raw_value)
        base["bankroll"] = dollars
        base["score_label"] = format_currency(dollars)
    elif category == "net_profit":
        dollars = from_cents(raw_value)
        base["net_profit"] = dollars
        base["score_label"] = format_signed_currency(dollars)
    elif category == "biggest_hand":
        dollars = from_cents(raw_value)
        base["biggest_hand"] = dollars
        base["score_label"] = format_signed_currency(dollars)
    elif category == "strategy_streak":
        base["optimal_streak"] = raw_value
        base["score_label"] = f"{raw_value} {'hand' if raw_value == 1 else 'hands'}"
    elif category == "achievements":
        base["achievement_count"] = raw_value
        base["total_achievements"] = MAX_ACHIEVEMENT_SCORE
        base["score_label"] = f"{raw_value:,} {'achievement' if raw_value == 1 else 'achievements'}"
    return base


def leaderboard_data(category: str, accounts) -> dict:
    """Compute public Top 10 monthly & all-time leaderboard for a category.

    Must be called OUTSIDE any room lock because it performs a batch RPC to Cards
    `accounts.public_profiles()` to resolve live usernames and profile icons.
    """
    if category not in LEADERBOARD_CATEGORIES:
        category = "bankroll"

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

    def build_ranked(score_map: dict[int, int]) -> tuple[list[dict], list[int]]:
        visible = []
        for uid, val in score_map.items():
            if uid in deleted_after:
                continue
            prof = profiles.get(uid)
            if prof is None or not prof.email_verified:
                continue
            visible.append((uid, val, prof))
        visible.sort(key=lambda item: (-item[1], item[2].username.lower(), item[0]))
        top_uids = [uid for uid, val, _ in visible if val == visible[0][1]] if visible else []
        entries = [
            _format_leaderboard_entry(
                category, idx + 1, prof.username, prof.profile_icon, val
            )
            for idx, (_, val, prof) in enumerate(visible[:LEADERBOARD_LIMIT])
        ]
        return entries, top_uids

    is_single_column = category in ("bankroll", "achievements")
    monthly_entries, top_monthly_uids = ([], []) if is_single_column else build_ranked(monthly_scores)
    all_time_entries, top_all_time_uids = build_ranked(all_time_scores)

    # Award "Top of the Felt" persistently to verified #1 leaders (serialized against account deletion)
    candidate_leaders = set(top_monthly_uids) | set(top_all_time_uids)
    awarded_uids: set[int] = set()
    if candidate_leaders:
        with _stats_write_lock:
            deleted_locked = _deleted_user_ids()
            for leader_uid in candidate_leaders:
                if leader_uid in deleted_locked:
                    continue
                if _persist_achievement_unlock(leader_uid, "top_of_the_board", now):
                    awarded_uids.add(leader_uid)
            if awarded_uids:
                db.session.commit()

    if category == "achievements" and awarded_uids and all_time_entries:
        awarded_usernames = {
            profiles[uid].username for uid in awarded_uids if uid in profiles
        }
        for entry in all_time_entries:
            if entry["username"] in awarded_usernames and isinstance(entry.get("achievement_count"), int):
                new_count = entry["achievement_count"] + 1
                entry["achievement_count"] = new_count
                entry["score_label"] = (
                    f"{new_count:,} {'achievement' if new_count == 1 else 'achievements'}"
                )

    return {
        "category": category,
        "monthly": monthly_entries,
        "all_time": all_time_entries,
    }
