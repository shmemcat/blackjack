"""Tests for permanent wallets, local-midnight Daily $1,000, Versus Bots, drop-in Online tables, and leave-mid-hand settlement."""

from __future__ import annotations

import copy
from datetime import datetime, timezone

from blackjack_server import wallets
from blackjack_server.models import HandResult, Room, Wallet, db
from conftest import make_client


def test_permanent_wallet_and_guest_cookie_isolation(app_ctx):
    app, _, runtime = app_ctx

    # Signed-in user starts with $5,000 and Daily $1,000 available
    alice_client, alice_headers = make_client(app, user_id=1)
    sess = alice_client.get("/api/blackjack/session", headers=alice_headers).get_json()
    assert sess["wallet"]["balance"] == 5000.0
    assert sess["wallet"]["isGuest"] is False
    assert sess["wallet"]["dailyAvailable"] is True

    # Guest starts with $1,000 and Daily $1,000 unavailable
    guest_client, guest_headers = make_client(app, user_id=None)
    g_sess = guest_client.get("/api/blackjack/session", headers=guest_headers).get_json()
    assert g_sess["wallet"]["balance"] == 1000.0
    assert g_sess["wallet"]["isGuest"] is True
    assert g_sess["wallet"]["dailyAvailable"] is False
    assert (
        guest_client.post("/api/blackjack/wallet/daily", json={}, headers=guest_headers).status_code
        == 401
    )

    # Single shared live wallet across two open tables (atomic debit prevents double-spend)
    t1 = alice_client.post("/api/blackjack/solo", json={}, headers=alice_headers).get_json()["room"]["code"]
    t2 = alice_client.post("/api/blackjack/solo", json={}, headers=alice_headers).get_json()["room"]["code"]

    row1 = db.session.get(Room, t1)
    d1 = copy.deepcopy(row1.payload)
    d1["seats"][0]["bet"] = 3000
    row1.payload = d1
    db.session.commit()
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{t1}/command",
            json={"action": "lock_bet"},
            headers=alice_headers,
        ).status_code
        == 200
    )

    # Wallet immediately debited to $2,000; Table 2 reflects live $2,000 balance
    t2_view = alice_client.get(f"/api/blackjack/rooms/{t2}", headers=alice_headers).get_json()["room"]
    assert t2_view["seats"][0]["bankroll"] == 2000.0
    assert t2_view["wallet"]["balance"] == 2000.0
    runtime.drain_room(t1)


def test_daily_local_midnight_and_timezone_spoof_protection(app_ctx):
    app, _, _ = app_ctx
    with app.app_context():
        w = wallets.get_or_create_wallet("account:10", user_id=10)
        # Dec 27, 2026 at 23:55 MST (UTC-7 -> offset=420) = Dec 28, 2026 06:55 UTC
        t_before_midnight = datetime(2026, 12, 28, 6, 55, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w, utc_offset=420, now=t_before_midnight) is True
        wallets.apply_daily_claim(w, utc_offset=420, now=t_before_midnight)
        assert w.balance_cents == 600_000
        assert w.last_daily_claim_date == "2026-12-27"

        # Same local day: blocked
        assert wallets.can_claim_daily(w, utc_offset=420, now=t_before_midnight) is False

        # Spoofing to UTC+13 (offset=-780) where 06:55 UTC is Dec 28 19:55: STILL blocked!
        assert wallets.can_claim_daily(w, utc_offset=-780, now=t_before_midnight) is False

        # Spoofing backwards to UTC-12 (offset=720) where it's Dec 27: STILL blocked!
        assert wallets.can_claim_daily(w, utc_offset=720, now=t_before_midnight) is False

        # 10 minutes later: Dec 28, 2026 00:05 MST (07:05 UTC) in the user's real timezone -> ALLOWED!
        t_after_midnight = datetime(2026, 12, 28, 7, 5, tzinfo=timezone.utc)
        assert wallets.can_claim_daily(w, utc_offset=420, now=t_after_midnight) is True
        wallets.apply_daily_claim(w, utc_offset=420, now=t_after_midnight)
        assert w.balance_cents == 700_000
        assert w.last_daily_claim_date == "2026-12-28"


def test_versus_bots_mode_and_leave_mid_hand_settles_bankroll(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)

    # Create a Versus Bots table with 3 bots (starts immediately in playing/betting)
    created = alice_client.post(
        "/api/blackjack/solo",
        json={"botCount": 3},
        headers=alice_headers,
    )
    assert created.status_code == 201
    room = created.get_json()["room"]
    code = room["code"]
    assert room["mode"] == "solo"
    assert room["botCount"] == 3
    assert len(room["seats"]) == 4
    assert sum(1 for s in room["seats"] if s["isBot"]) == 3

    # Rig a solo 1v1 hand where Alice bets $500, gets 20 vs dealer 18, and leaves mid-hand!
    solo_code = alice_client.post("/api/blackjack/solo", json={}, headers=alice_headers).get_json()["room"]["code"]
    row = db.session.get(Room, solo_code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "p1", "rank": "10", "suit": "spades"},
        {"id": "d1", "rank": "10", "suit": "hearts"},
        {"id": "p2", "rank": "K", "suit": "clubs"},
        {"id": "d2", "rank": "8", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 500
    row.payload = data
    db.session.commit()

    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{solo_code}/command",
            json={"action": "lock_bet"},
            headers=alice_headers,
        ).status_code
        == 200
    )
    runtime.drain_room(solo_code)
    assert db.session.get(Wallet, "account:1").balance_cents == 450_000  # $500 wager deducted

    # Alice leaves mid-hand -> auto-stands 20 vs dealer 18 -> wins +$500 -> bankroll settles to $5,500!
    leave_resp = alice_client.post(
        f"/api/blackjack/rooms/{solo_code}/command",
        json={"action": "leave"},
        headers=alice_headers,
    )
    assert leave_resp.status_code == 200
    assert leave_resp.get_json()["room"]["wallet"]["balance"] == 5500.0
    assert db.session.get(Wallet, "account:1").balance_cents == 550_000
    assert db.session.get(Room, solo_code).status == "closed"
    assert HandResult.query.filter_by(room_code=solo_code, user_id=1).count() == 1


def test_online_dropin_mid_hand_leave_mid_hand_settles_and_broke_spectate(app_ctx):
    app, socketio, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    charlie_client, charlie_headers = make_client(app, user_id=3)

    code = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)

    # Rig Round 1: Alice gets 18 (bets $500), Bob gets 17 (bets $5,000 all-in), Dealer gets 20
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    # Deal order: Alice1, Bob1, DealerHole, Alice2, Bob2, DealerUp
    data["shoe"] = [
        {"id": "a1", "rank": "10", "suit": "spades"},
        {"id": "b1", "rank": "10", "suit": "clubs"},
        {"id": "d1", "rank": "10", "suit": "hearts"},
        {"id": "a2", "rank": "8", "suit": "diamonds"},
        {"id": "b2", "rank": "7", "suit": "spades"},
        {"id": "d2", "rank": "K", "suit": "clubs"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 500
    data["seats"][1]["bet"] = 5000
    row.payload = data
    db.session.commit()

    alice_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=alice_headers)
    bob_client.post(f"/api/blackjack/rooms/{code}/command", json={"action": "lock_bet"}, headers=bob_headers)
    runtime.drain_room(code)

    # Charlie drops in MID-HAND -> takes an open seat marked waitingForNextRound!
    charlie_join = charlie_client.post(
        "/api/blackjack/lobbies/join",
        json={"code": code},
        headers=charlie_headers,
    )
    assert charlie_join.status_code == 200
    c_room = charlie_join.get_json()["room"]
    assert c_room["spectating"] is False
    c_seat = next(s for s in c_room["seats"] if s["displayName"] == "Charlie")
    assert c_seat["waitingForNextRound"] is True
    assert c_seat["hands"] == []

    # Alice leaves MID-HAND -> auto-stands, Bob stands -> dealer 20 beats both!
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "leave"},
            headers=alice_headers,
        ).status_code
        == 200
    )
    assert (
        bob_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "stand"},
            headers=bob_headers,
        ).status_code
        == 200
    )
    runtime.drain_room(code)

    # Alice's wallet settled accurately to $4,500 even after leaving, and Bob hit $0!
    assert db.session.get(Wallet, "account:1").balance_cents == 450_000
    assert db.session.get(Wallet, "account:2").balance_cents == 0
    assert HandResult.query.filter_by(room_code=code, user_id=1).count() == 1
    assert HandResult.query.filter_by(room_code=code, user_id=2).count() == 1

    # Bob is at $0 and clicks Watch Table -> moves smoothly into spectator mode without closing the room!
    sio_bob = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=bob_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "2"},
        auth={"csrf_token": bob_headers["X-Blackjack-CSRF"]},
    )
    sio_bob.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    watch_resp = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "watch_table"},
        headers=bob_headers,
    )
    assert watch_resp.status_code == 200
    assert watch_resp.get_json()["room"]["spectating"] is True

    # Bob cannot create a new table while broke (< $5)
    broke_create = bob_client.post("/api/blackjack/solo", json={}, headers=bob_headers)
    assert broke_create.status_code == 400
    assert broke_create.get_json()["code"] == "INSUFFICIENT_FUNDS"

    # Bob claims Daily $1,000 while spectating, then takes an open seat again!
    assert (
        bob_client.post(
            "/api/blackjack/wallet/daily", json={"roomCode": code}, headers=bob_headers
        ).status_code
        == 200
    )
    take_resp = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "take_seat"},
        headers=bob_headers,
    )
    assert take_resp.status_code == 200
    assert take_resp.get_json()["room"]["spectating"] is False
    sio_bob.disconnect("/blackjack")


def test_disconnect_grace_timer_auto_leaves_and_settles(app_ctx):
    app, socketio, runtime = app_ctx
    app.config["BLACKJACK_DISCONNECT_LEAVE_SECONDS"] = 0.05

    alice_client, alice_headers = make_client(app, user_id=1)
    code = alice_client.post("/api/blackjack/lobbies", json={}, headers=alice_headers).get_json()["room"]["code"]

    sio = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
        auth={"csrf_token": alice_headers["X-Blackjack-CSRF"]},
    )
    assert sio.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)["room"]["code"] == code
    sio.disconnect("/blackjack")

    assert (code, "account:1") in runtime.seat_departures
    deadline = runtime.seat_departures[(code, "account:1")]
    runtime.tick(now=deadline + 0.1)
    assert db.session.get(Room, code).status == "closed"


def test_solo_disconnect_keeps_table_open_for_reconnect(app_ctx):
    app, socketio, runtime = app_ctx
    app.config["BLACKJACK_DISCONNECT_LEAVE_SECONDS"] = 0.05

    alice_client, alice_headers = make_client(app, user_id=1)

    # 1. Solo 1v1 mid-hand: disconnecting socket (e.g. mobile tab/app switch or screen lock)
    #    must NOT schedule auto-leave or close the table.
    solo_code = alice_client.post("/api/blackjack/solo", json={}, headers=alice_headers).get_json()["room"]["code"]
    row = db.session.get(Room, solo_code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "K", "suit": "clubs"},
        {"id": "s1-c4", "rank": "8", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 200
    row.payload = data
    db.session.commit()
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{solo_code}/command",
            json={"action": "lock_bet"},
            headers=alice_headers,
        ).status_code
        == 200
    )
    runtime.drain_room(solo_code)
    assert db.session.get(Room, solo_code).payload["phase"] == "player_turn"

    sio_solo = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
        auth={"csrf_token": alice_headers["X-Blackjack-CSRF"]},
    )
    assert (
        sio_solo.emit("blackjack:join", {"code": solo_code}, namespace="/blackjack", callback=True)["room"]["code"]
        == solo_code
    )
    sio_solo.disconnect("/blackjack")

    assert (solo_code, "account:1") not in runtime.seat_departures
    assert solo_code in runtime.room_last_poll
    runtime.tick(now=runtime.room_last_poll[solo_code] + 60.0)
    solo_row = db.session.get(Room, solo_code)
    assert solo_row.status == "playing"
    assert solo_row.payload["closed"] is False
    assert solo_row.payload["phase"] == "player_turn"

    # Returning to the tab polls and reconnects cleanly, then finishes the hand
    resumed = alice_client.get(f"/api/blackjack/rooms/{solo_code}", headers=alice_headers)
    assert resumed.status_code == 200
    assert resumed.get_json()["room"]["phase"] == "player_turn"
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{solo_code}/command",
            json={"action": "stand"},
            headers=alice_headers,
        ).status_code
        == 200
    )
    runtime.drain_room(solo_code)
    assert db.session.get(Room, solo_code).payload["phase"] == "settled"
    assert db.session.get(Wallet, "account:1").balance_cents == 520_000

    # Explicit leave still closes the solo room immediately
    leave_resp = alice_client.post(
        f"/api/blackjack/rooms/{solo_code}/command",
        json={"action": "leave"},
        headers=alice_headers,
    )
    assert leave_resp.status_code == 200
    assert db.session.get(Room, solo_code).status == "closed"

    # 2. Versus Bots (mode="solo", botCount=2) also stays open across disconnects
    bots_code = (
        alice_client.post("/api/blackjack/solo", json={"botCount": 2}, headers=alice_headers)
        .get_json()["room"]["code"]
    )
    sio_bots = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
        auth={"csrf_token": alice_headers["X-Blackjack-CSRF"]},
    )
    assert (
        sio_bots.emit("blackjack:join", {"code": bots_code}, namespace="/blackjack", callback=True)["room"]["code"]
        == bots_code
    )
    sio_bots.disconnect("/blackjack")

    assert (bots_code, "account:1") not in runtime.seat_departures
    runtime.tick(now=runtime.room_last_poll[bots_code] + 60.0)
    assert db.session.get(Room, bots_code).status == "playing"
    assert alice_client.get(f"/api/blackjack/rooms/{bots_code}", headers=alice_headers).status_code == 200
