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

    # Active rooms is always empty (Tables in Progress removed)
    active = guest_client.get("/api/blackjack/active", headers=guest_headers).get_json()["rooms"]
    assert active == []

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

    # Alice creates a 6-seat drop-in online table (starts immediately in playing/betting)
    alice_client, alice_headers = make_client(app, user_id=1)
    table = alice_client.post(
        "/api/blackjack/lobbies",
        json={},
        headers=alice_headers,
    ).get_json()["room"]
    code = table["code"]
    assert table["status"] == "playing"
    assert table["phase"] == "betting"
    assert table["capacity"] == 6
    assert len(table["seats"]) == 1
    assert table["isHost"] is True

    # Bob drops into the online table
    bob_client, bob_headers = make_client(app, user_id=2)
    joined = bob_client.post(
        "/api/blackjack/lobbies/join",
        json={"code": code},
        headers=bob_headers,
    ).get_json()["room"]
    assert len(joined["seats"]) == 2
    assert joined["isHost"] is False
    assert joined["openSeats"] == 4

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

    # Charlie (not seated) can spectate the online table safely
    charlie_client, charlie_headers = make_client(app, user_id=3)
    spec_view = charlie_client.get(
        f"/api/blackjack/rooms/{code}", headers=charlie_headers
    ).get_json()["room"]
    assert spec_view["spectating"] is True
    assert set(spec_view["actionTokens"]) == {"take_seat"}
    assert isinstance(spec_view["actionTokens"]["take_seat"], str)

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

    # Bob leaves settled table -> his seat is freed (no bot replacement!), Alice's table stays open
    bob_leave = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "leave"},
        headers=bob_headers,
    )
    assert bob_leave.status_code == 200
    row = db.session.get(Room, code)
    assert row.status == "playing"
    assert [s["displayName"] for s in row.payload["seats"]] == ["Alice"]

    sio_client.disconnect("/blackjack")


def _play_two_human_round_to_settlement(
    alice_client, alice_headers, bob_client, bob_headers, runtime, code: str
):
    """Play out an already-dealing or active round for Alice & Bob until settled."""
    runtime.drain_room(code)
    for _ in range(20):
        state_a = alice_client.get(
            f"/api/blackjack/rooms/{code}", headers=alice_headers
        ).get_json()["room"]
        if state_a["phase"] == "settled":
            return state_a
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
    raise AssertionError("Multiplayer round did not settle within 20 iterations")


def test_online_next_hand_and_rebet_are_per_seat_asynchronous(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    code = alice_client.post(
        "/api/blackjack/lobbies",
        json={},
        headers=alice_headers,
    ).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)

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

    settled_alice = _play_two_human_round_to_settlement(
        alice_client, alice_headers, bob_client, bob_headers, runtime, code
    )
    settled_bob = bob_client.get(
        f"/api/blackjack/rooms/{code}", headers=bob_headers
    ).get_json()["room"]
    assert settled_alice["phase"] == "settled"
    assert settled_bob["phase"] == "settled"
    assert settled_alice["seats"][0]["betLocked"] is False
    assert settled_bob["seats"][1]["betLocked"] is False

    bob_settled_dealer_ids = [c["id"] for c in settled_bob["dealer"]["cards"]]
    bob_settled_event_id = settled_bob["lastEvent"]["id"]
    bob_stale_revision = settled_bob["revision"]
    bob_stale_next_token = settled_bob["actionTokens"]["next_round"]

    # Alice pushes Next Hand -> ONLY Alice moves to the betting screen
    alice_next = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "next_round", "autoRebet": False},
        headers=alice_headers,
    )
    assert alice_next.status_code == 200
    alice_betting = alice_next.get_json()["room"]
    assert alice_betting["phase"] == "betting"
    assert alice_betting["dealer"]["cards"] == []
    assert alice_betting["seats"][0]["hands"] == []

    # Bob stays on the settled Round 1 results screen
    bob_still_settled = bob_client.get(
        f"/api/blackjack/rooms/{code}", headers=bob_headers
    ).get_json()["room"]
    assert bob_still_settled["phase"] == "settled"
    assert bob_still_settled["roundNumber"] == 1
    assert [c["id"] for c in bob_still_settled["dealer"]["cards"]] == bob_settled_dealer_ids
    assert bob_still_settled["seats"][1]["hands"]
    assert bob_still_settled["seats"][1]["betLocked"] is False

    # Bob cannot modify chips directly while still reviewing the previous settled hand
    assert bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "add_chip", "amount": 25},
        headers=bob_headers,
    ).status_code == 409

    # Alice adjusts her wager; Bob's settled view and lastEvent remain undisturbed
    alice_chip = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "add_chip", "amount": 25},
        headers=alice_headers,
    )
    assert alice_chip.status_code == 200
    assert alice_chip.get_json()["room"]["seats"][0]["bet"] == 75
    bob_after_alice_chip = bob_client.get(
        f"/api/blackjack/rooms/{code}", headers=bob_headers
    ).get_json()["room"]
    assert bob_after_alice_chip["phase"] == "settled"
    assert bob_after_alice_chip["lastEvent"]["id"] == bob_settled_event_id

    # Bob pushes Rebet using his pre-Alice revision & actionToken -> succeeds without 409,
    # locks his bet, and keeps him on the settled results screen waiting for Alice!
    bob_rebet = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "next_round",
            "autoRebet": True,
            "revision": bob_stale_revision,
            "actionToken": bob_stale_next_token,
        },
        headers=bob_headers,
    )
    assert bob_rebet.status_code == 200
    bob_waiting = bob_rebet.get_json()["room"]
    assert bob_waiting["phase"] == "settled"
    assert bob_waiting["roundNumber"] == 1
    assert [c["id"] for c in bob_waiting["dealer"]["cards"]] == bob_settled_dealer_ids
    assert bob_waiting["seats"][1]["betLocked"] is True

    # Alice on the betting screen sees Bob's bet locked
    alice_sees_bob_locked = alice_client.get(
        f"/api/blackjack/rooms/{code}", headers=alice_headers
    ).get_json()["room"]
    assert alice_sees_bob_locked["phase"] == "betting"
    assert alice_sees_bob_locked["seats"][1]["betLocked"] is True

    # Bob cannot click next_round again once his rebet is locked
    assert bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "next_round", "autoRebet": False},
        headers=bob_headers,
    ).status_code == 409

    # Alice locks her $75 bet -> BOTH Alice and Bob transition into Round 2 dealing
    alice_lock = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    )
    assert alice_lock.status_code == 200
    assert alice_lock.get_json()["room"]["phase"] == "dealing"
    assert alice_lock.get_json()["room"]["roundNumber"] == 2

    bob_dealing = bob_client.get(
        f"/api/blackjack/rooms/{code}", headers=bob_headers
    ).get_json()["room"]
    assert bob_dealing["phase"] == "dealing"
    assert bob_dealing["roundNumber"] == 2


def test_online_rebet_first_stays_on_settled_and_peer_leave_unblocks_deal(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    charlie_client, charlie_headers = make_client(app, user_id=3)

    code = alice_client.post(
        "/api/blackjack/lobbies",
        json={},
        headers=alice_headers,
    ).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)

    alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    )
    bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=bob_headers,
    )
    _play_two_human_round_to_settlement(
        alice_client, alice_headers, bob_client, bob_headers, runtime, code
    )

    # Alice pushes Rebet first -> Alice stays on settled results with betLocked=True,
    # Bob stays on settled results with betLocked=False, spectator stays on settled too.
    alice_rebet = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "next_round", "autoRebet": True},
        headers=alice_headers,
    )
    assert alice_rebet.status_code == 200
    alice_view = alice_rebet.get_json()["room"]
    assert alice_view["phase"] == "settled"
    assert alice_view["seats"][0]["betLocked"] is True
    assert alice_view["seats"][0]["hands"]

    bob_view = bob_client.get(
        f"/api/blackjack/rooms/{code}", headers=bob_headers
    ).get_json()["room"]
    assert bob_view["phase"] == "settled"
    assert bob_view["seats"][1]["betLocked"] is False

    spec_view = charlie_client.get(
        f"/api/blackjack/rooms/{code}", headers=charlie_headers
    ).get_json()["room"]
    assert spec_view["spectating"] is True
    assert spec_view["phase"] == "settled"

    # Bob leaves -> converts to bot and immediately unblocks Round 2 deal for Alice
    assert bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "leave"},
        headers=bob_headers,
    ).status_code == 200

    alice_round2 = alice_client.get(
        f"/api/blackjack/rooms/{code}", headers=alice_headers
    ).get_json()["room"]
    assert alice_round2["phase"] == "dealing"
    assert alice_round2["roundNumber"] == 2


def test_online_unlock_bet_before_everyone_locks_and_rejects_after_deal(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    code = alice_client.post(
        "/api/blackjack/lobbies",
        json={},
        headers=alice_headers,
    ).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)

    # Unlocking before locking is rejected
    not_locked = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "unlock_bet"},
        headers=alice_headers,
    )
    assert not_locked.status_code == 409
    assert not_locked.get_json()["code"] == "INVALID_STATE"

    # Alice locks her $50 bet while Bob has not locked yet
    alice_locked = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    )
    assert alice_locked.status_code == 200
    alice_locked_room = alice_locked.get_json()["room"]
    assert alice_locked_room["phase"] == "betting"
    assert alice_locked_room["seats"][0]["betLocked"] is True
    unlock_token = alice_locked_room["actionTokens"]["unlock_bet"]
    stale_rev = alice_locked_room["revision"]

    # Bob adds a chip (bumping room revision) — Alice's unlock_bet token still works cleanly
    bob_chip = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "add_chip", "amount": 25},
        headers=bob_headers,
    )
    assert bob_chip.status_code == 200

    alice_unlocked = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "unlock_bet",
            "revision": stale_rev,
            "actionToken": unlock_token,
        },
        headers=alice_headers,
    )
    assert alice_unlocked.status_code == 200
    unlocked_room = alice_unlocked.get_json()["room"]
    assert unlocked_room["phase"] == "betting"
    assert unlocked_room["seats"][0]["betLocked"] is False
    assert unlocked_room["seats"][0]["bet"] == 50

    # Alice can modify her wager after unlocking
    alice_add = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "add_chip", "amount": 100},
        headers=alice_headers,
    )
    assert alice_add.status_code == 200
    assert alice_add.get_json()["room"]["seats"][0]["bet"] == 150

    # Alice locks again, then Bob locks -> dealing starts immediately
    alice_relock = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    )
    assert alice_relock.status_code == 200
    relock_room = alice_relock.get_json()["room"]
    relock_token = relock_room["actionTokens"]["unlock_bet"]
    relock_rev = relock_room["revision"]

    bob_lock = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=bob_headers,
    )
    assert bob_lock.status_code == 200
    assert bob_lock.get_json()["room"]["phase"] == "dealing"

    # Late unlock_bet after dealing starts fails with 409 STALE_STATE carrying the dealing room
    late_unlock = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "unlock_bet",
            "revision": relock_rev,
            "actionToken": relock_token,
        },
        headers=alice_headers,
    )
    assert late_unlock.status_code == 409
    late_body = late_unlock.get_json()
    assert late_body["code"] == "STALE_STATE"
    assert late_body["state"]["phase"] == "dealing"

    # Without revision/token, unlock_bet during dealing is rejected as INVALID_PHASE
    direct_late = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "unlock_bet"},
        headers=alice_headers,
    )
    assert direct_late.status_code == 409
    assert direct_late.get_json()["code"] == "INVALID_PHASE"

    # Finish Round 1, test unlocking a locked Rebet from the settled review screen
    _play_two_human_round_to_settlement(
        alice_client, alice_headers, bob_client, bob_headers, runtime, code
    )

    alice_rebet = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "next_round", "autoRebet": True},
        headers=alice_headers,
    )
    assert alice_rebet.status_code == 200
    rebet_room = alice_rebet.get_json()["room"]
    assert rebet_room["phase"] == "settled"
    assert rebet_room["seats"][0]["betLocked"] is True

    alice_undo_rebet = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "unlock_bet",
            "revision": rebet_room["revision"],
            "actionToken": rebet_room["actionTokens"]["unlock_bet"],
        },
        headers=alice_headers,
    )
    assert alice_undo_rebet.status_code == 200
    after_undo_rebet = alice_undo_rebet.get_json()["room"]
    assert after_undo_rebet["phase"] == "settled"
    assert after_undo_rebet["seats"][0]["betLocked"] is False

    # After undoing Rebet, Alice can open Next Hand to change her bet
    alice_next = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "next_round", "autoRebet": False},
        headers=alice_headers,
    )
    assert alice_next.status_code == 200
    assert alice_next.get_json()["room"]["phase"] == "betting"
    assert alice_next.get_json()["room"]["seats"][0]["betLocked"] is False
