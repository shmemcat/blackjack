"""Additional edge-case tests: limits, leaderboard Top-10 & tie-breaks, insurance, and rebuy."""

import copy
import pytest

from blackjack_server import engine
from blackjack_server.models import HandResult, Room, db
from blackjack_server.time_utils import utcnow
from conftest import make_client


def test_leaderboard_top_10_cap_and_deterministic_tie_breaking(app_ctx, accounts):
    app, _, _ = app_ctx
    now = utcnow()
    # Add 12 users with identical $3,000 peak bankrolls to verify deterministic alphabetical tie-break & Top-10 cap
    names = [
        "Zed", "Aaron", "Mina", "Kira", "Devon", "Bree",
        "Nadia", "Omar", "Priya", "Quinn", "Rita", "Sam",
    ]
    for offset, name in enumerate(names, start=100):
        accounts.add_user(offset, name, "spade")
        db.session.add(
            HandResult(
                room_code=f"LB{offset:04d}",
                round_number=1,
                shoe_id=f"shoe-{offset}",
                user_id=offset,
                mode="solo",
                completed_at=now,
                round_won=True,
                hands_played=1,
                hands_won=1,
                bankroll_after_cents=300000,
                net_profit_cents=50000,
                total_wagered_cents=50000,
            )
        )
    db.session.commit()

    client = app.test_client()
    lb = client.get("/api/blackjack/leaderboard?category=solo_classic").get_json()
    assert len(lb["all_time"]) == 10
    assert [e["username"] for e in lb["all_time"]] == sorted(names, key=str.lower)[:10]
    assert [e["rank"] for e in lb["all_time"]] == list(range(1, 11))


def test_creation_rate_limit(app_ctx):
    app, _, _ = app_ctx
    client, headers = make_client(app, user_id=1)
    for _ in range(5):
        resp = client.post("/api/blackjack/solo", json={"bankroll": 500}, headers=headers)
        assert resp.status_code == 201
    blocked = client.post("/api/blackjack/solo", json={"bankroll": 500}, headers=headers)
    assert blocked.status_code == 429
    assert blocked.get_json()["code"] == "RATE_LIMITED"


def test_insurance_payoff_and_comeback_rebuy_achievements(app_ctx):
    app, _, runtime = app_ctx
    client, headers = make_client(app, user_id=1)
    code = client.post("/api/blackjack/solo", json={"bankroll": 500}, headers=headers).get_json()["room"]["code"]

    # Force a deterministic shoe where dealer gets K (hole) + A (up) and player gets 10 + 9
    row = db.session.get(Room, code)
    data = dict(row.payload)
    # Deal queue: seat1, dealer(hole), seat1, dealer(up)
    data["shoe"] = [
        {"id": "p1", "rank": "10", "suit": "spades"},
        {"id": "d1", "rank": "K", "suit": "hearts"},
        {"id": "p2", "rank": "9", "suit": "clubs"},
        {"id": "d2", "rank": "A", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 100
    row.payload = data
    db.session.commit()

    client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=headers)
    runtime.drain_room(code)

    ins_room = client.get(f"/api/blackjack/rooms/{code}", headers=headers).get_json()["room"]
    assert ins_room["phase"] == "insurance"

    client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "insurance_take"},
        headers=headers,
    )
    runtime.drain_room(code)

    settled = client.get(f"/api/blackjack/rooms/{code}", headers=headers).get_json()["room"]
    assert settled["phase"] == "settled"
    # Net $0 because insurance saved the hand ($5,000 permanent bankroll preserved)
    assert settled["seats"][0]["bankroll"] == 5000.0

    stats = client.get("/api/blackjack/stats", headers=headers).get_json()["statistics"]
    unlocked = {a["id"] for a in stats["achievements"] if a["unlocked"]}
    assert "insurance_payoff" in unlocked


def test_odd_25_wager_unlocks_insurance_payoff_achievement(app_ctx):
    app, _, runtime = app_ctx
    client, headers = make_client(app, user_id=2)
    code = client.post("/api/blackjack/solo", json={"bankroll": 500}, headers=headers).get_json()["room"]["code"]

    row = db.session.get(Room, code)
    data = dict(row.payload)
    data["shoe"] = [
        {"id": "p1", "rank": "10", "suit": "spades"},
        {"id": "d1", "rank": "K", "suit": "hearts"},
        {"id": "p2", "rank": "9", "suit": "clubs"},
        {"id": "d2", "rank": "A", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 25
    row.payload = data
    db.session.commit()

    client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=headers)
    runtime.drain_room(code)

    ins_room = client.get(f"/api/blackjack/rooms/{code}", headers=headers).get_json()["room"]
    assert ins_room["phase"] == "insurance"

    client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "insurance_take"},
        headers=headers,
    )
    runtime.drain_room(code)

    settled = client.get(f"/api/blackjack/rooms/{code}", headers=headers).get_json()["room"]
    assert settled["phase"] == "settled"
    assert settled["seats"][0]["insuranceBet"] == 12.5
    assert settled["seats"][0]["bankroll"] == 5000.0

    stats = client.get("/api/blackjack/stats", headers=headers).get_json()["statistics"]
    unlocked = {a["id"] for a in stats["achievements"] if a["unlocked"]}
    assert "insurance_payoff" in unlocked


def test_comeback_rebuy_from_settled_phase_and_cleared_after_round(app_ctx):
    import copy
    from blackjack_server.models import Wallet

    app, _, runtime = app_ctx
    client, headers = make_client(app, user_id=3)
    code = client.post("/api/blackjack/solo", json={}, headers=headers).get_json()["room"]["code"]

    # Round 1: bet entire $5,000 bankroll and lose to dealer 20 -> bankroll hits $0 in settled phase
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "r1p1", "rank": "10", "suit": "spades"},
        {"id": "r1d1", "rank": "10", "suit": "hearts"},
        {"id": "r1p2", "rank": "8", "suit": "clubs"},
        {"id": "r1d2", "rank": "K", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 5000
    row.payload = data
    db.session.commit()

    client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=headers)
    runtime.drain_room(code)
    client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "stand"}, headers=headers)
    runtime.drain_room(code)

    settled1 = client.get(f"/api/blackjack/rooms/{code}", headers=headers).get_json()["room"]
    assert settled1["phase"] == "settled"
    assert settled1["seats"][0]["bankroll"] == 0.0

    # Claim Daily $1,000 while broke in settled phase (replaces infinite rebuy)
    daily_resp = client.post(
        "/api/blackjack/wallet/daily",
        json={"roomCode": code},
        headers=headers,
    )
    assert daily_resp.status_code == 200
    after_daily = daily_resp.get_json()["room"]
    assert after_daily["seats"][0]["bankroll"] == 1000.0
    # Default lastBet resets to $50 so next_round won't auto-bet the old $5,000 all-in
    assert after_daily["seats"][0]["lastBet"] == 50

    next_resp = client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "next_round",
            "autoRebet": False,
            "revision": after_daily["revision"],
            "actionToken": after_daily["actionTokens"]["next_round"],
        },
        headers=headers,
    )
    assert next_resp.status_code == 200
    assert db.session.get(Wallet, "account:3").rebought_from_broke is True

    # Round 2: win with 20 vs dealer 18 -> unlocks comeback_rebuy (House Credit) and clears flag
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "r2p1", "rank": "10", "suit": "spades"},
        {"id": "r2d1", "rank": "10", "suit": "hearts"},
        {"id": "r2p2", "rank": "K", "suit": "clubs"},
        {"id": "r2d2", "rank": "8", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 50
    row.payload = data
    db.session.commit()

    client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=headers)
    runtime.drain_room(code)
    client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "stand"}, headers=headers)
    runtime.drain_room(code)

    row = db.session.get(Room, code)
    assert row.payload["phase"] == "settled"
    assert db.session.get(Wallet, "account:3").rebought_from_broke is False

    stats = client.get("/api/blackjack/stats", headers=headers).get_json()["statistics"]
    unlocked = {a["id"] for a in stats["achievements"] if a["unlocked"]}
    assert "comeback_rebuy" in unlocked

    # Separate user (user 4): claim daily from broke, LOSE round 2, then WIN round 3 -> must NOT unlock
    c4, h4 = make_client(app, user_id=4)
    code4 = c4.post("/api/blackjack/solo", json={}, headers=h4).get_json()["room"]["code"]
    row4 = db.session.get(Room, code4)
    d4 = copy.deepcopy(row4.payload)
    d4["shoe"] = [
        {"id": "u4r1p1", "rank": "10", "suit": "spades"},
        {"id": "u4r1d1", "rank": "10", "suit": "hearts"},
        {"id": "u4r1p2", "rank": "7", "suit": "clubs"},
        {"id": "u4r1d2", "rank": "K", "suit": "diamonds"},
        *d4["shoe"],
    ]
    d4["seats"][0]["bet"] = 5000
    row4.payload = d4
    db.session.commit()
    c4.post(f"/api/blackjack/rooms/{code4}/command", json={"action": "lock_bet"}, headers=h4)
    runtime.drain_room(code4)
    c4.post(f"/api/blackjack/rooms/{code4}/command", json={"action": "stand"}, headers=h4)
    runtime.drain_room(code4)
    assert c4.post("/api/blackjack/wallet/daily", json={"roomCode": code4}, headers=h4).status_code == 200
    c4.post(f"/api/blackjack/rooms/{code4}/command", json={"action": "next_round"}, headers=h4)

    # Round 2 loss
    row4 = db.session.get(Room, code4)
    d4 = copy.deepcopy(row4.payload)
    d4["shoe"] = [
        {"id": "u4r2p1", "rank": "10", "suit": "spades"},
        {"id": "u4r2d1", "rank": "10", "suit": "hearts"},
        {"id": "u4r2p2", "rank": "7", "suit": "clubs"},
        {"id": "u4r2d2", "rank": "K", "suit": "diamonds"},
        *d4["shoe"],
    ]
    d4["seats"][0]["bet"] = 50
    row4.payload = d4
    db.session.commit()
    c4.post(f"/api/blackjack/rooms/{code4}/command", json={"action": "lock_bet"}, headers=h4)
    runtime.drain_room(code4)
    c4.post(f"/api/blackjack/rooms/{code4}/command", json={"action": "stand"}, headers=h4)
    runtime.drain_room(code4)

    # Round 3 win
    c4.post(f"/api/blackjack/rooms/{code4}/command", json={"action": "next_round"}, headers=h4)
    row4 = db.session.get(Room, code4)
    d4 = copy.deepcopy(row4.payload)
    d4["shoe"] = [
        {"id": "u4r3p1", "rank": "10", "suit": "spades"},
        {"id": "u4r3d1", "rank": "10", "suit": "hearts"},
        {"id": "u4r3p2", "rank": "K", "suit": "clubs"},
        {"id": "u4r3d2", "rank": "8", "suit": "diamonds"},
        *d4["shoe"],
    ]
    d4["seats"][0]["bet"] = 50
    row4.payload = d4
    db.session.commit()
    c4.post(f"/api/blackjack/rooms/{code4}/command", json={"action": "lock_bet"}, headers=h4)
    runtime.drain_room(code4)
    c4.post(f"/api/blackjack/rooms/{code4}/command", json={"action": "stand"}, headers=h4)
    runtime.drain_room(code4)

    stats4 = c4.get("/api/blackjack/stats", headers=h4).get_json()["statistics"]
    unlocked4 = {a["id"] for a in stats4["achievements"] if a["unlocked"]}
    assert "comeback_rebuy" not in unlocked4


def test_rebuy_during_betting_preserves_locked_and_existing_wagers(app_ctx):
    import copy
    from blackjack_server.models import Wallet

    app, _, _ = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    room = alice_client.post(
        "/api/blackjack/lobbies",
        json={},
        headers=alice_headers,
    ).get_json()["room"]
    code = room["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)

    # Infinite rebuy command is removed (rejected with 400 INVALID_ACTION)
    old_rebuy = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "rebuy", "amount": 1000},
        headers=alice_headers,
    )
    assert old_rebuy.status_code == 400
    assert old_rebuy.get_json()["code"] == "INVALID_ACTION"

    # Give Alice $150 wallet balance, bet $5, and lock it while Bob has not locked yet
    db.session.get(Wallet, "account:1").balance_cents = 15000
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["seats"][0]["bet"] = 5.0
    row.payload = data
    db.session.commit()

    lock_resp = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    )
    assert lock_resp.status_code == 200
    locked_room = lock_resp.get_json()["room"]
    assert locked_room["phase"] == "betting"
    assert locked_room["seats"][0]["bet"] == 5.0
    assert locked_room["seats"][0]["betLocked"] is True

    # Claiming Daily $1,000 while locked at $5 must NOT overwrite the locked wager to $50
    daily_resp = alice_client.post(
        "/api/blackjack/wallet/daily",
        json={"roomCode": code},
        headers=alice_headers,
    )
    assert daily_resp.status_code == 200
    after_daily = daily_resp.get_json()["room"]
    assert after_daily["phase"] == "betting"
    assert after_daily["seats"][0]["bankroll"] == 1150.0
    assert after_daily["seats"][0]["bet"] == 5.0
    assert after_daily["seats"][0]["betLocked"] is True

    # Unlocked broke player (wallet < MIN_BET) defaults to $50 on Daily $1,000 claim
    db.session.get(Wallet, "account:2").balance_cents = 0
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["seats"][1]["bet"] = 0.0
    data["seats"][1]["betLocked"] = False
    row.payload = data
    db.session.commit()

    bob_daily_broke = bob_client.post(
        "/api/blackjack/wallet/daily",
        json={"roomCode": code},
        headers=bob_headers,
    )
    assert bob_daily_broke.status_code == 200
    assert bob_daily_broke.get_json()["room"]["seats"][1]["bankroll"] == 1000.0
    assert bob_daily_broke.get_json()["room"]["seats"][1]["bet"] == 50.0
    assert bob_daily_broke.get_json()["room"]["seats"][1]["betLocked"] is False


def test_bot_turn_pacing_allows_peer_cue_and_turn_prompt(app_ctx):
    app, _socketio, runtime = app_ctx
    saved_timings = app.config.get("BLACKJACK_TIMINGS")
    app.config["BLACKJACK_TIMINGS"] = {}
    try:
        base_room = {
            "status": "playing",
            "mode": "online",
            "closed": False,
            "phase": "player_turn",
            "activeSeatIndex": 1,
            "dealer": {"cards": [], "holeRevealed": False},
            "seats": [
                {"id": "seat-0", "isBot": False, "left": False},
                {"id": "seat-1", "isBot": True, "left": False},
                {"id": "seat-2", "isBot": True, "left": False},
            ],
        }

        # After the single human finishes their turn, bot 1 gets the full 0.9s turn beat
        after_human = copy.deepcopy(base_room)
        after_human["lastEvent"] = {"id": "e1", "kind": "stand", "action": "stand", "seatId": "seat-0"}
        runtime.schedule_next_work(after_human, now=100.0)
        assert after_human["next"]["kind"] == "bot_turn"
        assert after_human["next"]["at"] == pytest.approx(100.9)

        # After bot 1 stands, bot 2 waits for the stand cue (0.65s) plus the full 0.9s turn beat
        after_bot_stand = copy.deepcopy(base_room)
        after_bot_stand["activeSeatIndex"] = 2
        after_bot_stand["lastEvent"] = {"id": "e2", "kind": "stand", "action": "stand", "seatId": "seat-1"}
        runtime.schedule_next_work(after_bot_stand, now=100.0)
        assert after_bot_stand["next"]["at"] == pytest.approx(101.55)

        # After bot 1 hits, the next bot action waits for the hit cue (0.75s) plus 0.9s
        after_bot_hit = copy.deepcopy(base_room)
        after_bot_hit["lastEvent"] = {"id": "e3", "kind": "hit_card", "action": "hit", "seatId": "seat-1"}
        runtime.schedule_next_work(after_bot_hit, now=100.0)
        assert after_bot_hit["next"]["at"] == pytest.approx(101.65)

        # Transitioning to dealer_turn after a bot's final action waits for the peer cue before flipping
        to_dealer = copy.deepcopy(base_room)
        to_dealer["phase"] = "dealer_turn"
        to_dealer["lastEvent"] = {"id": "e4", "kind": "hit_card", "action": "double", "seatId": "seat-2"}
        runtime.schedule_next_work(to_dealer, now=100.0)
        assert to_dealer["next"]["kind"] == "dealer_step"
        assert to_dealer["next"]["at"] == pytest.approx(100.0 + 0.62 + 0.8)
    finally:
        app.config["BLACKJACK_TIMINGS"] = saved_timings
