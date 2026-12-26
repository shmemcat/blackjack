"""Parlor bot profiles, Hi-Lo True Count, and Illustrious 18 decision engine.

Mirrors `web/src/game/bots.ts` identically for deterministic server-side bot play.
"""

from __future__ import annotations

import random

from .engine import (
    MIN_BET,
    can_double_hand,
    can_split_hand,
    evaluate_hand,
    floor_to_min_bet,
    make_seat,
)
from .strategy import (
    card_point_value,
    dealer_rank_to_upcard_key,
    get_basic_strategy_recommendation,
)

ONLINE_BOT_PROFILES = (
    {
        "id": "claire",
        "name": "claire",
        "displayName": "Claire",
        "iconKey": "robot",
        "startingBankroll": 980,
        "baseUnit": 25,
        "botStyle": "steady",
    },
    {
        "id": "marcus",
        "name": "marcus",
        "displayName": "Marcus",
        "iconKey": "robot",
        "startingBankroll": 1420,
        "baseUnit": 100,
        "botStyle": "bold",
    },
    {
        "id": "luna",
        "name": "luna",
        "displayName": "Luna",
        "iconKey": "robot",
        "startingBankroll": 2150,
        "baseUnit": 50,
        "botStyle": "steady",
    },
    {
        "id": "theo",
        "name": "theo",
        "displayName": "Theo",
        "iconKey": "robot",
        "startingBankroll": 740,
        "baseUnit": 25,
        "botStyle": "cautious",
    },
    {
        "id": "nora",
        "name": "nora",
        "displayName": "Nora",
        "iconKey": "robot",
        "startingBankroll": 1680,
        "baseUnit": 50,
        "botStyle": "steady",
    },
)


def create_bot_seat(
    profile: dict, *, seat_index: int, bankroll: float | None = None
) -> dict:
    return make_seat(
        seat_id=f"bot-{profile['id']}-{seat_index}",
        actor_key=f"bot:{profile['id']}-{seat_index}",
        user_id=None,
        guest_key=None,
        display_name=profile["displayName"],
        icon_key=profile["iconKey"],
        is_bot=True,
        bankroll=bankroll if bankroll is not None else profile["startingBankroll"],
        bot_style=profile["botStyle"],
    )


def hi_lo_card_value(rank: str) -> int:
    if rank in ("2", "3", "4", "5", "6"):
        return 1
    if rank in ("10", "J", "Q", "K", "A"):
        return -1
    return 0


def compute_hi_lo_true_count(
    shoe: list[dict], hidden_dealer_cards: list[dict] | None = None
) -> float:
    unseen_sum = sum(hi_lo_card_value(c["rank"]) for c in shoe)
    hidden_count = 0
    for card in hidden_dealer_cards or []:
        if card.get("faceDown"):
            unseen_sum += hi_lo_card_value(card["rank"])
            hidden_count += 1
    running_count = 0 if unseen_sum == 0 else -unseen_sum
    unseen_count = len(shoe) + hidden_count
    decks_remaining = max(0.5, unseen_count / 52.0)
    return 0.0 if running_count == 0 else running_count / decks_remaining


def choose_bot_wager(
    seat: dict,
    rng: random.Random | None = None,
    true_count: float = 0.0,
) -> int:
    bankroll = seat["bankroll"]
    if bankroll < MIN_BET:
        return 0

    profile = next(
        (p for p in ONLINE_BOT_PROFILES if p["displayName"] == seat["displayName"]),
        None,
    )
    unit = profile["baseUnit"] if profile else 25
    roll = rng.random() if rng else random.random()

    style = seat.get("botStyle", "steady")
    if style == "bold":
        if true_count >= 4:
            multiplier = 4.0
        elif true_count >= 3:
            multiplier = 3.0
        elif true_count >= 2:
            multiplier = 2.0
        elif true_count >= 1:
            multiplier = 1.5
        else:
            multiplier = 1.5 if roll < 0.15 else 1.0
    elif style == "cautious":
        multiplier = 1.5 if true_count >= 3 else (0.5 if roll < 0.3 else 1.0)
    else:
        multiplier = 2.0 if true_count >= 2 else (1.5 if roll < 0.15 else 1.0)

    cap_pct = 0.16 if style == "bold" else (0.08 if style == "cautious" else 0.12)
    max_safe_bet = max(MIN_BET, floor_to_min_bet(bankroll * cap_pct))
    raw = max(MIN_BET, int(round((unit * multiplier) / 5.0) * 5))
    return min(raw, max_safe_bet, floor_to_min_bet(bankroll))


def _illustrious_18_deviation(
    cards: list[dict],
    dealer_upcard: dict,
    true_count: float,
    *,
    allow_double: bool,
    allow_split: bool,
    bankroll: float,
    wager: float,
) -> str | None:
    ev = evaluate_hand(cards, False)
    up_key = dealer_rank_to_upcard_key(dealer_upcard["rank"])

    if (
        allow_split
        and len(cards) == 2
        and card_point_value(cards[0]["rank"]) == 10
        and card_point_value(cards[1]["rank"]) == 10
        and bankroll >= wager * 4
    ):
        if up_key == "5" and true_count >= 5:
            return "split"
        if up_key == "6" and true_count >= 4:
            return "split"

    if ev["soft"]:
        return None

    total = ev["total"]
    if total == 16 and up_key == "10":
        return "stand" if true_count >= 0 else "hit"
    if total == 15 and up_key == "10" and true_count >= 4:
        return "stand"
    if total == 10 and up_key == "10" and allow_double and true_count >= 4:
        return "double"
    if total == 12 and up_key == "3" and true_count >= 2:
        return "stand"
    if total == 12 and up_key == "2" and true_count >= 3:
        return "stand"
    if total == 10 and up_key == "A" and allow_double and true_count >= 4:
        return "double"
    if total == 9 and up_key == "2" and allow_double and true_count >= 1:
        return "double"
    if total == 9 and up_key == "7" and allow_double and true_count >= 3:
        return "double"
    if total == 16 and up_key == "9" and true_count >= 5:
        return "stand"
    if total == 13 and up_key == "2" and true_count <= -1:
        return "hit"
    if total == 12 and up_key == "4" and true_count < 0:
        return "hit"
    if total == 12 and up_key == "5" and true_count <= -2:
        return "hit"
    if total == 12 and up_key == "6" and true_count <= -1:
        return "hit"
    if total == 13 and up_key == "3" and true_count <= -2:
        return "hit"
    return None


def choose_bot_action(
    seat: dict,
    dealer_upcard: dict | None,
    rng: random.Random | None = None,
    *,
    true_count: float = 0.0,
) -> str:
    hands = seat.get("hands") or []
    idx = seat.get("activeHandIndex", 0)
    if idx >= len(hands):
        return "stand"
    hand = hands[idx]
    ev = evaluate_hand(hand["cards"], hand["isSplit"])
    if ev["total"] >= 21:
        return "stand"

    allow_double = can_double_hand(seat, hand)
    allow_split = can_split_hand(seat, hand)
    chosen = None

    if seat.get("botStyle") == "bold" and dealer_upcard:
        chosen = _illustrious_18_deviation(
            hand["cards"],
            dealer_upcard,
            true_count,
            allow_double=allow_double,
            allow_split=allow_split,
            bankroll=seat["bankroll"],
            wager=hand["wager"],
        )

    if not chosen:
        rec = get_basic_strategy_recommendation(
            hand["cards"],
            dealer_upcard,
            can_double=allow_double,
            can_split=allow_split,
        )
        chosen = rec["action"] if rec else ("stand" if ev["total"] >= 17 else "hit")

    roll = rng.random() if rng else random.random()
    if (
        seat.get("botStyle") == "cautious"
        and chosen == "double"
        and ev["soft"]
        and ev["total"] >= 18
        and roll < 0.25
    ):
        chosen = "stand"

    if chosen == "split" and not allow_split:
        chosen = (
            ("stand" if ev["total"] >= 18 else "hit")
            if ev["soft"]
            else ("stand" if ev["total"] >= 17 else "hit")
        )
    if chosen == "double" and not allow_double:
        chosen = "stand" if (ev["soft"] and ev["total"] >= 18) else "hit"
    if not ev["soft"] and ev["total"] >= 17 and chosen == "hit":
        chosen = "stand"
    if not ev["soft"] and ev["total"] <= 11 and chosen == "stand":
        chosen = "hit"
    return chosen
