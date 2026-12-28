"""Authoritative server-side Blackjack rules engine (6-deck shoe, H17, 3:2, DAS, max 3 split hands).

Mirrors `web/src/game/engine.ts` while ensuring private information (undealt shoe
cards and the dealer's face-down hole card) is never leaked in client projections.
"""

from __future__ import annotations

import copy
import math
import random
import secrets
import time
import uuid

from .strategy import card_point_value, get_basic_strategy_recommendation

DEFAULT_DECKS = 6
CARDS_PER_DECK = 52
DEFAULT_SHOE_TOTAL = DEFAULT_DECKS * CARDS_PER_DECK  # 312
DEFAULT_CUT_CARD_REMAINING = round(DEFAULT_SHOE_TOTAL * 0.22)  # 69
MIN_BET = 5
MAX_SPLIT_HANDS = 3
CHIP_DENOMINATIONS = (5, 25, 100, 500)
ALLOWED_STARTING_BANKROLLS = (500, 1000, 2500, 5000)

SUITS = ("spades", "hearts", "diamonds", "clubs")
RANKS = ("A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K")
SUIT_SYMBOLS = {
    "spades": "♠",
    "hearts": "♥",
    "diamonds": "♦",
    "clubs": "♣",
}


def next_event_id(prefix: str = "evt") -> str:
    return f"{prefix}-{int(time.time() * 1000):x}-{secrets.token_hex(4)}"


def round_money(amount: float) -> float:
    return round(float(amount) + 1e-12, 2) if amount >= 0 else round(float(amount) - 1e-12, 2)


def to_cents(amount: float) -> int:
    return int(round(float(amount) * 100))


def from_cents(cents: int) -> float:
    return round(cents / 100.0, 2)


def floor_to_min_bet(amount: float) -> int:
    if not math.isfinite(amount) or amount < MIN_BET:
        return 0
    return int(math.floor(amount / MIN_BET) * MIN_BET)


def format_card_short(card: dict) -> str:
    return f"{card['rank']}{SUIT_SYMBOLS[card['suit']]}"


def format_currency(amount: float) -> str:
    abs_val = abs(amount)
    has_cents = abs(abs_val - round(abs_val)) > 0.001
    formatted = f"{abs_val:,.2f}" if has_cents else f"{int(round(abs_val)):,}"
    return f"−${formatted}" if amount < 0 else f"${formatted}"


def format_signed_currency(amount: float) -> str:
    if amount > 0:
        return f"+{format_currency(amount)}"
    if amount < 0:
        return format_currency(amount)
    return "$0"


def create_shoe(
    decks: int = DEFAULT_DECKS,
    shoe_number: int = 1,
    rng: random.Random | None = None,
) -> list[dict]:
    cards: list[dict] = []
    for _ in range(decks):
        for suit in SUITS:
            for rank in RANKS:
                cards.append(
                    {
                        "rank": rank,
                        "suit": suit,
                    }
                )
    if rng is not None:
        rng.shuffle(cards)
    else:
        random.SystemRandom().shuffle(cards)
    for pos, card in enumerate(cards, start=1):
        card["id"] = f"s{shoe_number}-c{pos}"
    return cards


def evaluate_hand(cards: list[dict], is_split: bool = False) -> dict:
    total = 0
    aces_as_eleven = 0
    for card in cards:
        if card["rank"] == "A":
            total += 11
            aces_as_eleven += 1
        else:
            total += card_point_value(card["rank"])
    while total > 21 and aces_as_eleven > 0:
        total -= 10
        aces_as_eleven -= 1

    soft = aces_as_eleven > 0 and total <= 21
    is_bust = total > 21
    is_blackjack = (not is_split) and len(cards) == 2 and total == 21

    if is_blackjack:
        label = "21!"
    elif is_bust:
        label = f"Bust ({total})"
    elif total == 21:
        label = "21"
    elif soft:
        label = f"Soft {total}"
    else:
        label = str(total)

    return {
        "total": total,
        "soft": soft,
        "isBlackjack": is_blackjack,
        "isBust": is_bust,
        "label": label,
    }


def get_dealer_upcard(dealer: dict) -> dict | None:
    cards = dealer.get("cards") or []
    if not cards:
        return None
    if len(cards) >= 2:
        return cards[1]
    return None if cards[0].get("faceDown") else cards[0]


def dealer_should_hit(cards: list[dict]) -> bool:
    """Dealer H17 rule: hits on 16 or less AND hits on Soft 17; stands on Hard 17+."""
    ev = evaluate_hand(cards, False)
    if ev["isBust"]:
        return False
    if ev["total"] < 17:
        return True
    if ev["total"] == 17 and ev["soft"]:
        return True
    return False


def can_double_hand(seat: dict, hand: dict) -> bool:
    return (
        hand["status"] == "active"
        and len(hand["cards"]) == 2
        and seat["bankroll"] >= hand["wager"]
    )


def can_split_hand(seat: dict, hand: dict) -> bool:
    return (
        hand["status"] == "active"
        and len(hand["cards"]) == 2
        and len(seat["hands"]) < MAX_SPLIT_HANDS
        and seat["bankroll"] >= hand["wager"]
        and card_point_value(hand["cards"][0]["rank"])
        == card_point_value(hand["cards"][1]["rank"])
    )


def insurance_cost_for_wager(wager: float) -> float:
    return round_money(wager / 2)


def can_take_insurance(seat: dict, state: dict) -> bool:
    if state["phase"] != "insurance":
        return False
    if seat.get("insuranceDecided") or not seat.get("hands"):
        return False
    max_ins = insurance_cost_for_wager(seat["hands"][0]["wager"])
    return max_ins >= 1 and seat["bankroll"] >= max_ins


def draw_from_shoe(state: dict, rng: random.Random | None = None) -> dict:
    shoe = list(state["shoe"])
    shoe_number = state["shoeNumber"]
    shoe_id = state["shoeId"]
    if not shoe:
        shoe_number += 1
        shoe_id = uuid.uuid4().hex[:16]
        shoe = create_shoe(state["decks"], shoe_number, rng)
    card = shoe.pop(0)
    needs_shuffle = bool(state["needsShuffle"]) or len(shoe) <= state["cutCardRemaining"]
    return {
        "card": card,
        "shoe": shoe,
        "shoeNumber": shoe_number,
        "shoeId": shoe_id,
        "needsShuffle": needs_shuffle,
    }


def settle_hand_against_dealer(hand: dict, dealer_eval: dict) -> dict:
    player_eval = evaluate_hand(hand["cards"], hand["isSplit"])
    wager = hand["wager"]

    if player_eval["isBust"]:
        return {"outcome": "bust", "payout": 0.0, "net": round_money(-wager)}

    if player_eval["isBlackjack"] and not dealer_eval["isBlackjack"]:
        win_amount = round_money(wager * 1.5)
        return {
            "outcome": "blackjack",
            "payout": round_money(wager + win_amount),
            "net": win_amount,
        }

    if dealer_eval["isBlackjack"] and not player_eval["isBlackjack"]:
        return {"outcome": "loss", "payout": 0.0, "net": round_money(-wager)}

    if player_eval["isBlackjack"] and dealer_eval["isBlackjack"]:
        return {"outcome": "push", "payout": round_money(wager), "net": 0.0}

    if dealer_eval["isBust"] or player_eval["total"] > dealer_eval["total"]:
        return {"outcome": "win", "payout": round_money(wager * 2), "net": round_money(wager)}

    if player_eval["total"] == dealer_eval["total"]:
        return {"outcome": "push", "payout": round_money(wager), "net": 0.0}

    return {"outcome": "loss", "payout": 0.0, "net": round_money(-wager)}


def summarize_seat_settlement(seat: dict, dealer_cards: list[dict]) -> dict | None:
    hands = seat.get("hands") or []
    if not hands:
        return None
    dealer_eval = evaluate_hand(dealer_cards, False)
    total_bet = round_money(sum(h["wager"] for h in hands))
    hand_net = round_money(sum(h.get("net", 0.0) for h in hands))
    ins_bet = seat.get("insuranceBet", 0)
    if ins_bet > 0:
        insurance_net = round_money(ins_bet * 2 if dealer_eval["isBlackjack"] else -ins_bet)
    else:
        insurance_net = 0.0
    total_net = round_money(hand_net + insurance_net)

    any_natural = any(h.get("outcome") == "blackjack" for h in hands)
    all_busted = all(h.get("outcome") == "bust" for h in hands)
    is_even_money = (
        ins_bet > 0
        and len(hands) == 1
        and evaluate_hand(hands[0]["cards"], hands[0]["isSplit"])["isBlackjack"]
    )
    insurance_saved = ins_bet > 0 and dealer_eval["isBlackjack"] and abs(total_net) < 0.001

    if any_natural and total_net > 0 and not is_even_money:
        status = "blackjack"
    elif total_net > 0:
        status = "win"
    elif total_net < 0:
        status = "loss"
    else:
        status = "push"

    tone = {
        "blackjack": "gold",
        "win": "success",
        "loss": "danger",
        "push": "muted",
    }[status]

    if is_even_money:
        short_label = "Even Money"
        outcome_label = "Even Money"
        headline = f"Even Money paid 1:1 ({format_signed_currency(total_net)})"
        solo_headline = "Even Money!"
    elif status == "blackjack":
        short_label = "3:2"
        outcome_label = "Natural 21"
        headline = f"Blackjack! Paid 3:2 ({format_signed_currency(total_net)})"
        solo_headline = "Blackjack!"
    elif insurance_saved:
        short_label = "Insured"
        outcome_label = "Insured"
        headline = "Dealer Blackjack — Insurance saved the hand ($0)"
        solo_headline = "Insurance saved the hand"
    elif dealer_eval["isBlackjack"] and total_net < 0:
        short_label = ""
        outcome_label = "Loss"
        headline = f"Dealer Blackjack ({format_signed_currency(total_net)})"
        solo_headline = "Dealer Blackjack"
    elif status == "win":
        short_label = "Win"
        outcome_label = "Win"
        headline = (
            f"Dealer busts! You win {format_signed_currency(total_net)}"
            if dealer_eval["isBust"]
            else f"You win {format_signed_currency(total_net)}"
        )
        solo_headline = "Dealer busts — You win!" if dealer_eval["isBust"] else "You win!"
    elif status == "push":
        short_label = "Push"
        outcome_label = "Push"
        headline = "Push — wager returned"
        solo_headline = "Push"
    else:
        short_label = ""
        outcome_label = "Bust" if all_busted else "Loss"
        headline = (
            f"Busted ({format_signed_currency(total_net)})"
            if all_busted
            else f"Dealer wins ({format_signed_currency(total_net)})"
        )
        solo_headline = "Bust" if all_busted else "Dealer wins"

    return {
        "totalBet": total_bet,
        "handNet": hand_net,
        "insuranceNet": insurance_net,
        "totalNet": total_net,
        "status": status,
        "tone": tone,
        "shortLabel": short_label,
        "outcomeLabel": outcome_label,
        "headline": headline,
        "soloHeadline": solo_headline,
        "isEvenMoney": is_even_money,
        "insuranceSaved": insurance_saved,
    }


def make_seat(
    *,
    seat_id: str,
    actor_key: str,
    user_id: int | None,
    guest_key: str | None,
    display_name: str,
    icon_key: str,
    is_bot: bool,
    bankroll: float,
    bot_style: str | None = None,
    utc_offset_minutes: int = 0,
    card_back: str = "midnight-espresso",
) -> dict:
    clean_display = (display_name or "Guest").strip()[:24] or "Guest"
    if is_bot or bankroll < MIN_BET:
        default_bet = 0
    else:
        default_bet = floor_to_min_bet(min(50, bankroll))
    now = time.time()
    seat = {
        "id": seat_id,
        "actorKey": actor_key,
        "userId": user_id,
        "guestKey": guest_key,
        "name": "".join(clean_display.lower().split()) or "player",
        "displayName": clean_display,
        "iconKey": icon_key or ("robot" if is_bot else "user"),
        "cardBack": card_back or "midnight-espresso",
        "isBot": is_bot,
        "left": False,
        "waitingForNextRound": False,
        "bankroll": round_money(bankroll),
        "startingBankroll": round_money(bankroll),
        "bet": default_bet,
        "lastBet": default_bet or 50,
        "betLocked": False,
        "insuranceBet": 0,
        "insuranceDecided": False,
        "hands": [],
        "activeHandIndex": 0,
        "history": [],
        "utcOffsetMinutes": utc_offset_minutes,
        "lastSeen": now,
        "reboughtThisRound": False,
        "strategyStats": {
            "decisions": 0,
            "optimal": 0,
            "currentStreak": 0,
            "bestStreak": 0,
            "roundDecisions": 0,
            "roundOptimal": 0,
            "roundBestStreak": 0,
            "lastFeedback": None,
        },
        "streaks": {
            "wins": 0,
            "blackjacks": 0,
            "pushes": 0,
        },
        "roundFlags": {},
    }
    if bot_style:
        seat["botStyle"] = bot_style
    return seat


def create_initial_room(
    *,
    code: str,
    mode: str,
    capacity: int,
    starting_bankroll: float,
    host_actor_key: str,
    seats: list[dict],
    status: str = "playing",
    decks: int = DEFAULT_DECKS,
    rng: random.Random | None = None,
) -> dict:
    shoe_total = decks * CARDS_PER_DECK
    cut_card_remaining = round(shoe_total * 0.22)
    shoe = create_shoe(decks, 1, rng)
    now = time.time()
    return {
        "id": f"{mode}-{code}",
        "code": code,
        "mode": mode,  # "solo" | "online"
        "roomCode": code if mode == "online" else None,
        "status": status,  # "lobby" | "playing" | "closed"
        "capacity": capacity,
        "botCount": sum(1 for s in seats if s.get("isBot")),
        "startingBankroll": round_money(starting_bankroll),
        "hostActorKey": host_actor_key,
        "fillBots": False,
        "closed": False,
        "closedReason": None,
        "createdAt": now,
        "revision": 1,
        "phase": "lobby" if status == "lobby" else "betting",
        "decks": decks,
        "shoe": shoe,
        "shoeTotal": shoe_total,
        "shoeNumber": 1,
        "shoeId": uuid.uuid4().hex[:16],
        "cutCardRemaining": cut_card_remaining,
        "needsShuffle": False,
        "roundNumber": 0,
        "roundStartedAt": None,
        "roundFreshShuffle": False,
        "dealer": {"cards": [], "holeRevealed": False},
        "seats": seats,
        "activeSeatIndex": 0,
        "dealingStep": 0,
        "dealQueue": [],
        "statusMessage": "Place your wager to begin",
        "lastEvent": None,
        "previousRound": None,
        "bettingViewSeatIds": [],
        "next": None,
        "removed": {},
        "recordedRounds": [],
    }


def begin_deal_round(state: dict, rng: random.Random | None = None) -> dict:
    betting_seats = [s for s in state["seats"] if s["bet"] >= MIN_BET and s["bankroll"] >= MIN_BET]
    if not betting_seats:
        return state

    shoe = list(state["shoe"])
    shoe_number = state["shoeNumber"]
    shoe_id = state["shoeId"]
    needs_shuffle = bool(state["needsShuffle"])
    shuffle_event = None
    fresh_shuffle_triggered = False

    if needs_shuffle or len(shoe) < max(24, len(betting_seats) * 6 + 6):
        shoe_number += 1
        shoe_id = uuid.uuid4().hex[:16]
        shoe = create_shoe(state["decks"], shoe_number, rng)
        needs_shuffle = False
        fresh_shuffle_triggered = True
        shuffle_event = {
            "id": next_event_id("shuffle"),
            "kind": "shuffle",
            "label": f"Fresh {state['decks']}-deck shoe shuffled",
            "timestamp": int(time.time() * 1000),
        }

    next_round_number = state["roundNumber"] + 1
    seats: list[dict] = []
    for seat in state["seats"]:
        s = copy.deepcopy(seat)
        s["waitingForNextRound"] = False
        wager = (
            0
            if s.get("left")
            else floor_to_min_bet(min(s["bet"], s["bankroll"]))
        )
        s["roundFlags"] = {
            "stoodOn12To16": False,
            "stoodOn12": False,
            "softDouble": False,
            "doubleAfterSplit": False,
            "doubleOn10Or11": False,
            "freshShuffle": fresh_shuffle_triggered,
        }
        strat = s.setdefault(
            "strategyStats",
            {
                "decisions": 0,
                "optimal": 0,
                "currentStreak": 0,
                "bestStreak": 0,
                "roundDecisions": 0,
                "roundOptimal": 0,
                "roundBestStreak": 0,
                "lastFeedback": None,
            },
        )
        strat["roundDecisions"] = 0
        strat["roundOptimal"] = 0
        strat["roundBestStreak"] = 0
        if wager < MIN_BET:
            s["bet"] = 0
            s["betLocked"] = False
            s["insuranceBet"] = 0
            s["insuranceDecided"] = True
            s["hands"] = []
            s["activeHandIndex"] = 0
        else:
            s["bankroll"] = round_money(s["bankroll"] - wager)
            s["bet"] = wager
            s["lastBet"] = wager
            s["betLocked"] = True
            s["insuranceBet"] = 0
            s["insuranceDecided"] = False
            s["hands"] = [
                {
                    "id": f"r{next_round_number}-{s['id']}-h1",
                    "cards": [],
                    "wager": wager,
                    "status": "active",
                    "isSplit": False,
                    "isDoubled": False,
                    "doubledSoft": False,
                    "doubledOn10Or11": False,
                }
            ]
            s["activeHandIndex"] = 0
        seats.append(s)

    deal_queue: list[dict] = []
    for deal_pass in range(2):
        for s in seats:
            if s["hands"]:
                deal_queue.append({"target": "seat", "seatId": s["id"]})
        deal_queue.append({"target": "dealer", "faceDown": deal_pass == 0})

    out = dict(state)
    out["revision"] = state["revision"] + 1
    out["phase"] = "dealing"
    out["shoe"] = shoe
    out["shoeNumber"] = shoe_number
    out["shoeId"] = shoe_id
    out["needsShuffle"] = needs_shuffle
    out["roundNumber"] = next_round_number
    out["roundStartedAt"] = time.time()
    out["roundFreshShuffle"] = fresh_shuffle_triggered
    out["dealer"] = {"cards": [], "holeRevealed": False}
    out["seats"] = seats
    out["activeSeatIndex"] = 0
    out["dealingStep"] = 0
    out["dealQueue"] = deal_queue
    out["statusMessage"] = (
        f"Shuffling fresh {state['decks']}-deck shoe…"
        if shuffle_event
        else "Dealing cards…"
    )
    out["lastEvent"] = shuffle_event
    out["previousRound"] = None
    out["bettingViewSeatIds"] = []
    return out


def advance_deal_step(state: dict, rng: random.Random | None = None) -> dict:
    if state["phase"] != "dealing":
        return state

    step_index = state["dealingStep"]
    queue = state["dealQueue"]
    if step_index >= len(queue):
        return finish_initial_deal(state)

    step = queue[step_index]
    drawn = draw_from_shoe(state, rng)
    dealer = copy.deepcopy(state["dealer"])
    seats = copy.deepcopy(state["seats"])

    if step["target"] == "dealer":
        dealt_card = dict(drawn["card"])
        dealt_card["faceDown"] = bool(step.get("faceDown"))
        dealer["cards"].append(dealt_card)
        event = {
            "id": next_event_id("deal"),
            "kind": "deal_card",
            "seatId": "dealer",
            "cardId": dealt_card["id"],
            "card": dealt_card,
            "faceDown": bool(step.get("faceDown")),
            "timestamp": int(time.time() * 1000),
        }
    else:
        target_hand_id = None
        for seat in seats:
            if seat["id"] == step["seatId"] and seat["hands"]:
                target_hand_id = seat["hands"][0]["id"]
                seat["hands"][0]["cards"].append(drawn["card"])
                break
        event = {
            "id": next_event_id("deal"),
            "kind": "deal_card",
            "seatId": step["seatId"],
            "handId": target_hand_id,
            "cardId": drawn["card"]["id"],
            "card": drawn["card"],
            "faceDown": False,
            "timestamp": int(time.time() * 1000),
        }

    out = dict(state)
    out["revision"] = state["revision"] + 1
    out["shoe"] = drawn["shoe"]
    out["shoeNumber"] = drawn["shoeNumber"]
    out["shoeId"] = drawn["shoeId"]
    out["needsShuffle"] = drawn["needsShuffle"]
    out["dealer"] = dealer
    out["seats"] = seats
    out["dealingStep"] = step_index + 1
    out["lastEvent"] = event
    return out


def finish_initial_deal(state: dict) -> dict:
    seats = copy.deepcopy(state["seats"])
    for seat in seats:
        if not seat["hands"]:
            continue
        hand = seat["hands"][0]
        ev = evaluate_hand(hand["cards"], False)
        if ev["isBlackjack"]:
            hand["status"] = "blackjack"

    dealer_upcard = get_dealer_upcard(state["dealer"])
    dealer_eval = evaluate_hand(state["dealer"]["cards"], False)

    if dealer_upcard and dealer_upcard["rank"] == "A":
        any_human_can_insure = any(
            not s["isBot"]
            and not s.get("left")
            and s["hands"]
            and insurance_cost_for_wager(s["hands"][0]["wager"]) >= 1
            and s["bankroll"] >= insurance_cost_for_wager(s["hands"][0]["wager"])
            for s in seats
        )
        if any_human_can_insure:
            for s in seats:
                can_ins = (
                    not s["isBot"]
                    and not s.get("left")
                    and bool(s["hands"])
                    and insurance_cost_for_wager(s["hands"][0]["wager"]) >= 1
                    and s["bankroll"] >= insurance_cost_for_wager(s["hands"][0]["wager"])
                )
                if not can_ins:
                    s["insuranceDecided"] = True
            out = dict(state)
            out["revision"] = state["revision"] + 1
            out["phase"] = "insurance"
            out["seats"] = seats
            out["statusMessage"] = "Dealer shows Ace — Insurance pays 2:1"
            return out

    temp = dict(state)
    temp["seats"] = seats
    return _resolve_dealer_peek_or_begin_turns(temp, dealer_eval["isBlackjack"])


def resolve_insurance_decision(state: dict, seat_id: str, take: bool) -> dict:
    if state["phase"] != "insurance":
        return state

    seats = copy.deepcopy(state["seats"])
    changed = False
    placed = False
    for seat in seats:
        if seat["id"] != seat_id or seat.get("insuranceDecided") or not seat["hands"]:
            continue
        max_ins = insurance_cost_for_wager(seat["hands"][0]["wager"])
        if take and max_ins >= 1 and seat["bankroll"] >= max_ins:
            seat["bankroll"] = round_money(seat["bankroll"] - max_ins)
            seat["insuranceBet"] = max_ins
            seat["insuranceDecided"] = True
            placed = True
        else:
            seat["insuranceBet"] = 0
            seat["insuranceDecided"] = True
        changed = True
        break

    if not changed:
        return state

    next_state = dict(state)
    next_state["revision"] = state["revision"] + 1
    next_state["seats"] = seats
    next_state["lastEvent"] = {
        "id": next_event_id("ins"),
        "kind": "insurance",
        "seatId": seat_id,
        "label": "Insurance placed" if placed else "Insurance declined",
        "timestamp": int(time.time() * 1000),
    }

    all_decided = all(not s["hands"] or s.get("insuranceDecided") for s in seats)
    if not all_decided:
        return next_state

    dealer_eval = evaluate_hand(next_state["dealer"]["cards"], False)
    return _resolve_dealer_peek_or_begin_turns(next_state, dealer_eval["isBlackjack"])


def _resolve_dealer_peek_or_begin_turns(state: dict, dealer_has_blackjack: bool) -> dict:
    seats = copy.deepcopy(state["seats"])
    for seat in seats:
        ins_bet = seat.get("insuranceBet", 0)
        if ins_bet > 0 and dealer_has_blackjack:
            seat["bankroll"] = round_money(seat["bankroll"] + ins_bet * 3)

    if dealer_has_blackjack:
        out = dict(state)
        out["revision"] = state["revision"] + 1
        out["phase"] = "dealer_turn"
        out["seats"] = seats
        out["statusMessage"] = "Dealer reveals Blackjack…"
        return out

    any_ins_lost = any(s.get("insuranceBet", 0) > 0 for s in seats)
    ins_lost_event = (
        {
            "id": next_event_id("ins-lost"),
            "kind": "insurance_lost",
            "label": "Dealer does not have Blackjack — insurance collected",
            "timestamp": int(time.time() * 1000),
        }
        if any_ins_lost
        else state["lastEvent"]
    )

    first_active = _find_next_active(seats, 0, 0)
    if first_active is None:
        temp = dict(state)
        temp["seats"] = seats
        temp["lastEvent"] = ins_lost_event
        return start_dealer_turn(temp)

    seat_idx, hand_idx = first_active
    seats[seat_idx]["activeHandIndex"] = hand_idx
    actor = seats[seat_idx]
    out = dict(state)
    out["revision"] = state["revision"] + 1
    out["phase"] = "player_turn"
    out["seats"] = seats
    out["activeSeatIndex"] = seat_idx
    out["statusMessage"] = f"{actor['displayName']}'s turn" if actor["isBot"] else "Your turn"
    out["lastEvent"] = ins_lost_event
    return out


def _find_next_active(
    seats: list[dict], start_seat: int, start_hand: int
) -> tuple[int, int] | None:
    for s_idx in range(start_seat, len(seats)):
        hands = seats[s_idx]["hands"]
        h_start = start_hand if s_idx == start_seat else 0
        for h_idx in range(h_start, len(hands)):
            if hands[h_idx]["status"] == "active":
                return (s_idx, h_idx)
    return None


def _advance_turn_or_dealer(state: dict) -> dict:
    current_seat = state["seats"][state["activeSeatIndex"]]
    next_pos = _find_next_active(
        state["seats"],
        state["activeSeatIndex"],
        current_seat["activeHandIndex"] if current_seat else 0,
    )
    if next_pos is None:
        return start_dealer_turn(state)

    seat_idx, hand_idx = next_pos
    seats = copy.deepcopy(state["seats"])
    seats[seat_idx]["activeHandIndex"] = hand_idx
    actor = seats[seat_idx]
    multi_hand = len(actor["hands"]) > 1
    out = dict(state)
    out["phase"] = "player_turn"
    out["seats"] = seats
    out["activeSeatIndex"] = seat_idx
    out["statusMessage"] = (
        f"{actor['displayName']}'s turn"
        if actor["isBot"]
        else (
            f"Your turn — Hand {hand_idx + 1} of {len(actor['hands'])}"
            if multi_hand
            else "Your turn"
        )
    )
    return out


def _record_human_strategy(state: dict, seat_id: str, action: str) -> dict:
    if state["phase"] != "player_turn":
        return state
    seat = state["seats"][state["activeSeatIndex"]]
    if not seat or seat["id"] != seat_id or seat["isBot"]:
        return state
    hand = seat["hands"][seat["activeHandIndex"]]
    if not hand or hand["status"] != "active":
        return state

    rec = get_basic_strategy_recommendation(
        hand["cards"],
        get_dealer_upcard(state["dealer"]),
        can_double=can_double_hand(seat, hand),
        can_split=can_split_hand(seat, hand),
    )
    if not rec:
        return state

    correct = rec["action"] == action
    seats = copy.deepcopy(state["seats"])
    strat = seats[state["activeSeatIndex"]].setdefault(
        "strategyStats",
        {
            "decisions": 0,
            "optimal": 0,
            "currentStreak": 0,
            "bestStreak": 0,
            "roundDecisions": 0,
            "roundOptimal": 0,
            "roundBestStreak": 0,
            "lastFeedback": None,
        },
    )
    next_streak = strat["currentStreak"] + 1 if correct else 0
    strat["decisions"] += 1
    strat["optimal"] += 1 if correct else 0
    strat["currentStreak"] = next_streak
    strat["bestStreak"] = max(strat["bestStreak"], next_streak)
    strat["roundDecisions"] = strat.get("roundDecisions", 0) + 1
    strat["roundOptimal"] = strat.get("roundOptimal", 0) + (1 if correct else 0)
    strat["roundBestStreak"] = max(strat.get("roundBestStreak", 0), next_streak)
    strat["lastFeedback"] = {
        "correct": correct,
        "chosen": action,
        "recommended": rec["action"],
        "explanation": rec["tip"],
    }
    out = dict(state)
    out["seats"] = seats
    return out


def apply_hit(
    state: dict, seat_id: str, rng: random.Random | None = None, *, track_strategy: bool = True
) -> dict:
    if state["phase"] != "player_turn":
        return state
    seat = state["seats"][state["activeSeatIndex"]]
    if not seat or seat["id"] != seat_id:
        return state
    hand = seat["hands"][seat["activeHandIndex"]]
    if not hand or hand["status"] != "active":
        return state

    working = _record_human_strategy(state, seat_id, "hit") if track_strategy else state
    drawn = draw_from_shoe(working, rng)
    seats = copy.deepcopy(working["seats"])
    target_seat = seats[working["activeSeatIndex"]]
    target_hand = target_seat["hands"][target_seat["activeHandIndex"]]
    target_hand["cards"].append(drawn["card"])
    ev = evaluate_hand(target_hand["cards"], target_hand["isSplit"])
    next_status = "busted" if ev["isBust"] else ("stood" if ev["total"] == 21 else "active")
    target_hand["status"] = next_status

    updated = dict(working)
    updated["revision"] = working["revision"] + 1
    updated["shoe"] = drawn["shoe"]
    updated["shoeNumber"] = drawn["shoeNumber"]
    updated["shoeId"] = drawn["shoeId"]
    updated["needsShuffle"] = drawn["needsShuffle"]
    updated["seats"] = seats
    updated["lastEvent"] = {
        "id": next_event_id("hit"),
        "kind": "bust" if ev["isBust"] else "hit_card",
        "action": "hit",
        "seatId": seat_id,
        "handId": target_hand["id"],
        "cardId": drawn["card"]["id"],
        "card": drawn["card"],
        "faceDown": False,
        "label": "Bust" if ev["isBust"] else ev["label"],
        "timestamp": int(time.time() * 1000),
    }

    if next_status != "active":
        return _advance_turn_or_dealer(updated)
    return updated


def apply_stand(state: dict, seat_id: str, *, track_strategy: bool = True) -> dict:
    if state["phase"] != "player_turn":
        return state
    seat = state["seats"][state["activeSeatIndex"]]
    if not seat or seat["id"] != seat_id:
        return state
    hand = seat["hands"][seat["activeHandIndex"]]
    if not hand or hand["status"] != "active":
        return state

    working = _record_human_strategy(state, seat_id, "stand") if track_strategy else state
    seats = copy.deepcopy(working["seats"])
    target_seat = seats[working["activeSeatIndex"]]
    target_hand = target_seat["hands"][target_seat["activeHandIndex"]]
    ev = evaluate_hand(target_hand["cards"], target_hand["isSplit"])
    target_hand["status"] = "stood"
    flags = target_seat.setdefault("roundFlags", {})
    if 12 <= ev["total"] <= 16:
        flags["stoodOn12To16"] = True
    if ev["total"] == 12:
        flags["stoodOn12"] = True

    updated = dict(working)
    updated["revision"] = working["revision"] + 1
    updated["seats"] = seats
    updated["lastEvent"] = {
        "id": next_event_id("stand"),
        "kind": "stand",
        "action": "stand",
        "seatId": seat_id,
        "handId": target_hand["id"],
        "label": "Stand",
        "timestamp": int(time.time() * 1000),
    }
    return _advance_turn_or_dealer(updated)


def apply_double(
    state: dict, seat_id: str, rng: random.Random | None = None, *, track_strategy: bool = True
) -> dict:
    if state["phase"] != "player_turn":
        return state
    seat = state["seats"][state["activeSeatIndex"]]
    if not seat or seat["id"] != seat_id:
        return state
    hand = seat["hands"][seat["activeHandIndex"]]
    if not hand or not can_double_hand(seat, hand):
        return state

    working = _record_human_strategy(state, seat_id, "double") if track_strategy else state
    drawn = draw_from_shoe(working, rng)
    seats = copy.deepcopy(working["seats"])
    target_seat = seats[working["activeSeatIndex"]]
    target_hand = target_seat["hands"][target_seat["activeHandIndex"]]
    pre_eval = evaluate_hand(target_hand["cards"], target_hand["isSplit"])

    wager = target_hand["wager"]
    target_seat["bankroll"] = round_money(target_seat["bankroll"] - wager)
    target_hand["cards"].append(drawn["card"])
    target_hand["wager"] = round_money(wager * 2)
    target_hand["isDoubled"] = True
    target_hand["doubledSoft"] = bool(pre_eval["soft"])
    target_hand["doubledOn10Or11"] = pre_eval["total"] in (10, 11)

    post_eval = evaluate_hand(target_hand["cards"], target_hand["isSplit"])
    target_hand["status"] = "busted" if post_eval["isBust"] else "doubled"

    updated = dict(working)
    updated["revision"] = working["revision"] + 1
    updated["shoe"] = drawn["shoe"]
    updated["shoeNumber"] = drawn["shoeNumber"]
    updated["shoeId"] = drawn["shoeId"]
    updated["needsShuffle"] = drawn["needsShuffle"]
    updated["seats"] = seats
    updated["lastEvent"] = {
        "id": next_event_id("double"),
        "kind": "bust" if post_eval["isBust"] else "hit_card",
        "action": "double",
        "seatId": seat_id,
        "handId": target_hand["id"],
        "cardId": drawn["card"]["id"],
        "card": drawn["card"],
        "faceDown": False,
        "label": "Doubled",
        "timestamp": int(time.time() * 1000),
    }
    return _advance_turn_or_dealer(updated)


def apply_split(
    state: dict, seat_id: str, rng: random.Random | None = None, *, track_strategy: bool = True
) -> dict:
    if state["phase"] != "player_turn":
        return state
    seat = state["seats"][state["activeSeatIndex"]]
    if not seat or seat["id"] != seat_id:
        return state
    hand = seat["hands"][seat["activeHandIndex"]]
    if not hand or not can_split_hand(seat, hand):
        return state

    working = _record_human_strategy(state, seat_id, "split") if track_strategy else state
    first_card, second_card = hand["cards"][0], hand["cards"][1]
    split_aces = first_card["rank"] == "A" and second_card["rank"] == "A"

    draw1 = draw_from_shoe(working, rng)
    temp = dict(working)
    temp["shoe"] = draw1["shoe"]
    temp["shoeNumber"] = draw1["shoeNumber"]
    temp["shoeId"] = draw1["shoeId"]
    temp["needsShuffle"] = draw1["needsShuffle"]
    draw2 = draw_from_shoe(temp, rng)

    hand1_cards = [first_card, draw1["card"]]
    hand2_cards = [second_card, draw2["card"]]
    ev1 = evaluate_hand(hand1_cards, True)
    ev2 = evaluate_hand(hand2_cards, True)

    hand1 = {
        "id": f"{hand['id']}-a",
        "cards": hand1_cards,
        "wager": hand["wager"],
        "status": "stood" if (split_aces or ev1["total"] == 21) else "active",
        "isSplit": True,
        "isDoubled": False,
        "splitAces": split_aces,
        "doubledSoft": False,
        "doubledOn10Or11": False,
    }
    hand2 = {
        "id": f"{hand['id']}-b",
        "cards": hand2_cards,
        "wager": hand["wager"],
        "status": "stood" if (split_aces or ev2["total"] == 21) else "active",
        "isSplit": True,
        "isDoubled": False,
        "splitAces": split_aces,
        "doubledSoft": False,
        "doubledOn10Or11": False,
    }

    seats = copy.deepcopy(working["seats"])
    target_seat = seats[working["activeSeatIndex"]]
    idx = target_seat["activeHandIndex"]
    target_seat["hands"][idx : idx + 1] = [hand1, hand2]
    target_seat["bankroll"] = round_money(target_seat["bankroll"] - hand["wager"])

    updated = dict(working)
    updated["revision"] = working["revision"] + 1
    updated["shoe"] = draw2["shoe"]
    updated["shoeNumber"] = draw2["shoeNumber"]
    updated["shoeId"] = draw2["shoeId"]
    updated["needsShuffle"] = draw2["needsShuffle"]
    updated["seats"] = seats
    updated["lastEvent"] = {
        "id": next_event_id("split"),
        "kind": "split",
        "action": "split",
        "seatId": seat_id,
        "handId": hand1["id"],
        "cardId": draw1["card"]["id"],
        "card": draw1["card"],
        "cards": [
            {
                "cardId": draw1["card"]["id"],
                "card": draw1["card"],
                "handId": hand1["id"],
                "faceDown": False,
            },
            {
                "cardId": draw2["card"]["id"],
                "card": draw2["card"],
                "handId": hand2["id"],
                "faceDown": False,
            },
        ],
        "timestamp": int(time.time() * 1000),
    }
    return _advance_turn_or_dealer(updated)


def start_dealer_turn(state: dict) -> dict:
    out = dict(state)
    out["revision"] = state["revision"] + 1
    out["phase"] = "dealer_turn"
    out["statusMessage"] = "Dealer reveals hole card…"
    return out


def advance_dealer_step(state: dict, rng: random.Random | None = None) -> dict:
    if state["phase"] != "dealer_turn":
        return state

    if not state["dealer"]["holeRevealed"]:
        cards = [{**c, "faceDown": False} for c in state["dealer"]["cards"]]
        ev = evaluate_hand(cards, False)
        out = dict(state)
        out["revision"] = state["revision"] + 1
        out["dealer"] = {"cards": cards, "holeRevealed": True}
        out["statusMessage"] = f"Dealer reveals {ev['label']}"
        out["lastEvent"] = {
            "id": next_event_id("dflip"),
            "kind": "dealer_flip",
            "seatId": "dealer",
            "cardId": cards[0]["id"] if cards else None,
            "card": cards[0] if cards else None,
            "timestamp": int(time.time() * 1000),
        }
        return out

    any_live_hand = any(
        h["status"] not in ("busted", "blackjack")
        for s in state["seats"]
        for h in s["hands"]
    )
    if any_live_hand and dealer_should_hit(state["dealer"]["cards"]):
        drawn = draw_from_shoe(state, rng)
        next_card = {**drawn["card"], "faceDown": False}
        next_cards = [*state["dealer"]["cards"], next_card]
        ev = evaluate_hand(next_cards, False)
        out = dict(state)
        out["revision"] = state["revision"] + 1
        out["shoe"] = drawn["shoe"]
        out["shoeNumber"] = drawn["shoeNumber"]
        out["shoeId"] = drawn["shoeId"]
        out["needsShuffle"] = drawn["needsShuffle"]
        out["dealer"] = {**state["dealer"], "cards": next_cards}
        out["statusMessage"] = (
            f"Dealer busts with {ev['total']}!"
            if ev["isBust"]
            else f"Dealer draws to {ev['label']}"
        )
        out["lastEvent"] = {
            "id": next_event_id("dhit"),
            "kind": "dealer_hit",
            "seatId": "dealer",
            "cardId": drawn["card"]["id"],
            "card": next_card,
            "faceDown": False,
            "timestamp": int(time.time() * 1000),
        }
        return out

    return settle_table_round(state)


def settle_table_round(state: dict) -> dict:
    dealer_cards = [{**c, "faceDown": False} for c in state["dealer"]["cards"]]
    dealer_eval = evaluate_hand(dealer_cards, False)
    dealer_text = (
        f"{' '.join(format_card_short(c) for c in dealer_cards)} · "
        f"{'Bust' if dealer_eval['isBust'] else dealer_eval['total']}"
    )

    seats: list[dict] = []
    for raw_seat in state["seats"]:
        seat = copy.deepcopy(raw_seat)
        seat["betLocked"] = False
        seat["waitingForNextRound"] = False
        if not seat["hands"]:
            seats.append(seat)
            continue

        bankroll_gain = 0.0
        for hand in seat["hands"]:
            res = settle_hand_against_dealer(hand, dealer_eval)
            bankroll_gain += res["payout"]
            hand["outcome"] = res["outcome"]
            hand["payout"] = res["payout"]
            hand["net"] = res["net"]

        seat["bankroll"] = round_money(seat["bankroll"] + bankroll_gain)
        summary = summarize_seat_settlement(seat, dealer_cards)
        if not summary:
            seats.append(seat)
            continue

        streaks = seat.setdefault("streaks", {"wins": 0, "blackjacks": 0, "pushes": 0})
        if summary["totalNet"] > 0:
            streaks["wins"] = streaks.get("wins", 0) + 1
        else:
            streaks["wins"] = 0

        if any(h.get("outcome") == "blackjack" for h in seat["hands"]):
            streaks["blackjacks"] = streaks.get("blackjacks", 0) + 1
        else:
            streaks["blackjacks"] = 0

        if summary["status"] == "push":
            streaks["pushes"] = streaks.get("pushes", 0) + 1
        else:
            streaks["pushes"] = 0

        hands = seat["hands"]
        if len(hands) > 1:
            totals = []
            for h in hands:
                ev = evaluate_hand(h["cards"], h["isSplit"])
                totals.append("Bust" if ev["isBust"] else str(ev["total"]))
            your_cards = f"{' · '.join(totals)} (Split)"
        else:
            ev0 = evaluate_hand(hands[0]["cards"], False)
            your_cards = (
                f"{' '.join(format_card_short(c) for c in hands[0]['cards'])} · "
                f"{'Bust' if ev0['isBust'] else ev0['total']}"
            )

        any_doubled = any(h["isDoubled"] for h in hands)
        if len(hands) > 1:
            bet_note = f"{len(hands)} Hands"
        elif any_doubled:
            bet_note = "Doubled"
        elif seat.get("insuranceBet", 0) > 0:
            bet_note = f"+{format_currency(seat['insuranceBet'])} Ins."
        else:
            bet_note = None

        entry = {
            "id": f"hist-{state['roundNumber']}-{seat['id']}-{int(time.time() * 1000)}",
            "handNumber": state["roundNumber"],
            "status": summary["status"],
            "yourCards": your_cards,
            "dealerCards": dealer_text,
            "bet": summary["totalBet"],
            "net": summary["totalNet"],
            "outcomeLabel": summary["outcomeLabel"],
        }
        if bet_note:
            entry["betNote"] = bet_note

        seat["history"] = [entry, *(seat.get("history") or [])][:40]
        seat["lastSummary"] = {
            **summary,
            "yourCards": your_cards,
            "dealerCards": dealer_text,
            "betNote": bet_note,
        }
        seats.append(seat)

    primary = next((s for s in seats if not s["isBot"] and not s.get("left")), seats[0] if seats else None)
    primary_summary = summarize_seat_settlement(primary, dealer_cards) if primary else None
    status_message = primary_summary["headline"] if primary_summary else "Round complete"

    out = dict(state)
    out["revision"] = state["revision"] + 1
    out["phase"] = "settled"
    out["dealer"] = {"cards": dealer_cards, "holeRevealed": True}
    out["seats"] = seats
    out["statusMessage"] = status_message
    out["lastEvent"] = {
        "id": next_event_id("settle"),
        "kind": "blackjack" if (primary_summary and primary_summary["status"] == "blackjack") else "settle",
        "label": status_message,
        "timestamp": int(time.time() * 1000),
    }
    out["previousRound"] = None
    out["bettingViewSeatIds"] = []
    return out


def is_reviewing_previous_round(data: dict, seat_id: str | None) -> bool:
    """Return True when an online seat should still see the frozen previous settled hand."""
    if data.get("mode") != "online" or data.get("phase") != "betting":
        return False
    if not data.get("previousRound"):
        return False
    betting_view = data.get("bettingViewSeatIds") or []
    if not seat_id:
        return len(betting_view) == 0
    return seat_id not in betting_view


def reset_for_next_betting_round(
    state: dict,
    *,
    keep_last_bet_for_seat_id: str | None = None,
    rebet_amount: float | None = None,
    preserve_previous_round: bool = False,
) -> dict:
    previous_round = None
    if preserve_previous_round:
        previous_round = {
            "roundNumber": state["roundNumber"],
            "dealer": copy.deepcopy(state["dealer"]),
            "seats": [
                {
                    "id": s["id"],
                    "hands": copy.deepcopy(s["hands"]),
                    "activeHandIndex": s["activeHandIndex"],
                    "insuranceBet": s.get("insuranceBet", 0),
                    "insuranceDecided": bool(s.get("insuranceDecided")),
                    "bet": s["bet"],
                }
                for s in state["seats"]
            ],
            "statusMessage": state["statusMessage"],
            "lastEvent": copy.deepcopy(state.get("lastEvent")),
        }

    seats: list[dict] = []
    for raw_seat in state["seats"]:
        if not raw_seat.get("isBot") and raw_seat.get("left"):
            continue
        seat = copy.deepcopy(raw_seat)
        seat["waitingForNextRound"] = False
        bankroll = 1000.0 if (seat["isBot"] and seat["bankroll"] < MIN_BET) else seat["bankroll"]
        if keep_last_bet_for_seat_id == seat["id"]:
            raw_desired = min(rebet_amount if rebet_amount is not None else seat["lastBet"], bankroll)
        elif not seat["isBot"] and not seat.get("left"):
            raw_desired = min(seat["lastBet"] or 50, bankroll)
        else:
            raw_desired = 0
        desired_bet = floor_to_min_bet(raw_desired)
        seat["bankroll"] = round_money(bankroll)
        seat["bet"] = desired_bet if desired_bet >= MIN_BET else 0
        seat["betLocked"] = False
        seat["insuranceBet"] = 0
        seat["insuranceDecided"] = False
        seat["hands"] = []
        seat["activeHandIndex"] = 0
        seat.pop("lastSummary", None)
        seats.append(seat)

    out = dict(state)
    out["revision"] = state["revision"] + 1
    out["phase"] = "betting"
    out["dealer"] = {"cards": [], "holeRevealed": False}
    out["seats"] = seats
    out["activeSeatIndex"] = 0
    out["dealingStep"] = 0
    out["dealQueue"] = []
    out["statusMessage"] = "Waiting for wagers"
    out["lastEvent"] = None
    out["previousRound"] = previous_round
    out["bettingViewSeatIds"] = []
    return out


def _mask_card_if_hidden(card: dict) -> dict:
    if card.get("faceDown"):
        return {"id": card["id"], "faceDown": True}
    return {"id": card["id"], "rank": card["rank"], "suit": card["suit"], "faceDown": False}


def _mask_event_if_hidden(event: dict | None, hole_revealed: bool) -> dict | None:
    if not event:
        return None
    evt = copy.deepcopy(event)
    if (
        not hole_revealed
        and evt.get("seatId") == "dealer"
        and evt.get("faceDown")
        and isinstance(evt.get("card"), dict)
    ):
        evt["card"] = {"id": evt["card"]["id"], "faceDown": True}
    return evt


def project_room(
    data: dict,
    viewer_actor_key: str,
    connected_actors: set[str],
    action_tokens: dict[str, str],
    wallet_view: dict | None = None,
    spectators: dict | None = None,
) -> dict:
    """Build a viewer-safe room snapshot.

    Security invariants:
    - Never includes the undealt `shoe` array (only `shoeRemaining` count).
    - Masks the dealer's face-down hole card (`rank` & `suit` omitted) until `holeRevealed` is True.
    - Never leaks internal `actorKey`, `guestKey`, or `userId` of any seat.
    """
    my_seat_index = None
    for idx, seat in enumerate(data["seats"]):
        if seat["actorKey"] == viewer_actor_key and not seat.get("left"):
            my_seat_index = idx
            break

    my_seat = data["seats"][my_seat_index] if my_seat_index is not None else None
    reviewing = is_reviewing_previous_round(data, my_seat["id"] if my_seat else None)
    prev_round = data.get("previousRound") if reviewing else None
    prev_seats_by_id = (
        {ps["id"]: ps for ps in prev_round.get("seats", [])}
        if prev_round
        else {}
    )

    visible_dealer = prev_round["dealer"] if prev_round else data["dealer"]
    hole_revealed = bool(visible_dealer.get("holeRevealed"))
    dealer_cards = [
        _mask_card_if_hidden(c) if not hole_revealed else {**c, "faceDown": False}
        for c in visible_dealer.get("cards", [])
    ]

    projected_seats: list[dict] = []
    for idx, seat in enumerate(data["seats"]):
        is_mine = idx == my_seat_index
        prev_seat = prev_seats_by_id.get(seat["id"]) if prev_round else None
        seat_hands = prev_seat["hands"] if prev_seat else seat["hands"]
        seat_active_hand = (
            prev_seat["activeHandIndex"] if prev_seat else seat["activeHandIndex"]
        )
        seat_ins_bet = (
            prev_seat.get("insuranceBet", 0)
            if prev_seat
            else seat.get("insuranceBet", 0)
        )
        seat_ins_decided = (
            bool(prev_seat.get("insuranceDecided"))
            if prev_seat
            else bool(seat.get("insuranceDecided"))
        )
        seat_bet = prev_seat.get("bet", seat["bet"]) if prev_seat else seat["bet"]
        projected_seats.append(
            {
                "id": seat["id"],
                "name": seat["name"],
                "displayName": seat["displayName"],
                "iconKey": seat["iconKey"],
                "cardBack": seat.get("cardBack", "midnight-espresso"),
                "isBot": bool(seat["isBot"]),
                "left": bool(seat.get("left")),
                "waitingForNextRound": bool(seat.get("waitingForNextRound")),
                "connected": bool(
                    seat["isBot"]
                    or (not seat.get("left") and seat["actorKey"] in connected_actors)
                ),
                "isMine": is_mine,
                "bankroll": seat["bankroll"],
                "bet": seat_bet,
                "lastBet": seat["lastBet"],
                "betLocked": bool(seat["betLocked"]),
                "insuranceBet": seat_ins_bet,
                "insuranceDecided": seat_ins_decided,
                "hands": [
                    {
                        "id": h["id"],
                        "cards": [
                            {
                                "id": c["id"],
                                "rank": c["rank"],
                                "suit": c["suit"],
                                "faceDown": bool(c.get("faceDown", False)),
                            }
                            for c in h["cards"]
                        ],
                        "wager": h["wager"],
                        "status": h["status"],
                        "isSplit": bool(h["isSplit"]),
                        "isDoubled": bool(h["isDoubled"]),
                        **(
                            {"outcome": h["outcome"], "net": h["net"], "payout": h["payout"]}
                            if "outcome" in h
                            else {}
                        ),
                    }
                    for h in seat_hands
                ],
                "activeHandIndex": seat_active_hand,
                "history": seat.get("history", []) if is_mine else [],
                **({"botStyle": seat["botStyle"]} if seat.get("botStyle") else {}),
            }
        )

    strategy_stats = (
        {
            "decisions": my_seat["strategyStats"]["decisions"],
            "optimal": my_seat["strategyStats"]["optimal"],
            "currentStreak": my_seat["strategyStats"]["currentStreak"],
            "bestStreak": my_seat["strategyStats"]["bestStreak"],
            "lastFeedback": my_seat["strategyStats"].get("lastFeedback"),
        }
        if my_seat and my_seat.get("strategyStats")
        else {
            "decisions": 0,
            "optimal": 0,
            "currentStreak": 0,
            "bestStreak": 0,
            "lastFeedback": None,
        }
    )

    host_seat = next(
        (s for s in data["seats"] if s["actorKey"] == data["hostActorKey"]),
        data["seats"][0] if data["seats"] else None,
    )
    active_human_count = sum(
        1 for s in data["seats"] if not s.get("isBot") and not s.get("left")
    )
    open_seats = (
        max(0, int(data.get("capacity") or 6) - active_human_count)
        if data.get("mode") == "online"
        else 0
    )

    return {
        "id": data["id"],
        "code": data["code"],
        "mode": data["mode"],
        "botCount": int(
            data.get("botCount", sum(1 for s in data["seats"] if s.get("isBot")))
        ),
        "roomCode": data["code"] if data["mode"] == "online" else None,
        "status": data["status"],
        "stage": "lobby" if data["status"] == "lobby" else "started",
        "capacity": data["capacity"],
        "openSeats": open_seats,
        "startingBankroll": data["startingBankroll"],
        "wallet": wallet_view,
        "hostCardBack": host_seat.get("cardBack", "midnight-espresso") if host_seat else "midnight-espresso",
        "isHost": my_seat_index is not None and data["hostActorKey"] == viewer_actor_key,
        "mySeatIndex": my_seat_index,
        "mySeatId": my_seat["id"] if my_seat else None,
        "spectating": my_seat_index is None,
        "spectators": (
            spectators
            if spectators is not None
            else {"users": [], "guestCount": 0}
        ),
        "closed": bool(data.get("closed")),
        "closedReason": data.get("closedReason"),
        "revision": data["revision"],
        "phase": "settled" if prev_round else data["phase"],
        "decks": data["decks"],
        "shoeRemaining": len(data.get("shoe", [])),
        "shoeTotal": data["shoeTotal"],
        "shoeNumber": data["shoeNumber"],
        "cutCardRemaining": data["cutCardRemaining"],
        "needsShuffle": bool(data["needsShuffle"]),
        "roundNumber": prev_round["roundNumber"] if prev_round else data["roundNumber"],
        "dealer": {"cards": dealer_cards, "holeRevealed": hole_revealed},
        "seats": projected_seats,
        "activeSeatIndex": data["activeSeatIndex"],
        "dealingStep": data["dealingStep"],
        "dealQueueLength": len(data.get("dealQueue", [])),
        "history": my_seat.get("history", []) if my_seat else [],
        "strategyStats": strategy_stats,
        "statusMessage": prev_round["statusMessage"] if prev_round else data["statusMessage"],
        "lastEvent": _mask_event_if_hidden(
            prev_round.get("lastEvent") if prev_round else data.get("lastEvent"),
            hole_revealed,
        ),
        "actionTokens": action_tokens,
    }
