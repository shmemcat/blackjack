"""6-Deck H17 (Dealer Hits Soft 17) DAS Basic Strategy engine.

Mirrors `web/src/game/strategy.ts` identically so server-side evaluation,
bot decisions, and Strategy Practice drills stay 100% consistent.
"""

from __future__ import annotations

DEALER_UPCARDS = ("2", "3", "4", "5", "6", "7", "8", "9", "10", "A")

HARD_STRATEGY: dict[str, tuple[str, ...]] = {
    "8 or less": ("H", "H", "H", "H", "H", "H", "H", "H", "H", "H"),
    "9": ("H", "D", "D", "D", "D", "H", "H", "H", "H", "H"),
    "10": ("D", "D", "D", "D", "D", "D", "D", "D", "H", "H"),
    "11": ("D", "D", "D", "D", "D", "D", "D", "D", "D", "D"),
    "12": ("H", "H", "S", "S", "S", "H", "H", "H", "H", "H"),
    "13–14": ("S", "S", "S", "S", "S", "H", "H", "H", "H", "H"),
    "15": ("S", "S", "S", "S", "S", "H", "H", "H", "H", "H"),
    "16": ("S", "S", "S", "S", "S", "H", "H", "H", "H", "H"),
    "17": ("S", "S", "S", "S", "S", "S", "S", "S", "S", "S"),
    "18+": ("S", "S", "S", "S", "S", "S", "S", "S", "S", "S"),
}

SOFT_STRATEGY: dict[str, tuple[str, ...]] = {
    "A,2–A,3": ("H", "H", "H", "D", "D", "H", "H", "H", "H", "H"),
    "A,4–A,5": ("H", "H", "D", "D", "D", "H", "H", "H", "H", "H"),
    "A,6": ("H", "D", "D", "D", "D", "H", "H", "H", "H", "H"),
    "A,7": ("D", "D", "D", "D", "D", "S", "S", "H", "H", "H"),
    "A,8": ("S", "S", "S", "S", "D", "S", "S", "S", "S", "S"),
    "A,9": ("S", "S", "S", "S", "S", "S", "S", "S", "S", "S"),
}

PAIR_STRATEGY: dict[str, tuple[str, ...]] = {
    "2,2–3,3": ("P", "P", "P", "P", "P", "P", "H", "H", "H", "H"),
    "4,4": ("H", "H", "H", "P", "P", "H", "H", "H", "H", "H"),
    "5,5": ("D", "D", "D", "D", "D", "D", "D", "D", "H", "H"),
    "6,6": ("P", "P", "P", "P", "P", "H", "H", "H", "H", "H"),
    "7,7": ("P", "P", "P", "P", "P", "P", "H", "H", "H", "H"),
    "8,8": ("P", "P", "P", "P", "P", "P", "P", "P", "P", "P"),
    "9,9": ("P", "P", "P", "P", "P", "S", "P", "P", "S", "S"),
    "10,10": ("S", "S", "S", "S", "S", "S", "S", "S", "S", "S"),
    "A,A": ("P", "P", "P", "P", "P", "P", "P", "P", "P", "P"),
}

ACTION_LABELS = {
    "hit": "Hit",
    "stand": "Stand",
    "double": "Double Down",
    "split": "Split",
}


def card_point_value(rank: str) -> int:
    if rank == "A":
        return 11
    if rank in ("K", "Q", "J", "10"):
        return 10
    return int(rank)


def dealer_rank_to_upcard_key(rank: str) -> str:
    if rank == "A":
        return "A"
    if rank in ("J", "Q", "K", "10"):
        return "10"
    return rank


def _evaluate_simple(cards: list[dict]) -> tuple[int, bool]:
    total = 0
    aces = 0
    for card in cards:
        if card["rank"] == "A":
            total += 11
            aces += 1
        else:
            total += card_point_value(card["rank"])
    while total > 21 and aces > 0:
        total -= 10
        aces -= 1
    return total, aces > 0 and total <= 21


def _resolve_move(
    code: str,
    can_double: bool,
    can_split: bool,
    fallback_stand_on_no_double: bool,
) -> str:
    if code == "P":
        return "split" if can_split else "hit"
    if code == "D":
        if can_double:
            return "double"
        return "stand" if fallback_stand_on_no_double else "hit"
    return "stand" if code == "S" else "hit"


def get_basic_strategy_recommendation(
    cards: list[dict],
    dealer_upcard: dict | None,
    *,
    can_double: bool,
    can_split: bool,
) -> dict | None:
    if not dealer_upcard or len(cards) < 2:
        return None

    dealer_key = dealer_rank_to_upcard_key(dealer_upcard["rank"])
    try:
        dealer_index = DEALER_UPCARDS.index(dealer_key)
    except ValueError:
        return None

    total, soft = _evaluate_simple(cards)
    if total >= 21:
        return {
            "action": "stand",
            "code": "S",
            "tab": "hard",
            "rowHand": "18+",
            "dealerKey": dealer_key,
            "dealerIndex": dealer_index,
            "tip": "Basic Strategy (6-Deck · Dealer Hits Soft 17): Stand pat on 21.",
        }

    # 1. Pairs
    if (
        can_split
        and len(cards) == 2
        and card_point_value(cards[0]["rank"]) == card_point_value(cards[1]["rank"])
    ):
        val = card_point_value(cards[0]["rank"])
        pair_row = {
            11: "A,A",
            10: "10,10",
            9: "9,9",
            8: "8,8",
            7: "7,7",
            6: "6,6",
            5: "5,5",
            4: "4,4",
            3: "2,2–3,3",
            2: "2,2–3,3",
        }.get(val)
        if pair_row:
            code = PAIR_STRATEGY[pair_row][dealer_index]
            action = _resolve_move(code, can_double, True, False)
            pair_label = (
                "Aces"
                if val == 11
                else "10-value pair"
                if val == 10
                else f"pair of {val}s"
            )
            return {
                "action": action,
                "code": code,
                "tab": "pairs",
                "rowHand": pair_row,
                "dealerKey": dealer_key,
                "dealerIndex": dealer_index,
                "tip": (
                    f"Basic Strategy (6-Deck · Dealer Hits Soft 17): "
                    f"{ACTION_LABELS[action]} {pair_label} against a dealer {dealer_key}."
                ),
            }

    # 2. Soft totals
    if soft and total == 12:
        return {
            "action": "hit",
            "code": "H",
            "tab": "soft",
            "rowHand": "A,2–A,3",
            "dealerKey": dealer_key,
            "dealerIndex": dealer_index,
            "tip": (
                f"Basic Strategy (6-Deck · Dealer Hits Soft 17): "
                f"Hit Soft 12 (A,A) against a dealer {dealer_key} when splitting is unavailable."
            ),
        }

    if soft and 13 <= total <= 20:
        stand_if_no_double = False
        if total >= 20:
            soft_row = "A,9"
            stand_if_no_double = True
        elif total == 19:
            soft_row = "A,8"
            stand_if_no_double = True
        elif total == 18:
            soft_row = "A,7"
            stand_if_no_double = True
        elif total == 17:
            soft_row = "A,6"
        elif total >= 15:
            soft_row = "A,4–A,5"
        else:
            soft_row = "A,2–A,3"

        code = SOFT_STRATEGY[soft_row][dealer_index]
        action = _resolve_move(code, can_double, False, stand_if_no_double)
        return {
            "action": action,
            "code": code,
            "tab": "soft",
            "rowHand": soft_row,
            "dealerKey": dealer_key,
            "dealerIndex": dealer_index,
            "tip": (
                f"Basic Strategy (6-Deck · Dealer Hits Soft 17): "
                f"{ACTION_LABELS[action]} Soft {total} against a dealer {dealer_key}."
            ),
        }

    # 3. Hard totals
    if total >= 18:
        hard_row = "18+"
    elif total == 17:
        hard_row = "17"
    elif total == 16:
        hard_row = "16"
    elif total == 15:
        hard_row = "15"
    elif total >= 13:
        hard_row = "13–14"
    elif total == 12:
        hard_row = "12"
    elif total == 11:
        hard_row = "11"
    elif total == 10:
        hard_row = "10"
    elif total == 9:
        hard_row = "9"
    else:
        hard_row = "8 or less"

    code = HARD_STRATEGY[hard_row][dealer_index]
    action = _resolve_move(code, can_double, False, False)
    return {
        "action": action,
        "code": code,
        "tab": "hard",
        "rowHand": hard_row,
        "dealerKey": dealer_key,
        "dealerIndex": dealer_index,
        "tip": (
            f"Basic Strategy (6-Deck · Dealer Hits Soft 17): "
            f"{ACTION_LABELS[action]} hard {total} against a dealer {dealer_key}."
        ),
    }
