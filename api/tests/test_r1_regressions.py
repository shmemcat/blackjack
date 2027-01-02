"""Targeted regression tests for Round 1 backend, schema, wallet, and cleanup findings."""

from __future__ import annotations

import copy
from datetime import datetime, timezone
import random
import re
import threading
import time

from sqlalchemy.exc import IntegrityError

from blackjack_server import engine, wallets
from blackjack_server.game_limits import MAX_OPEN_GAMES
from blackjack_server.models import (
    AchievementUnlock,
    HandResult,
    PracticeStats,
    Room,
    Wallet,
    db,
)
from blackjack_server.statistics import record_practice_answer, unlock_client_achievement
from blackjack_server.storage_cleanup import (
    LOBBY_ABANDON_SECONDS,
    SOLO_ABANDON_SECONDS,
    cleanup_closed_rooms,
)
from conftest import DELETE_TOKEN, make_client


def test_shoe_card_ids_are_opaque_post_shuffle_and_hole_card_never_leaks(app_ctx):
    app, _, runtime = app_ctx

    shoe_a = engine.create_shoe(decks=6, shoe_number=2, rng=random.Random(101))
    shoe_b = engine.create_shoe(decks=6, shoe_number=2, rng=random.Random(202))
    assert len(shoe_a) == 312
    assert [c["id"] for c in shoe_a] == [f"s2-c{i}" for i in range(1, 313)]
    assert [c["id"] for c in shoe_a] == [c["id"] for c in shoe_b]
    # Different seeds produce different card order under identical opaque IDs
    assert [(c["rank"], c["suit"]) for c in shoe_a[:10]] != [
        (c["rank"], c["suit"]) for c in shoe_b[:10]
    ]
    for card in shoe_a:
        assert re.fullmatch(r"s2-c[0-9]+", card["id"])
        for token in (*engine.SUITS, "A", "K", "Q", "J"):
            assert token not in card["id"]

    client, headers = make_client(app, user_id=1)
    code = client.post("/api/blackjack/solo", json={}, headers=headers).get_json()["room"]["code"]
    assert (
        client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "lock_bet"},
            headers=headers,
        ).status_code
        == 200
    )

    # Step through initial dealing one card at a time and verify hole card stays opaque
    for _ in range(4):
        with runtime.lock:
            row = db.session.get(Room, code)
            due = float(row.payload["next"]["at"]) + 0.01
        runtime.tick(now=due)
        view = client.get(f"/api/blackjack/rooms/{code}", headers=headers).get_json()["room"]
        if not view["dealer"]["holeRevealed"] and view["dealer"]["cards"]:
            hole = view["dealer"]["cards"][0]
            assert hole["faceDown"] is True
            assert "rank" not in hole and "suit" not in hole
            assert hole["id"].startswith("s1-c")
        evt = view.get("lastEvent") or {}
        if evt.get("seatId") == "dealer" and evt.get("faceDown"):
            assert "rank" not in evt["card"] and "suit" not in evt["card"]
            assert evt["card"]["id"].startswith("s1-c")
            assert evt["cardId"].startswith("s1-c")


def test_last_waiting_human_leaving_force_settles_departed_human_hand(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    charlie_client, charlie_headers = make_client(app, user_id=3)

    code = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]

    # Rig shoe: Alice gets 20, Dealer gets 18 -> Alice wins +$500 when settled
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "K", "suit": "clubs"},
        {"id": "s1-c4", "rank": "8", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 500
    row.payload = data
    db.session.commit()

    alice_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=alice_headers)
    runtime.drain_room(code)

    # Charlie joins mid-hand (waitingForNextRound=True, hands=[])
    assert (
        charlie_client.post(
            "/api/blackjack/lobbies/join",
            json={"code": code},
            headers=charlie_headers,
        ).status_code
        == 200
    )

    # Alice leaves mid-hand -> auto-stands -> phase="dealer_turn" (not yet settled)
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "leave"},
            headers=alice_headers,
        ).status_code
        == 200
    )
    assert db.session.get(Room, code).payload["phase"] == "dealer_turn"
    assert db.session.get(Wallet, "account:1").balance_cents == 450_000

    # Charlie (with hands == []) leaves before dealer turn finishes -> MUST force-settle Alice's hand!
    assert (
        charlie_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "leave"},
            headers=charlie_headers,
        ).status_code
        == 200
    )

    assert db.session.get(Room, code).status == "closed"
    assert db.session.get(Wallet, "account:1").balance_cents == 550_000
    assert HandResult.query.filter_by(room_code=code, user_id=1).count() == 1


def test_removing_seat_before_active_seat_keeps_active_seat_index_valid(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    charlie_client, charlie_headers = make_client(app, user_id=3)

    code = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)
    charlie_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=charlie_headers)

    # Construct a mid-hand player_turn where seat 0 (Alice) has hands=[],
    # seat 1 (Bob) is active (activeSeatIndex=1), and seat 2 (Charlie) is waiting for turn.
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["phase"] = "player_turn"
    data["roundNumber"] = 1
    data["activeSeatIndex"] = 1
    data["dealer"] = {
        "cards": [
            {"id": "s1-c1", "rank": "10", "suit": "hearts", "faceDown": True},
            {"id": "s1-c2", "rank": "8", "suit": "diamonds", "faceDown": False},
        ],
        "holeRevealed": False,
    }
    data["seats"][0]["hands"] = []
    data["seats"][0]["waitingForNextRound"] = True
    data["seats"][1]["hands"] = [
        {
            "id": "r1-bob-h1",
            "cards": [
                {"id": "s1-c3", "rank": "10", "suit": "spades"},
                {"id": "s1-c4", "rank": "9", "suit": "clubs"},
            ],
            "wager": 50,
            "status": "active",
            "isSplit": False,
            "isDoubled": False,
        }
    ]
    data["seats"][2]["hands"] = [
        {
            "id": "r1-charlie-h1",
            "cards": [
                {"id": "s1-c5", "rank": "10", "suit": "diamonds"},
                {"id": "s1-c6", "rank": "8", "suit": "hearts"},
            ],
            "wager": 50,
            "status": "active",
            "isSplit": False,
            "isDoubled": False,
        }
    ]
    row.payload = data
    db.session.commit()

    # Alice switches to spectator (removes idx 0 before activeSeatIndex=1)
    watch_resp = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "watch_table"},
        headers=alice_headers,
    )
    assert watch_resp.status_code == 200
    updated = watch_resp.get_json()["room"]
    assert [s["displayName"] for s in updated["seats"]] == ["Bob", "Charlie"]
    assert updated["activeSeatIndex"] == 0

    # Bob's turn was NOT skipped or corrupted -> Bob can stand cleanly
    bob_stand = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "stand"},
        headers=bob_headers,
    )
    assert bob_stand.status_code == 200
    assert bob_stand.get_json()["room"]["activeSeatIndex"] == 1

    # Charlie stands and round settles
    charlie_stand = charlie_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "stand"},
        headers=charlie_headers,
    )
    assert charlie_stand.status_code == 200
    runtime.drain_room(code)
    assert db.session.get(Room, code).payload["phase"] == "settled"


def test_prune_bet_locked_broke_seat_before_deal(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    online_code = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": online_code}, headers=bob_headers)

    # Alice locks a $50 bet on Table A
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{online_code}/command",
            json={"action": "lock_bet"},
            headers=alice_headers,
        ).status_code
        == 200
    )

    # Alice opens Solo Table B and bets her entire $5,000 shared wallet, draining live balance to $0
    solo_code = alice_client.post("/api/blackjack/solo", json={}, headers=alice_headers).get_json()["room"]["code"]
    solo_row = db.session.get(Room, solo_code)
    solo_data = copy.deepcopy(solo_row.payload)
    solo_data["seats"][0]["bet"] = 5000
    solo_row.payload = solo_data
    db.session.commit()
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{solo_code}/command",
            json={"action": "lock_bet"},
            headers=alice_headers,
        ).status_code
        == 200
    )
    assert db.session.get(Wallet, "account:1").balance_cents == 0

    # Bob locks his bet on Online Table A -> broke betLocked Alice MUST be pruned to spectator,
    # leaving Bob at index 0 with valid activeSeatIndex=0.
    bob_lock = bob_client.post(
        f"/api/blackjack/rooms/{online_code}/command",
        json={"action": "lock_bet"},
        headers=bob_headers,
    )
    assert bob_lock.status_code == 200
    runtime.drain_room(online_code)
    room_after = bob_client.get(f"/api/blackjack/rooms/{online_code}", headers=bob_headers).get_json()["room"]
    assert [s["displayName"] for s in room_after["seats"]] == ["Bob"]
    assert room_after["activeSeatIndex"] == 0
    if room_after["phase"] == "player_turn":
        assert (
            bob_client.post(
                f"/api/blackjack/rooms/{online_code}/command",
                json={"action": "stand"},
                headers=bob_headers,
            ).status_code
            == 200
        )
        runtime.drain_room(online_code)


def test_account_deletion_online_insurance_syncs_peer_wallet_and_no_ghost_bot(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    code = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)

    # Deal order: Alice1, Bob1, DealerHole(K), Alice2, Bob2, DealerUp(A) -> Dealer Blackjack!
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "clubs"},
        {"id": "s1-c3", "rank": "K", "suit": "hearts"},
        {"id": "s1-c4", "rank": "9", "suit": "diamonds"},
        {"id": "s1-c5", "rank": "9", "suit": "spades"},
        {"id": "s1-c6", "rank": "A", "suit": "clubs"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 100
    data["seats"][1]["bet"] = 100
    row.payload = data
    db.session.commit()

    alice_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=alice_headers)
    bob_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=bob_headers)
    runtime.drain_room(code)

    # Bob takes $50 insurance; Alice has not decided yet
    assert (
        bob_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "insurance_take"},
            headers=bob_headers,
        ).status_code
        == 200
    )
    assert db.session.get(Wallet, "account:2").balance_cents == 485_000  # 5000 - 100 - 50

    # Delete Alice's account while insurance is pending
    del_resp = alice_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 1, "request_id": "del-ins-1"},
        headers={"X-Cards-Service": "accounts", "Authorization": f"Bearer {DELETE_TOKEN}"},
    )
    assert del_resp.status_code == 200

    # Alice's wallet was NOT recreated; Bob's 2:1 insurance payout (+$150) IS credited to Bob's wallet!
    assert db.session.get(Wallet, "account:1") is None
    assert db.session.get(Wallet, "account:2").balance_cents == 500_000

    # Alice's seat is scrubbed with isBot=False, left=True (never a ghost bot)
    row = db.session.get(Room, code)
    alice_seat = row.payload["seats"][0]
    assert alice_seat["isBot"] is False
    assert alice_seat["left"] is True
    assert alice_seat["userId"] is None
    assert alice_seat["actorKey"].startswith("deleted:")

    # Finish dealer reveal & settle; Bob's wallet remains $5,000 (insurance saved the hand)
    runtime.drain_room(code)
    assert db.session.get(Wallet, "account:2").balance_cents == 500_000

    # Next round strips Alice's scrubbed departed seat completely (no permanent ghost bot!)
    next_resp = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "next_round", "autoRebet": False},
        headers=bob_headers,
    )
    assert next_resp.status_code == 200
    seats_next = next_resp.get_json()["room"]["seats"]
    assert [s["displayName"] for s in seats_next] == ["Bob"]


def test_account_deletion_online_betting_debits_peer_wallet_and_removes_idle_seat(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    code = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)

    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["seats"][1]["bet"] = 200
    row.payload = data
    db.session.commit()

    # Bob locks $200 bet while Alice is still idle in betting
    assert (
        bob_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "lock_bet"},
            headers=bob_headers,
        ).status_code
        == 200
    )

    # Delete Alice -> idle seat removed immediately, round deals, Bob's $200 debited from wallet!
    del_resp = alice_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 1, "request_id": "del-bet-1"},
        headers={"X-Cards-Service": "accounts", "Authorization": f"Bearer {DELETE_TOKEN}"},
    )
    assert del_resp.status_code == 200
    assert db.session.get(Wallet, "account:1") is None
    assert db.session.get(Wallet, "account:2").balance_cents == 480_000
    room_data = db.session.get(Room, code).payload
    assert [s["displayName"] for s in room_data["seats"]] == ["Bob"]
    assert room_data["phase"] == "dealing"
    runtime.drain_room(code)


def test_account_deletion_of_last_waiting_human_settles_departed_peer_hand(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    code = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "K", "suit": "clubs"},
        {"id": "s1-c4", "rank": "8", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 500
    row.payload = data
    db.session.commit()

    alice_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=alice_headers)
    runtime.drain_room(code)
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)
    alice_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "leave"}, headers=alice_headers)
    assert db.session.get(Room, code).payload["phase"] == "dealer_turn"

    # Bob (waitingForNextRound, hands=[]) deletes account -> force-settles Alice's +$500 win!
    del_resp = bob_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 2, "request_id": "del-wait-1"},
        headers={"X-Cards-Service": "accounts", "Authorization": f"Bearer {DELETE_TOKEN}"},
    )
    assert del_resp.status_code == 200
    assert db.session.get(Room, code).status == "closed"
    assert db.session.get(Wallet, "account:1").balance_cents == 550_000
    assert db.session.get(Wallet, "account:2") is None


def test_daily_timezone_spoof_three_claims_in_two_minutes_blocked(app_ctx):
    app, _, _ = app_ctx
    with app.app_context():
        w = wallets.get_or_create_wallet("account:50", user_id=50)

        # Claim #1 at 09:59:00 UTC with offset=+600 (Dec 27 23:59) -> allowed
        t1 = datetime(2026, 12, 28, 9, 59, 0, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w, utc_offset=600, now=t1) is True
        wallets.apply_daily_claim(w, utc_offset=600, now=t1)
        assert w.last_daily_claim_date == "2026-12-27"
        assert w.last_daily_claim_offset == 600

        # Claim #2 at 10:00:05 UTC with offset=+600 (Dec 28 00:00:05) -> legitimate midnight crossing
        t2 = datetime(2026, 12, 28, 10, 0, 5, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w, utc_offset=600, now=t2) is True
        wallets.apply_daily_claim(w, utc_offset=600, now=t2)
        assert w.last_daily_claim_date == "2026-12-28"

        # Claim #3 at 10:01:10 UTC spoofing offset=-839 (Dec 29 00:00:10) -> BLOCKED!
        t3 = datetime(2026, 12, 28, 10, 1, 10, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w, utc_offset=-839, now=t3) is False

        # Also block jumping to -780 right after midnight to shorten the next day to 59 minutes
        w2 = wallets.get_or_create_wallet("account:51", user_id=51)
        wallets.apply_daily_claim(w2, utc_offset=600, now=t1)
        assert wallets.can_claim_daily(w2, utc_offset=-780, now=t2) is False

        # Legitimate travel offset shift after >= 20h AND prior timezone rollover -> ALLOWED
        t_next_day = datetime(2026, 12, 29, 10, 5, 0, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w, utc_offset=-780, now=t_next_day) is True


def test_daily_dst_spring_forward_and_fall_back(app_ctx):
    app, _, _ = app_ctx
    with app.app_context():
        # --- DST Spring Forward (US Mountain Time: 2026-03-08 02:00 MST -> 03:00 MDT) ---
        w_spring = wallets.get_or_create_wallet("account:60", user_id=60)
        # Sat 2026-03-07 23:30 MST (offset=420) = 2026-03-08 06:30 UTC
        t_sat = datetime(2026, 3, 8, 6, 30, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w_spring, utc_offset=420, now=t_sat) is True
        wallets.apply_daily_claim(w_spring, utc_offset=420, now=t_sat)
        assert w_spring.last_daily_claim_date == "2026-03-07"

        # Sun 2026-03-08 03:05 MDT (offset=360) = 2026-03-08 09:05 UTC -> ALLOWED (no 23h lockout!)
        t_sun_after_dst = datetime(2026, 3, 8, 9, 5, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w_spring, utc_offset=360, now=t_sun_after_dst) is True
        wallets.apply_daily_claim(w_spring, utc_offset=360, now=t_sun_after_dst)
        assert w_spring.last_daily_claim_date == "2026-03-08"

        # Later Sunday 23:00 MDT -> blocked (same day)
        t_sun_late = datetime(2026, 3, 9, 5, 0, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w_spring, utc_offset=360, now=t_sun_late) is False

        # Monday 00:05 MDT -> allowed
        t_mon = datetime(2026, 3, 9, 6, 5, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w_spring, utc_offset=360, now=t_mon) is True

        # --- DST Fall Back (US Mountain Time: 2026-11-01 02:00 MDT -> 01:00 MST) ---
        w_fall = wallets.get_or_create_wallet("account:61", user_id=61)
        # Sun 2026-11-01 00:30 MDT (offset=360) = 2026-11-01 06:30 UTC
        t_fall_before = datetime(2026, 11, 1, 6, 30, tzinfo=timezone.utc)
        wallets.apply_daily_claim(w_fall, utc_offset=360, now=t_fall_before)
        assert w_fall.last_daily_claim_date == "2026-11-01"

        # Sun 2026-11-01 01:30 MST (offset=420) = 2026-11-01 08:30 UTC -> blocked (same day)
        t_fall_after = datetime(2026, 11, 1, 8, 30, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w_fall, utc_offset=420, now=t_fall_after) is False

        # Mon 2026-11-02 00:05 MST (offset=420) = 2026-11-02 07:05 UTC -> allowed
        t_fall_mon = datetime(2026, 11, 2, 7, 5, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w_fall, utc_offset=420, now=t_fall_mon) is True

    # HTTP endpoints accept optional X-Blackjack-Timezone header alongside X-Blackjack-UTC-Offset
    client, headers = make_client(app, user_id=1)
    w_resp = client.get(
        "/api/blackjack/wallet",
        headers={**headers, "X-Blackjack-UTC-Offset": "420", "X-Blackjack-Timezone": "America/Denver"},
    )
    assert w_resp.status_code == 200
    assert w_resp.get_json()["wallet"]["dailyAvailable"] is True
    d_resp = client.post(
        "/api/blackjack/wallet/daily",
        json={"timeZone": "America/Denver"},
        headers={**headers, "X-Blackjack-UTC-Offset": "420"},
    )
    assert d_resp.status_code == 200
    assert d_resp.get_json()["wallet"]["dailyAvailable"] is False


def test_storage_cleanup_reaps_abandoned_playing_rooms_and_settles_mid_hand(app_ctx):
    app, socketio, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    # Room 1: abandoned idle playing room (no socket)
    idle_code = bob_client.post("/api/blackjack/solo", json={}, headers=bob_headers).get_json()["room"]["code"]

    # Room 2: abandoned mid-hand playing room (no socket) -> Alice bets $500, 20 vs dealer 18
    mid_code = alice_client.post("/api/blackjack/solo", json={}, headers=alice_headers).get_json()["room"]["code"]
    row2 = db.session.get(Room, mid_code)
    d2 = copy.deepcopy(row2.payload)
    d2["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "K", "suit": "clubs"},
        {"id": "s1-c4", "rank": "8", "suit": "diamonds"},
        *d2["shoe"],
    ]
    d2["seats"][0]["bet"] = 500
    row2.payload = d2
    db.session.commit()
    alice_client.post(f"/api/blackjack/rooms/{mid_code}/command", json={"action": "lock_bet"}, headers=alice_headers)
    runtime.drain_room(mid_code)
    assert db.session.get(Wallet, "account:1").balance_cents == 450_000

    # Room 3: active connected playing room (must NOT be reaped)
    live_code = bob_client.post("/api/blackjack/solo", json={}, headers=bob_headers).get_json()["room"]["code"]
    sio = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=bob_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "2"},
        auth={"csrf_token": bob_headers["X-Blackjack-CSRF"]},
    )
    assert sio.emit("blackjack:join", {"code": live_code}, namespace="/blackjack", callback=True)["room"]["code"] == live_code

    # Room 4: abandoned online playing room (reaped after LOBBY_ABANDON_SECONDS)
    online_code = bob_client.post("/api/blackjack/lobbies", json={}, headers=bob_headers).get_json()["room"]["code"]

    # Run cleanup past LOBBY_ABANDON_SECONDS -> reaps abandoned online room, NOT solo rooms
    lobby_future_ts = time.time() + LOBBY_ABANDON_SECONDS + 30.0
    lobby_result = cleanup_closed_rooms(runtime, now=lobby_future_ts)
    assert lobby_result["closed_lobbies"] == 1
    assert db.session.get(Room, online_code).status == "closed"
    assert db.session.get(Room, idle_code).status == "playing"
    assert db.session.get(Room, mid_code).status == "playing"
    assert db.session.get(Room, live_code).status == "playing"

    # Run cleanup past SOLO_ABANDON_SECONDS -> reaps disconnected solo rooms and settles mid-hand
    solo_future_ts = time.time() + SOLO_ABANDON_SECONDS + 30.0
    result = cleanup_closed_rooms(runtime, now=solo_future_ts)
    assert result["closed_lobbies"] == 2
    assert db.session.get(Room, idle_code).status == "closed"
    assert db.session.get(Room, mid_code).status == "closed"
    assert db.session.get(Room, live_code).status == "playing"
    # Alice's mid-hand wager was force-settled (+$500 win -> $5,500) and recorded!
    assert db.session.get(Wallet, "account:1").balance_cents == 550_000
    assert HandResult.query.filter_by(room_code=mid_code, user_id=1).count() == 1
    sio.disconnect("/blackjack")

    # Dead transfer_guest_lobbies helper is removed
    assert not hasattr(runtime, "transfer_guest_lobbies")


def test_comeback_rebuy_not_unlocked_on_mid_hand_all_in_daily_claim(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)

    code = alice_client.post("/api/blackjack/solo", json={}, headers=alice_headers).get_json()["room"]["code"]
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "K", "suit": "clubs"},
        {"id": "s1-c4", "rank": "8", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 5000
    row.payload = data
    db.session.commit()

    alice_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=alice_headers)
    runtime.drain_room(code)
    assert db.session.get(Wallet, "account:1").balance_cents == 0

    # Claim Daily $1,000 while all-in hand is STILL in flight -> must NOT count as was_broke
    daily = alice_client.post(
        "/api/blackjack/wallet/daily",
        json={"roomCode": code},
        headers=alice_headers,
    )
    assert daily.status_code == 200
    assert db.session.get(Wallet, "account:1").rebought_from_broke is False
    assert daily.get_json()["room"]["seats"][0]["lastBet"] == 5000

    # Alice wins the in-flight hand -> comeback_rebuy MUST NOT unlock
    alice_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "stand"}, headers=alice_headers)
    runtime.drain_room(code)
    stats = alice_client.get("/api/blackjack/stats", headers=alice_headers).get_json()["statistics"]
    unlocked = {a["id"] for a in stats["achievements"] if a["unlocked"]}
    assert "comeback_rebuy" not in unlocked


def test_comeback_rebuy_does_not_leak_across_two_tables(app_ctx):
    app, _, runtime = app_ctx
    bob_client, bob_headers = make_client(app, user_id=2)

    t1 = bob_client.post("/api/blackjack/solo", json={}, headers=bob_headers).get_json()["room"]["code"]
    t2 = bob_client.post("/api/blackjack/solo", json={}, headers=bob_headers).get_json()["room"]["code"]

    # Bob is genuinely broke ($0) with no active hands on either table
    db.session.get(Wallet, "account:2").balance_cents = 0
    db.session.commit()

    assert bob_client.post("/api/blackjack/wallet/daily", json={}, headers=bob_headers).status_code == 200
    assert db.session.get(Wallet, "account:2").rebought_from_broke is True

    # Table 1: Bob LOSES his first post-claim hand (17 vs dealer 20)
    r1 = db.session.get(Room, t1)
    d1 = copy.deepcopy(r1.payload)
    d1["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "7", "suit": "clubs"},
        {"id": "s1-c4", "rank": "K", "suit": "diamonds"},
        *d1["shoe"],
    ]
    d1["seats"][0]["bet"] = 50
    r1.payload = d1
    db.session.commit()
    bob_client.post(f"/api/blackjack/rooms/{t1}/command", json={"action": "lock_bet"}, headers=bob_headers)
    runtime.drain_room(t1)
    bob_client.post(f"/api/blackjack/rooms/{t1}/command", json={"action": "stand"}, headers=bob_headers)
    runtime.drain_room(t1)
    assert db.session.get(Wallet, "account:2").rebought_from_broke is False

    # Table 2: Bob WINS a later hand (20 vs dealer 18) -> comeback_rebuy MUST NOT unlock!
    r2 = db.session.get(Room, t2)
    d2 = copy.deepcopy(r2.payload)
    d2["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "K", "suit": "clubs"},
        {"id": "s1-c4", "rank": "8", "suit": "diamonds"},
        *d2["shoe"],
    ]
    d2["seats"][0]["bet"] = 50
    r2.payload = d2
    db.session.commit()
    bob_client.post(f"/api/blackjack/rooms/{t2}/command", json={"action": "lock_bet"}, headers=bob_headers)
    runtime.drain_room(t2)
    bob_client.post(f"/api/blackjack/rooms/{t2}/command", json={"action": "stand"}, headers=bob_headers)
    runtime.drain_room(t2)

    stats = bob_client.get("/api/blackjack/stats", headers=bob_headers).get_json()["statistics"]
    unlocked = {a["id"] for a in stats["achievements"] if a["unlocked"]}
    assert "comeback_rebuy" not in unlocked


def test_take_seat_enforces_open_game_capacity(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    # Seed MAX_OPEN_GAMES open rooms for Alice
    for i in range(MAX_OPEN_GAMES):
        db.session.add(
            Room(
                code=f"CAP{i:03d}",
                mode="solo",
                status="playing",
                payload={
                    "code": f"CAP{i:03d}",
                    "mode": "solo",
                    "status": "playing",
                    "closed": False,
                    "seats": [{"id": "self", "actorKey": "account:1", "isBot": False, "left": False}],
                },
            )
        )
    db.session.commit()

    # Bob creates an online room; Alice views as spectator and tries to take_seat -> 409 GAME_LIMIT_REACHED
    online_code = bob_client.post("/api/blackjack/lobbies", json={}, headers=bob_headers).get_json()["room"]["code"]
    assert alice_client.get(f"/api/blackjack/rooms/{online_code}", headers=alice_headers).status_code == 200
    take = alice_client.post(
        f"/api/blackjack/rooms/{online_code}/command",
        json={"action": "take_seat"},
        headers=alice_headers,
    )
    assert take.status_code == 409
    assert take.get_json()["code"] == "GAME_LIMIT_REACHED"


def test_subscribe_releases_lock_before_publishing_previous_room(app_ctx, monkeypatch):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)

    c1 = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]
    c2 = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]

    publish_lock_free: list[tuple[str, bool]] = []
    orig_publish = runtime.publish

    def checked_publish(data: dict) -> None:
        acquired = [False]

        def probe():
            got = runtime.lock.acquire(blocking=False)
            if got:
                acquired[0] = True
                runtime.lock.release()

        t = threading.Thread(target=probe)
        t.start()
        t.join()
        publish_lock_free.append((data["code"], acquired[0]))
        orig_publish(data)

    monkeypatch.setattr(runtime, "publish", checked_publish)

    actor = {"key": "account:1", "guest_key": "guest:test", "user": app.extensions["accounts"].users[1]}
    runtime.subscribe("sid-switch-1", c1, actor)
    publish_lock_free.clear()
    runtime.subscribe("sid-switch-1", c2, actor)

    assert [code for code, _ in publish_lock_free] == [c1, c2]
    assert all(lock_free for _, lock_free in publish_lock_free)
    runtime.unsubscribe("sid-switch-1")


def test_practice_answer_and_achievement_retry_integrity_error_cleanly(app_ctx, monkeypatch):
    app, _, _ = app_ctx

    # Simulate a transient IntegrityError on first flush (concurrent first-ever insert race)
    orig_flush = db.session.flush
    flushed = {"raised": False}

    def flaky_flush(*args, **kwargs):
        if not flushed["raised"]:
            flushed["raised"] = True
            raise IntegrityError("INSERT", {}, Exception("UNIQUE constraint failed"))
        return orig_flush(*args, **kwargs)

    monkeypatch.setattr(db.session, "flush", flaky_flush)
    stats, _ = record_practice_answer(1, "hard", True)
    assert stats["totalAnswered"] == 1
    assert stats["totalCorrect"] == 1
    assert db.session.get(PracticeStats, 1).total_answered == 1

    # Concurrent duplicate unlock_client_achievement IntegrityError also resolves cleanly
    orig_commit = db.session.commit
    committed = {"raised": False}

    def flaky_commit():
        if not committed["raised"]:
            committed["raised"] = True
            raise IntegrityError("INSERT", {}, Exception("UNIQUE constraint failed"))
        return orig_commit()

    monkeypatch.setattr(db.session, "commit", flaky_commit)
    unlocks = unlock_client_achievement(1, "geezer")
    assert isinstance(unlocks, list)
    assert db.session.get(AchievementUnlock, (1, "geezer")) is None or "geezer" in unlocks


def test_closed_room_authorizes_caller_before_returning_409(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    guest_client, guest_headers = make_client(app, user_id=None)

    solo_code = alice_client.post("/api/blackjack/solo", json={}, headers=alice_headers).get_json()["room"]["code"]

    # Simulate process restart closing the solo room while Alice's seat remains on it
    assert runtime.recover_on_startup() >= 1

    # Seated owner gets 409 ROOM_CLOSED
    owner_get = alice_client.get(f"/api/blackjack/rooms/{solo_code}", headers=alice_headers)
    assert owner_get.status_code == 409
    assert owner_get.get_json()["code"] == "ROOM_CLOSED"

    owner_cmd = alice_client.post(
        f"/api/blackjack/rooms/{solo_code}/command",
        json={"action": "add_chip", "amount": 25},
        headers=alice_headers,
    )
    assert owner_cmd.status_code == 409
    assert owner_cmd.get_json()["code"] == "ROOM_CLOSED"

    # Logged-out guest and unrelated Bob MUST get 403 NOT_SEATED (never 409)
    assert guest_client.get(f"/api/blackjack/rooms/{solo_code}", headers=guest_headers).status_code == 403
    assert bob_client.get(f"/api/blackjack/rooms/{solo_code}", headers=bob_headers).status_code == 403
    assert (
        bob_client.post(
            f"/api/blackjack/rooms/{solo_code}/command",
            json={"action": "add_chip", "amount": 25},
            headers=bob_headers,
        ).status_code
        == 403
    )
    assert (
        bob_client.post(
            f"/api/blackjack/rooms/{solo_code}/command",
            json={"action": "take_seat"},
            headers=bob_headers,
        ).status_code
        == 403
    )

    # After Alice's account is deleted, her seat is scrubbed -> logged-out / deleted probe gets 403
    del_resp = alice_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 1, "request_id": "del-auth-403"},
        headers={"X-Cards-Service": "accounts", "Authorization": f"Bearer {DELETE_TOKEN}"},
    )
    assert del_resp.status_code == 200
    assert guest_client.get(f"/api/blackjack/rooms/{solo_code}", headers=guest_headers).status_code == 403
