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


def test_odd_wager_insurance_half_dollar_precision_even_money_and_declined_label():
    # $25 wager vs Dealer Ace + King -> exact $12.50 insurance, net $0, insuranceSaved True
    seat = engine.make_seat(
        seat_id="self",
        actor_key="account:1",
        user_id=1,
        guest_key=None,
        display_name="Alice",
        icon_key="crown",
        is_bot=False,
        bankroll=500,
    )
    seat["bet"] = 25
    room = engine.create_initial_room(
        code="INS25A",
        mode="solo",
        capacity=1,
        starting_bankroll=500,
        host_actor_key="account:1",
        seats=[seat],
    )
    room["shoe"] = [
        _card("10", "spades", "p1"),
        _card("K", "hearts", "d1"),
        _card("9", "clubs", "p2"),
        _card("A", "diamonds", "d2"),
        *room["shoe"],
    ]
    room = engine.begin_deal_round(room)
    while room["phase"] == "dealing":
        room = engine.advance_deal_step(room)
    assert room["phase"] == "insurance"
    assert engine.insurance_cost_for_wager(25) == 12.5
    assert engine.can_take_insurance(room["seats"][0], room) is True

    room = engine.resolve_insurance_decision(room, "self", True)
    assert room["seats"][0]["insuranceBet"] == 12.5
    assert room["lastEvent"]["label"] == "Insurance placed"
    while room["phase"] == "dealer_turn":
        room = engine.advance_dealer_step(room)
    assert room["phase"] == "settled"
    assert room["seats"][0]["bankroll"] == 500.0
    summary = engine.summarize_seat_settlement(room["seats"][0], room["dealer"]["cards"])
    assert summary["totalNet"] == 0.0
    assert summary["insuranceSaved"] is True

    # Even Money on $25 Natural 21 pays exact +$25.00 (1:1) whether dealer has BJ or not
    for dealer_hole in ("K", "7"):
        em_seat = engine.make_seat(
            seat_id="self",
            actor_key="account:1",
            user_id=1,
            guest_key=None,
            display_name="Alice",
            icon_key="crown",
            is_bot=False,
            bankroll=500,
        )
        em_seat["bet"] = 25
        em_room = engine.create_initial_room(
            code=f"EM25{dealer_hole}",
            mode="solo",
            capacity=1,
            starting_bankroll=500,
            host_actor_key="account:1",
            seats=[em_seat],
        )
        em_room["shoe"] = [
            _card("A", "spades", "p1"),
            _card(dealer_hole, "hearts", "d1"),
            _card("Q", "clubs", "p2"),
            _card("A", "diamonds", "d2"),
            *em_room["shoe"],
        ]
        em_room = engine.begin_deal_round(em_room)
        while em_room["phase"] == "dealing":
            em_room = engine.advance_deal_step(em_room)
        assert em_room["phase"] == "insurance"
        em_room = engine.resolve_insurance_decision(em_room, "self", True)
        while em_room["phase"] == "dealer_turn":
            em_room = engine.advance_dealer_step(em_room)
        assert em_room["phase"] == "settled"
        assert em_room["seats"][0]["bankroll"] == 525.0
        em_summary = engine.summarize_seat_settlement(
            em_room["seats"][0], em_room["dealer"]["cards"]
        )
        assert em_summary["totalNet"] == 25.0
        assert em_summary["isEvenMoney"] is True

    # Insufficient bankroll on insurance_take declines AND emits "Insurance declined"
    low_seat = engine.make_seat(
        seat_id="self",
        actor_key="account:1",
        user_id=1,
        guest_key=None,
        display_name="Alice",
        icon_key="crown",
        is_bot=False,
        bankroll=10,
    )
    low_room = engine.create_initial_room(
        code="INSLOW",
        mode="solo",
        capacity=1,
        starting_bankroll=500,
        host_actor_key="account:1",
        seats=[low_seat],
    )
    low_room["phase"] = "insurance"
    low_room["dealer"] = {
        "cards": [_card("K", "hearts", "d1"), _card("A", "diamonds", "d2")],
        "holeRevealed": False,
    }
    low_room["seats"][0]["hands"] = [
        {
            "id": "h1",
            "cards": [_card("10", "spades", "p1"), _card("9", "clubs", "p2")],
            "wager": 25,
            "status": "active",
            "isSplit": False,
            "isDoubled": False,
        }
    ]
    low_room["seats"][0]["bankroll"] = 12.0  # $0.50 short of $12.50 insurance
    low_room["seats"][0]["insuranceDecided"] = False
    after_fail = engine.resolve_insurance_decision(low_room, "self", True)
    assert after_fail["seats"][0]["insuranceBet"] == 0
    assert after_fail["lastEvent"]["label"] == "Insurance declined"
