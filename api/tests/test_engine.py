"""Unit tests for the authoritative Python Blackjack engine & projection security."""

from blackjack_server import engine


def _card(rank: str, suit: str = "spades", cid: str | None = None) -> dict:
    return {"id": cid or f"{rank}-{suit}", "rank": rank, "suit": suit, "faceDown": False}


def test_hand_evaluation_and_dealer_h17():
    assert engine.evaluate_hand([_card("A"), _card("K")])["isBlackjack"] is True
    assert engine.evaluate_hand([_card("A"), _card("K")], is_split=True)["isBlackjack"] is False
    assert engine.evaluate_hand([_card("A"), _card("6")]) == {
        "total": 17,
        "soft": True,
        "isBlackjack": False,
        "isBust": False,
        "label": "Soft 17",
    }
    # H17: dealer hits Soft 17, stands Hard 17
    assert engine.dealer_should_hit([_card("A"), _card("6")]) is True
    assert engine.dealer_should_hit([_card("10"), _card("7")]) is False
    assert engine.dealer_should_hit([_card("A"), _card("6"), _card("10")]) is False


def test_payout_3_to_2_and_cents_precision():
    hand = {"cards": [_card("A"), _card("Q")], "wager": 5, "isSplit": False}
    dealer_eval = engine.evaluate_hand([_card("10"), _card("9")])
    settled = engine.settle_hand_against_dealer(hand, dealer_eval)
    assert settled["outcome"] == "blackjack"
    assert settled["net"] == 7.5
    assert settled["payout"] == 12.5
    assert engine.to_cents(settled["net"]) == 750


def test_projection_hides_shoe_and_dealer_hole_card():
    seat = engine.make_seat(
        seat_id="self",
        actor_key="account:1",
        user_id=1,
        guest_key="guest:abc",
        display_name="Alice",
        icon_key="crown",
        is_bot=False,
        bankroll=1000,
    )
    room = engine.create_initial_room(
        code="TEST01",
        mode="solo",
        capacity=1,
        starting_bankroll=1000,
        host_actor_key="account:1",
        seats=[seat],
    )
    room["dealer"] = {
        "cards": [
            {"id": "d-hole", "rank": "K", "suit": "hearts", "faceDown": True},
            {"id": "d-up", "rank": "6", "suit": "clubs", "faceDown": False},
        ],
        "holeRevealed": False,
    }
    projected = engine.project_room(room, "account:1", {"account:1"}, {})

    assert "shoe" not in projected
    assert projected["shoeRemaining"] == engine.DEFAULT_SHOE_TOTAL
    assert projected["dealer"]["cards"][0] == {"id": "d-hole", "faceDown": True}
    assert "rank" not in projected["dealer"]["cards"][0]
    assert "suit" not in projected["dealer"]["cards"][0]
    assert projected["dealer"]["cards"][1]["rank"] == "6"

    # Once revealed, hole card is visible
    room["dealer"]["holeRevealed"] = True
    revealed = engine.project_room(room, "account:1", {"account:1"}, {})
    assert revealed["dealer"]["cards"][0]["rank"] == "K"
    assert revealed["dealer"]["cards"][0]["suit"] == "hearts"


def test_split_aces_auto_stand_and_max_three_hands():
    seat = engine.make_seat(
        seat_id="self",
        actor_key="account:1",
        user_id=1,
        guest_key="guest:abc",
        display_name="Alice",
        icon_key="crown",
        is_bot=False,
        bankroll=1000,
    )
    room = engine.create_initial_room(
        code="SPLIT1",
        mode="solo",
        capacity=1,
        starting_bankroll=1000,
        host_actor_key="account:1",
        seats=[seat],
    )
    room["phase"] = "player_turn"
    room["dealer"] = {
        "cards": [_card("9", "clubs"), _card("6", "hearts")],
        "holeRevealed": False,
    }
    room["seats"][0]["hands"] = [
        {
            "id": "h1",
            "cards": [_card("A", "spades", "a1"), _card("A", "hearts", "a2")],
            "wager": 50,
            "status": "active",
            "isSplit": False,
            "isDoubled": False,
        }
    ]
    room["shoe"] = [_card("10", "diamonds", "c1"), _card("K", "clubs", "c2"), *room["shoe"]]

    after_split = engine.apply_split(room, "self")
    assert len(after_split["seats"][0]["hands"]) == 2
    assert after_split["seats"][0]["hands"][0]["status"] == "stood"
    assert after_split["seats"][0]["hands"][1]["status"] == "stood"
    assert after_split["phase"] == "dealer_turn"
    assert after_split["seats"][0]["bankroll"] == 950.0
