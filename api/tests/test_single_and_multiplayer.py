"""Integration tests for single-player & multiplayer lifecycles, receipts, and Socket.IO."""

from blackjack_server.models import HandResult, Room, db
from conftest import make_client


def _play_round_to_settlement(client, headers, runtime, code: str):
    """Place/lock a bet, deal, stand on any player turns, and drain to settled."""
    res = client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=headers,
    )
    assert res.status_code == 200
    runtime.drain_room(code)

    for _ in range(10):
        room = client.get(f"/api/blackjack/rooms/{code}", headers=headers).get_json()["room"]
        if room["phase"] == "settled":
            return room
        if room["phase"] == "insurance":
            r = client.post(
                f"/api/blackjack/rooms/{code}/command",
                json={"action": "insurance_decline"},
                headers=headers,
            )
            assert r.status_code == 200
            runtime.drain_room(code)
        elif room["phase"] == "player_turn":
            r = client.post(
                f"/api/blackjack/rooms/{code}/command",
                json={"action": "stand"},
                headers=headers,
            )
            assert r.status_code == 200
            runtime.drain_room(code)
        else:
            runtime.drain_room(code)
    raise AssertionError("Round did not settle within 10 iterations")


def test_solo_guest_and_signed_in_persistence_and_receipts(app_ctx):
    app, _, runtime = app_ctx

    # 1. Guest solo plays and persists in active rooms, but does NOT write HandResult
    guest_client, guest_headers = make_client(app, user_id=None)
    create_resp = guest_client.post(
        "/api/blackjack/solo",
        json={"bankroll": 1000},
        headers=guest_headers,
    )
    assert create_resp.status_code == 201
    guest_room = create_resp.get_json()["room"]
    code = guest_room["code"]
    assert guest_room["mode"] == "solo"
    assert "shoe" not in guest_room

    # Active rooms lists guest's solo table
    active = guest_client.get("/api/blackjack/active", headers=guest_headers).get_json()["rooms"]
    assert any(r["code"] == code for r in active)

    # Idempotent chip bet via actionId
    r1 = guest_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "add_chip", "amount": 25, "actionId": "act-chip-1"},
        headers=guest_headers,
    )
    assert r1.status_code == 200
    assert r1.get_json()["room"]["seats"][0]["bet"] == 75

    # Exact replay with same actionId is a safe no-op
    r2 = guest_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "add_chip", "amount": 25, "actionId": "act-chip-1"},
        headers=guest_headers,
    )
    assert r2.status_code == 200
    assert r2.get_json()["room"]["seats"][0]["bet"] == 75

    # Conflicting payload with same actionId returns 409
    r_conflict = guest_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "add_chip", "amount": 100, "actionId": "act-chip-1"},
        headers=guest_headers,
    )
    assert r_conflict.status_code == 409

    # Stale revision returns 409 STALE_STATE with latest room snapshot
    r_stale = guest_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "clear_bet", "revision": 0},
        headers=guest_headers,
    )
    assert r_stale.status_code == 409
    assert r_stale.get_json()["code"] == "STALE_STATE"
    assert r_stale.get_json()["state"]["code"] == code

    settled = _play_round_to_settlement(guest_client, guest_headers, runtime, code)
    assert settled["phase"] == "settled"
    assert settled["roundNumber"] == 1
    assert HandResult.query.count() == 0  # Guests never record account results

    # Leaving solo room closes it and removes it from active list
    leave_resp = guest_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "leave"},
        headers=guest_headers,
    )
    assert leave_resp.status_code == 200
    active_after = guest_client.get("/api/blackjack/active", headers=guest_headers).get_json()["rooms"]
    assert not any(r["code"] == code for r in active_after)

    # 2. Signed-in solo records HandResult automatically on settlement
    alice_client, alice_headers = make_client(app, user_id=1)
    alice_room = alice_client.post(
        "/api/blackjack/solo",
        json={"bankroll": 2500},
        headers=alice_headers,
    ).get_json()["room"]
    settled_alice = _play_round_to_settlement(
        alice_client, alice_headers, runtime, alice_room["code"]
    )
    assert settled_alice["roundNumber"] == 1
    assert HandResult.query.filter_by(user_id=1, mode="solo").count() == 1


def test_multiplayer_lobby_transfer_play_spectate_and_socketio(app_ctx):
    app, socketio, runtime = app_ctx

    # Alice creates a 3-seat lobby as a guest first, then signs in — seat upgrades in-place!
    alice_client, alice_headers = make_client(app, user_id=None)
    lobby = alice_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 3, "bankroll": 1000, "guestName": "GuestAlice"},
        headers=alice_headers,
    ).get_json()["room"]
    code = lobby["code"]
    assert lobby["status"] == "lobby"
    assert len(lobby["seats"]) == 1

    # Upgrade Alice's browser session to signed-in user 1
    alice_headers["X-Test-User"] = "1"
    sess_resp = alice_client.get("/api/blackjack/session", headers=alice_headers)
    assert sess_resp.status_code == 200
    assert sess_resp.get_json()["user"]["username"] == "Alice"

    upgraded = alice_client.get(f"/api/blackjack/rooms/{code}", headers=alice_headers).get_json()["room"]
    assert len(upgraded["seats"]) == 1
    assert upgraded["seats"][0]["displayName"] == "Alice"
    assert upgraded["isHost"] is True

    # Bob joins the lobby
    bob_client, bob_headers = make_client(app, user_id=2)
    joined = bob_client.post(
        "/api/blackjack/lobbies/join",
        json={"code": code},
        headers=bob_headers,
    ).get_json()["room"]
    assert len(joined["seats"]) == 2
    assert joined["isHost"] is False

    # Socket.IO subscription works for Alice
    sio_client = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
    )
    assert sio_client.is_connected("/blackjack")
    ack = sio_client.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    assert ack["room"]["code"] == code

    # Host starts with fillBots=True -> 2 humans + 1 bot = 3 seats
    started = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "start", "fillBots": True},
        headers=alice_headers,
    ).get_json()["room"]
    assert started["status"] == "playing"
    assert len(started["seats"]) == 3
    assert sum(1 for s in started["seats"] if s["isBot"]) == 1

    # Charlie (not seated) can spectate the started online table safely
    charlie_client, charlie_headers = make_client(app, user_id=3)
    spec_view = charlie_client.get(
        f"/api/blackjack/rooms/{code}", headers=charlie_headers
    ).get_json()["room"]
    assert spec_view["spectating"] is True
    assert spec_view["actionTokens"] == {}

    # Both Alice & Bob lock their bets -> round deals and plays out
    assert alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    ).status_code == 200
    assert bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=bob_headers,
    ).status_code == 200
    runtime.drain_room(code)

    # Both humans act (decline insurance if offered, stand on their turn)
    for _ in range(15):
        state_a = alice_client.get(f"/api/blackjack/rooms/{code}", headers=alice_headers).get_json()["room"]
        if state_a["phase"] == "settled":
            break
        if state_a["phase"] == "insurance":
            for c, h in ((alice_client, alice_headers), (bob_client, bob_headers)):
                c.post(
                    f"/api/blackjack/rooms/{code}/command",
                    json={"action": "insurance_decline"},
                    headers=h,
                )
            runtime.drain_room(code)
        elif state_a["phase"] == "player_turn":
            active = state_a["seats"][state_a["activeSeatIndex"]]
            if active["displayName"] == "Alice":
                alice_client.post(
                    f"/api/blackjack/rooms/{code}/command",
                    json={"action": "stand"},
                    headers=alice_headers,
                )
            elif active["displayName"] == "Bob":
                bob_client.post(
                    f"/api/blackjack/rooms/{code}/command",
                    json={"action": "stand"},
                    headers=bob_headers,
                )
            runtime.drain_room(code)
        else:
            runtime.drain_room(code)

    final_state = alice_client.get(f"/api/blackjack/rooms/{code}", headers=alice_headers).get_json()["room"]
    assert final_state["phase"] == "settled"

    # Both Alice and Bob have online HandResult rows recorded server-side
    assert HandResult.query.filter_by(user_id=1, mode="online", room_code=code).count() == 1
    assert HandResult.query.filter_by(user_id=2, mode="online", room_code=code).count() == 1

    # Bob leaves active table -> his seat becomes a bot, Alice's table stays open
    bob_leave = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "leave"},
        headers=bob_headers,
    )
    assert bob_leave.status_code == 200
    row = db.session.get(Room, code)
    assert row.status == "playing"
    assert row.payload["seats"][1]["isBot"] is True

    sio_client.disconnect("/blackjack")
