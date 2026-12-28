"""Blackjack & shared Cards-family achievement definitions and evaluation.

Matches the 48 achievements displayed in `web/src/lib/mockData.ts` and `User.tsx`,
including tiered progression badges, Strategy Practice streaks, holiday badges
using the player's local date (`utc_offset_minutes`), and UI-triggered `geezer`.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta

CLIENT_UNLOCKABLE_ACHIEVEMENTS = frozenset({"geezer"})

HOLIDAY_IDS = (
    "new_year",
    "lonely_heart",
    "lucky_clover",
    "easter_egg",
    "fireworks",
    "spooky",
    "thankful",
    "christmas_spirit",
)

REGULAR_TIERS = (
    ("bronze", "Regular", 25),
    ("silver", "Devoted", 100),
    ("gold", "Permanent Fixture", 500),
)

WINS_TIERS = (
    ("bronze", "Rising Star", 10),
    ("silver", "Constellation", 50),
    ("gold", "Galaxy", 200),
)

PRACTICE_STREAK_TIERS = (
    ("bronze", "Sharp Study", 10),
    ("silver", "Card Scholar", 25),
    ("gold", "Parlor Savant", 50),
)

SALON_HANDS_TIERS = (
    ("bronze", "Salon Regular", 100),
    ("silver", "Velvet Fixture", 1000),
    ("gold", "House Legend", 5000),
)

TEXTBOOK_STREAK_TIERS = (
    ("bronze", "Textbook Play", 10),
    ("silver", "Sharp Eye", 18),
    ("gold", "Textbook Play", 25),
)

PROFIT_MILESTONE_TIERS = (
    ("bronze", "In the Black", 1000),
    ("silver", "House Beater", 5000),
    ("gold", "Vault Breaker", 25000),
)

TIERED_ACHIEVEMENT_IDS = frozenset(
    {
        "regular",
        "written_in_stars",
        "practice_streak",
        "salon-regular",
        "textbook-play",
        "profit_milestone",
    }
)

TIER_POINTS = {
    "bronze": 1,
    "silver": 2,
    "gold": 3,
}

TOTAL_ACHIEVEMENT_COUNT = 48
MAX_ACHIEVEMENT_SCORE = TOTAL_ACHIEVEMENT_COUNT + len(TIERED_ACHIEVEMENT_IDS) * 2


def _easter_sunday(year: int) -> date:
    """Anonymous Gregorian algorithm for Easter Sunday."""
    a = year % 19
    b = year // 100
    c = year % 100
    d = b // 4
    e = b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i = c // 4
    k = c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = ((h + l - 7 * m + 114) % 31) + 1
    return date(year, month, day)


def _thanksgiving_day(year: int) -> date:
    """Fourth Thursday of November."""
    nov1 = date(year, 11, 1)
    offset = (3 - nov1.weekday()) % 7  # Thursday == 3
    return nov1 + timedelta(days=offset + 21)


def holidays_for_local_date(local_dt: datetime) -> set[str]:
    d = local_dt.date()
    matched: set[str] = set()
    if d.month == 1 and d.day == 1:
        matched.add("new_year")
    if d.month == 2 and d.day == 14:
        matched.add("lonely_heart")
    if d.month == 3 and d.day == 17:
        matched.add("lucky_clover")
    if d == _easter_sunday(d.year):
        matched.add("easter_egg")
    if d.month == 7 and d.day == 4:
        matched.add("fireworks")
    if d.month == 10 and d.day == 31:
        matched.add("spooky")
    if d == _thanksgiving_day(d.year):
        matched.add("thankful")
    if d.month == 12 and d.day == 25:
        matched.add("christmas_spirit")
    return matched


def local_time_from_utc(utc_dt: datetime, utc_offset_minutes: int) -> datetime:
    """Convert naive UTC datetime using JS `Date.getTimezoneOffset()` minutes (UTC - local)."""
    clamped = max(-840, min(720, int(utc_offset_minutes or 0)))
    return utc_dt - timedelta(minutes=clamped)


def _eval_tiered(
    value: int,
    tiers: tuple[tuple[str, str, int], ...],
    *,
    unit: str = "",
) -> tuple[bool, str | None, str, str]:
    current = None
    for tier, name, target in tiers:
        if value >= target:
            current = (tier, name, target)
    nxt = next((t for t in tiers if value < t[2]), None)
    displayed_name = current[1] if current else tiers[0][1]
    tier_val = current[0] if current else None
    if nxt:
        progress = f"{value:,} / {nxt[2]:,} · Next: {nxt[1]}"
    else:
        suffix = f" {unit}" if unit else ""
        progress = f"{value:,}{suffix} · Gold achieved"
    return bool(current), tier_val, displayed_name, progress


def evaluate_achievements(
    *,
    rounds_played: int,
    rounds_won: int,
    hands_played: int,
    natural_blackjacks: int,
    peak_bankroll: float,
    total_net_profit: float = 0.0,
    biggest_hand: float = 0.0,
    best_win_streak: int,
    best_strategy_streak: int,
    best_practice_streak: int,
    flags: set[str],
    persistent_unlocks: dict[str, datetime],
) -> tuple[list[dict], int]:
    """Compute full 48-item achievement payload and unique unlocked badge count."""

    def has(ach_id: str) -> bool:
        return ach_id in flags or ach_id in persistent_unlocks

    def earned_date(ach_id: str) -> str | None:
        dt = persistent_unlocks.get(ach_id)
        return dt.strftime("%b %d, %Y") if dt else None

    reg_unlocked, reg_tier, reg_name, reg_progress = _eval_tiered(rounds_played, REGULAR_TIERS)
    win_unlocked, win_tier, win_name, win_progress = _eval_tiered(rounds_won, WINS_TIERS)
    prac_unlocked, prac_tier, prac_name, prac_progress = _eval_tiered(
        best_practice_streak, PRACTICE_STREAK_TIERS, unit="in a row"
    )
    salon_unlocked, salon_tier, salon_name, salon_progress = _eval_tiered(
        hands_played, SALON_HANDS_TIERS
    )
    textbook_unlocked, textbook_tier, _, textbook_progress = _eval_tiered(
        best_strategy_streak, TEXTBOOK_STREAK_TIERS
    )
    profit_dollars = max(0, int(total_net_profit))
    profit_unlocked, profit_tier, profit_name, profit_progress = _eval_tiered(
        profit_dollars, PROFIT_MILESTONE_TIERS
    )
    if not profit_unlocked and has("profit_milestone"):
        profit_unlocked = True
        profit_tier = PROFIT_MILESTONE_TIERS[0][0]
        profit_name = PROFIT_MILESTONE_TIERS[0][1]
    if profit_unlocked:
        nxt_profit = next((t for t in PROFIT_MILESTONE_TIERS if profit_dollars < t[2]), None)
        profit_progress = (
            f"${profit_dollars:,} / ${nxt_profit[2]:,} · Next: {nxt_profit[1]}"
            if nxt_profit
            else f"${profit_dollars:,} · Gold achieved"
        )
    else:
        profit_progress = f"${profit_dollars:,} / ${PROFIT_MILESTONE_TIERS[0][2]:,} · Next: {PROFIT_MILESTONE_TIERS[0][1]}"

    holiday_earned = {hid for hid in HOLIDAY_IDS if has(hid)}
    all_year = len(holiday_earned) == len(HOLIDAY_IDS) or has("all_year_round")

    items: list[dict] = [
        # Shared Cards-family regular progression achievements
        {
            "id": "newcomer",
            "name": "Newcomer",
            "description": "Finish your first game.",
            "icon": "cards-blank",
            "unlocked": rounds_played >= 1 or has("newcomer"),
            "secret": False,
            "shared": True,
        },
        {
            "id": "first_light",
            "name": "First Light",
            "description": "Win your first game.",
            "icon": "trophy",
            "unlocked": rounds_won >= 1 or has("first_light"),
            "secret": False,
            "shared": True,
        },
        {
            "id": "regular",
            "name": reg_name,
            "description": f"Finish games: {REGULAR_TIERS[0][2]} / {REGULAR_TIERS[1][2]} / {REGULAR_TIERS[2][2]}",
            "tier": reg_tier,
            "icon": "calendar-check",
            "unlocked": reg_unlocked,
            "secret": False,
            "shared": True,
            "progress": reg_progress,
        },
        {
            "id": "written_in_stars",
            "name": win_name,
            "description": f"Win games: {WINS_TIERS[0][2]} / {WINS_TIERS[1][2]} / {WINS_TIERS[2][2]}",
            "tier": win_tier,
            "icon": "stars",
            "unlocked": win_unlocked,
            "secret": False,
            "shared": True,
            "progress": win_progress,
        },
        {
            "id": "practice_streak",
            "name": prac_name,
            "description": "Reach a Strategy Practice streak in a row. Bronze: 10 · Silver: 25 · Gold: 50.",
            "flavor": "Every correct drill sharpens your instinct at the felt.",
            "tier": prac_tier,
            "icon": "graduation-cap",
            "unlocked": prac_unlocked,
            "secret": False,
            "progress": prac_progress,
        },
        # Blackjack-specific regular achievements
        {
            "id": "natural-21",
            "name": "Natural 21",
            "description": "Score your first natural Blackjack on the initial two-card deal.",
            "flavor": "Ace and ten — timeless velvet perfection.",
            "icon": "crown",
            "unlocked": natural_blackjacks >= 1 or has("natural-21"),
            "secret": False,
        },
        {
            "id": "double-down-darling",
            "name": "Double Trouble",
            "description": "Win a hand after doubling down on 10 or 11.",
            "flavor": "Fortune favors a crisp single card.",
            "icon": "coins",
            "unlocked": has("double-down-darling"),
            "secret": False,
        },
        {
            "id": "clean-split",
            "name": "Two of a Kind",
            "description": "Split a pair and win both hands against the dealer.",
            "flavor": "Twice the poise, twice the payout.",
            "icon": "clone",
            "unlocked": has("clean-split"),
            "secret": False,
        },
        {
            "id": "stand-pat",
            "name": "Nerves of Steel",
            "description": "Stand on 12–16 and watch the dealer bust.",
            "flavor": "Sometimes the smartest move is no move at all.",
            "icon": "hand",
            "unlocked": has("stand-pat"),
            "secret": False,
        },
        {
            "id": "salon-regular",
            "name": salon_name,
            "description": "Play 100 total hands across any Blackjack table.",
            "flavor": "The dealer already knows your espresso order.",
            "tier": salon_tier,
            "icon": "mug-hot",
            "unlocked": salon_unlocked,
            "secret": False,
            "progress": salon_progress,
        },
        {
            "id": "five-card-charlie",
            "name": "Five-Card Charlie",
            "description": "Draw five cards without busting and beat the dealer.",
            "flavor": "A delicate tightrope walk to twenty-one.",
            "icon": "cards",
            "unlocked": has("five-card-charlie"),
            "secret": False,
        },
        {
            "id": "textbook-play",
            "name": "Textbook Play",
            "description": "Play 25 consecutive hands with 100% basic strategy accuracy.",
            "flavor": "Not a single soft-18 misstep.",
            "tier": textbook_tier,
            "icon": "shield-check",
            "unlocked": textbook_unlocked,
            "secret": False,
            "progress": textbook_progress,
        },
        {
            "id": "velvet-vip",
            "name": "Velvet VIP",
            "description": "Build your bankroll to $10,000 or more.",
            "flavor": "Reserved seating at the high-limit felt.",
            "icon": "gem",
            "unlocked": peak_bankroll >= 10000.0 or has("velvet-vip"),
            "secret": False,
        },
        {
            "id": "parlor_tycoon",
            "name": "Parlor Tycoon",
            "description": "Build your bankroll to $25,000 or more.",
            "flavor": "The whole house whispers when you pull up a chair.",
            "icon": "crown",
            "unlocked": peak_bankroll >= 25000.0 or has("parlor_tycoon"),
            "secret": False,
        },
        {
            "id": "profit_milestone",
            "name": profit_name,
            "description": "Earn cumulative net profit at the felt: $1,000 / $5,000 / $25,000.",
            "flavor": "Pure table profit — not a single daily handout counted.",
            "tier": profit_tier,
            "icon": "chart-line",
            "unlocked": profit_unlocked,
            "secret": False,
            "progress": profit_progress,
        },
        {
            "id": "monster_hand",
            "name": "Monster Hand",
            "description": "Win +$1,000 or more in a single round.",
            "flavor": "One unforgettable swing across the velvet.",
            "icon": "sack-dollar",
            "unlocked": biggest_hand >= 1000.0 or has("monster_hand"),
            "secret": False,
        },
        {
            "id": "top_of_the_board",
            "name": "Top of the Felt",
            "description": "Reach #1 on any Blackjack leaderboard.",
            "flavor": "Your name carved in gold at the summit.",
            "icon": "trophy",
            "unlocked": has("top_of_the_board"),
            "secret": False,
        },
        {
            "id": "royal-pair",
            "name": "Split Aces Sweep",
            "description": "Split a pair of Aces and land 21 on both hands.",
            "flavor": "Two sovereigns, zero hesitation.",
            "icon": "spade",
            "unlocked": has("royal-pair"),
            "secret": False,
        },
        {
            "id": "back-to-back-bj",
            "name": "Back-to-Back 21",
            "description": "Deal yourself natural Blackjacks on two consecutive rounds.",
            "flavor": "Lightning strikes the felt twice.",
            "icon": "bolt",
            "unlocked": has("back-to-back-bj"),
            "secret": False,
            "progress": {"current": 2 if has("back-to-back-bj") else 0, "target": 2},
        },
        {
            "id": "grand-strategist",
            "name": "Grand Strategist",
            "description": "Reach a 100-hand basic strategy accuracy streak.",
            "flavor": "Cool math beneath warm candlelight.",
            "icon": "trophy",
            "unlocked": best_strategy_streak >= 100 or has("grand-strategist"),
            "secret": False,
            "progress": {"current": min(100, best_strategy_streak), "target": 100},
        },
        {
            "id": "blackjack-centurion",
            "name": "Crown Centurion",
            "description": "Collect 100 natural Blackjacks on your account.",
            "flavor": "A century of instant 3:2 celebrations.",
            "icon": "sparkles",
            "unlocked": natural_blackjacks >= 100 or has("blackjack-centurion"),
            "secret": False,
            "progress": {"current": min(100, natural_blackjacks), "target": 100},
        },
        {
            "id": "insurance_payoff",
            "name": "Safety Net",
            "description": "Take insurance when the dealer has Blackjack and save your stack.",
            "flavor": "Read the dealer's Ace like an open book.",
            "icon": "shield",
            "unlocked": has("insurance_payoff"),
            "secret": False,
        },
        {
            "id": "even_money",
            "name": "Bird in the Hand",
            "description": "Accept Even Money on a natural Blackjack against a dealer Ace.",
            "flavor": "A guaranteed 1:1 beats a coin flip for zero.",
            "icon": "scale-balanced",
            "unlocked": has("even_money"),
            "secret": False,
        },
        {
            "id": "triple_split",
            "name": "Rule of Three",
            "description": "Split to three hands in a single round and win at least two.",
            "flavor": "Three lanes of velvet, all moving your way.",
            "icon": "layer-group",
            "unlocked": has("triple_split"),
            "secret": False,
        },
        {
            "id": "fresh_shoe",
            "name": "Cut Card",
            "description": "Play deep enough into a 6-deck shoe to trigger a fresh reshuffle.",
            "flavor": "Right past the yellow cut card.",
            "icon": "shuffle",
            "unlocked": has("fresh_shoe"),
            "secret": False,
        },
        {
            "id": "high_roller_bet",
            "name": "High Roller",
            "description": "Win a hand with a $500 or larger wager on the felt.",
            "flavor": "Heavy ivory chips, steady pulse.",
            "icon": "sack-dollar",
            "unlocked": has("high_roller_bet"),
            "secret": False,
        },
        {
            "id": "double_after_split",
            "name": "Double Indemnity",
            "description": "Double down on a split hand and win.",
            "flavor": "Pressing the edge after splitting the pair.",
            "icon": "chart-line",
            "unlocked": has("double_after_split"),
            "secret": False,
        },
        {
            "id": "soft_double",
            "name": "Velvet Touch",
            "description": "Double down on a soft hand and beat the dealer.",
            "flavor": "Turning an Ace into extra leverage.",
            "icon": "wand-magic-sparkles",
            "unlocked": has("soft_double"),
            "secret": False,
        },
        # Secret & Shared Cards-family achievements
        {
            "id": "comeback_rebuy",
            "name": "House Credit",
            "description": "Claim your Daily $1,000 after running out of chips and win the very next hand.",
            "flavor": "Back in the chair with a fresh stack.",
            "icon": "piggy-bank",
            "unlocked": has("comeback_rebuy"),
            "secret": True,
        },
        {
            "id": "push_streak",
            "name": "Standoff",
            "description": "Push with the dealer three hands in a row.",
            "flavor": "Polite deadlock across the felt.",
            "icon": "handshake",
            "unlocked": has("push_streak"),
            "secret": True,
        },
        {
            "id": "close_call",
            "name": "Close Call",
            "description": "Stand on 12 and win when the dealer busts.",
            "flavor": "Didn't even need to draw.",
            "icon": "bullseye",
            "unlocked": has("close_call"),
            "secret": True,
        },
        {
            "id": "tragic_twenty",
            "name": "Tragic Twenty",
            "description": "Hold a 20 and lose to a dealer 21.",
            "flavor": "So close you could taste the espresso.",
            "icon": "heart-crack",
            "unlocked": has("tragic_twenty"),
            "secret": True,
        },
        {
            "id": "photo_finish",
            "name": "Photo Finish",
            "description": "Beat the dealer by exactly one point.",
            "icon": "flag-checkered",
            "unlocked": has("photo_finish"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "better_with_friends",
            "name": "Better with Friends",
            "description": "Finish a multiplayer game with at least two human players.",
            "icon": "user-group",
            "unlocked": has("better_with_friends"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "full_house",
            "name": "Full House",
            "description": "Finish a multiplayer game with a full table of human players.",
            "icon": "house",
            "unlocked": has("full_house"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "hot_streak",
            "name": "Hot Streak",
            "description": "Win five hands in a row.",
            "icon": "fire",
            "unlocked": best_win_streak >= 5 or has("hot_streak"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "early_bird",
            "name": "Early Bird",
            "description": "Finish a game that began between 5 and 8 a.m.",
            "icon": "sun-bright",
            "unlocked": has("early_bird"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "night_owl",
            "name": "Night Owl",
            "description": "Finish a game that began between midnight and 5 a.m.",
            "icon": "owl",
            "unlocked": has("night_owl"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "geezer",
            "name": "Locked in",
            "description": "Turn the music off.",
            "flavorText": "Gotta turn the music down to see better",
            "icon": "volume-xmark",
            "unlocked": has("geezer"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "all_year_round",
            "name": "All Year Round",
            "description": "Collect all eight holiday achievements across any number of years.",
            "icon": "calendar-days",
            "unlocked": all_year,
            "secret": True,
            "shared": True,
        },
        {
            "id": "new_year",
            "name": "Auld Lang Syne",
            "description": "Play a game on New Year’s Day.",
            "icon": "champagne-glasses",
            "unlocked": has("new_year"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "lonely_heart",
            "name": "Lonely Heart",
            "description": "Play a game on Valentine’s Day.",
            "icon": "calendar-heart",
            "unlocked": has("lonely_heart"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "lucky_clover",
            "name": "Lucky Clover",
            "description": "Play a game on St. Patrick’s Day.",
            "icon": "clover",
            "unlocked": has("lucky_clover"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "easter_egg",
            "name": "Easter Egg",
            "description": "Play a game on Easter.",
            "icon": "egg",
            "unlocked": has("easter_egg"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "fireworks",
            "name": "Fireworks",
            "description": "Play a game on the 4th of July.",
            "icon": "sparkles",
            "unlocked": has("fireworks"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "spooky",
            "name": "Spooky",
            "description": "Play a game on Halloween.",
            "icon": "ghost",
            "unlocked": has("spooky"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "thankful",
            "name": "Thankful",
            "description": "Play a game on Thanksgiving.",
            "icon": "turkey",
            "unlocked": has("thankful"),
            "secret": True,
            "shared": True,
        },
        {
            "id": "christmas_spirit",
            "name": "Christmas Spirit",
            "description": "Play a game on Christmas.",
            "icon": "gift",
            "unlocked": has("christmas_spirit"),
            "secret": True,
            "shared": True,
        },
    ]

    for item in items:
        if item.get("tier") is None:
            item.pop("tier", None)
        if item["unlocked"]:
            d = earned_date(item["id"])
            if d:
                item["unlockedDate"] = d

    unlocked_count = sum(1 for item in items if item["unlocked"])
    return items, unlocked_count


def compute_achievement_score(items: list[dict]) -> int:
    """Count earned tiers (bronze=1, silver=2, gold=3) on tiered badges plus 1 per unlocked single badge."""
    score = 0
    for item in items:
        if not item.get("unlocked"):
            continue
        if item["id"] in TIERED_ACHIEVEMENT_IDS:
            score += TIER_POINTS.get(item.get("tier") or "", 1)
        else:
            score += 1
    return score
