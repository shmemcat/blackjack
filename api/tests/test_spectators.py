"""Tests for live online spectator visibility, profile icons, deduping, and broadcasts."""

from __future__ import annotations

from collections import OrderedDict
from types import SimpleNamespace

from blackjack_server.models import Wallet, db
from blackjack_server.runtime import MAX_ACTOR_PREF_ENTRIES
from conftest import DELETE_TOKEN, make_client


def _connect_socket(app, socketio, client, headers, user_id=None):
    sock_headers = {"Origin": "http://localhost:3005"}
    if user_id is not None:
        sock_headers["X-Test-User"] = str(user_id)
    return socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=client,
        headers=sock_headers,
        auth={"csrf_token": headers["X-Blackjack-CSRF"]},
    )


def _latest_state(sio):
    received = sio.get_received("/blackjack")
    states = [evt["args"][0] for evt in received if evt["name"] == "blackjack:state"]
    return states[-1] if states else None


def test_spectators_signed_in_profile_icons_you_flag_sorting_and_no_leaks(app_ctx):
    app, socketio, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    dana_client, dana_headers = make_client(app, user_id=4)

    code = alice_client.post(
        "/api/blackjack/lobbies", json={}, headers=alice_headers
    ).get_json()["room"]["code"]

    # Make Bob and Dana broke so they open as spectators when joining
    with app.app_context():
        for uid in (2, 4):
            w = db.session.get(Wallet, f"account:{uid}")
            if w is None:
                bob_client.get("/api/blackjack/session", headers=bob_headers)
                dana_client.get("/api/blackjack/session", headers=dana_headers)
                w = db.session.get(Wallet, f"account:{uid}")
            w.balance_cents = 0
        db.session.commit()

    sio_alice = _connect_socket(app, socketio, alice_client, alice_headers, user_id=1)
    ack_alice = sio_alice.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    assert ack_alice["room"]["spectators"] == {"users": [], "guestCount": 0}
    sio_alice.get_received("/blackjack")  # clear queue

    # Dana (icon: gem) subscribes as spectator
    sio_dana = _connect_socket(app, socketio, dana_client, dana_headers, user_id=4)
    ack_dana = sio_dana.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    assert ack_dana["room"]["spectating"] is True
    assert ack_dana["room"]["spectators"] == {
        "users": [{"name": "Dana", "icon": "gem", "you": True}],
        "guestCount": 0,
    }

    alice_state = _latest_state(sio_alice)
    assert alice_state is not None
    assert alice_state["spectators"] == {
        "users": [{"name": "Dana", "icon": "gem", "you": False}],
        "guestCount": 0,
    }

    # Bob (icon: cat) subscribes as spectator -> Alice sees [Bob, Dana], Dana sees [Dana (you), Bob]
    sio_dana.get_received("/blackjack")
    sio_bob = _connect_socket(app, socketio, bob_client, bob_headers, user_id=2)
    ack_bob = sio_bob.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    assert ack_bob["room"]["spectators"] == {
        "users": [
            {"name": "Bob", "icon": "cat", "you": True},
            {"name": "Dana", "icon": "gem", "you": False},
        ],
        "guestCount": 0,
    }

    alice_state = _latest_state(sio_alice)
    assert alice_state["spectators"] == {
        "users": [
            {"name": "Bob", "icon": "cat", "you": False},
            {"name": "Dana", "icon": "gem", "you": False},
        ],
        "guestCount": 0,
    }
    dana_state = _latest_state(sio_dana)
    assert dana_state["spectators"] == {
        "users": [
            {"name": "Dana", "icon": "gem", "you": True},
            {"name": "Bob", "icon": "cat", "you": False},
        ],
        "guestCount": 0,
    }

    # Invariant: runtime.spectators values remain 2-tuples (code, actor_key)
    for entry in runtime.spectators.values():
        assert isinstance(entry, tuple) and len(entry) == 2

    # Security: never leak actorKey, guestKey, or userId in spectators or room view
    serialized = str(alice_state)
    assert "actorKey" not in serialized
    assert "guestKey" not in serialized
    assert "userId" not in serialized
    assert "account:" not in serialized
    for spec in alice_state["spectators"]["users"]:
        assert set(spec.keys()) == {"name", "icon", "you"}

    sio_bob.disconnect("/blackjack")
    sio_dana.disconnect("/blackjack")
    sio_alice.disconnect("/blackjack")


def test_spectators_guest_count_and_multitab_deduplication(app_ctx):
    app, socketio, _ = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    guest1_client, guest1_headers = make_client(app, user_id=None)
    guest2_client, guest2_headers = make_client(app, user_id=None)

    code = alice_client.post(
        "/api/blackjack/lobbies", json={}, headers=alice_headers
    ).get_json()["room"]["code"]

    sio_alice = _connect_socket(app, socketio, alice_client, alice_headers, user_id=1)
    sio_alice.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    sio_alice.get_received("/blackjack")

    # Bob opens TWO tabs as spectator -> deduplicated to 1 user
    sio_bob_1 = _connect_socket(app, socketio, bob_client, bob_headers, user_id=2)
    sio_bob_1.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    sio_bob_2 = _connect_socket(app, socketio, bob_client, bob_headers, user_id=2)
    sio_bob_2.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)

    # Guest 1 opens TWO tabs, Guest 2 opens ONE tab -> guestCount is 2
    sio_g1_a = _connect_socket(app, socketio, guest1_client, guest1_headers)
    sio_g1_a.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    sio_g1_b = _connect_socket(app, socketio, guest1_client, guest1_headers)
    sio_g1_b.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    sio_g2 = _connect_socket(app, socketio, guest2_client, guest2_headers)
    sio_g2.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)

    alice_state = _latest_state(sio_alice)
    assert alice_state["spectators"] == {
        "users": [{"name": "Bob", "icon": "cat", "you": False}],
        "guestCount": 2,
    }

    # Closing one duplicate tab of Guest 1 keeps guestCount == 2; closing second drops it to 1
    sio_alice.get_received("/blackjack")
    sio_g1_a.disconnect("/blackjack")
    assert _latest_state(sio_alice)["spectators"]["guestCount"] == 2

    sio_alice.get_received("/blackjack")
    sio_g1_b.disconnect("/blackjack")
    assert _latest_state(sio_alice)["spectators"]["guestCount"] == 1

    # Closing one duplicate tab of Bob keeps Bob watching; closing second removes Bob
    sio_alice.get_received("/blackjack")
    sio_bob_1.disconnect("/blackjack")
    assert len(_latest_state(sio_alice)["spectators"]["users"]) == 1

    sio_alice.get_received("/blackjack")
    sio_bob_2.disconnect("/blackjack")
    assert _latest_state(sio_alice)["spectators"] == {"users": [], "guestCount": 1}

    sio_g2.disconnect("/blackjack")
    assert _latest_state(sio_alice)["spectators"] == {"users": [], "guestCount": 0}
    sio_alice.disconnect("/blackjack")


def test_watch_table_take_seat_switch_room_and_delete_broadcasts(app_ctx):
    app, socketio, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    charlie_client, charlie_headers = make_client(app, user_id=3)

    code_a = alice_client.post(
        "/api/blackjack/lobbies", json={}, headers=alice_headers
    ).get_json()["room"]["code"]
    code_b = charlie_client.post(
        "/api/blackjack/lobbies", json={}, headers=charlie_headers
    ).get_json()["room"]["code"]

    # Bob joins Room A as a seated player
    assert (
        bob_client.post(
            "/api/blackjack/lobbies/join", json={"code": code_a}, headers=bob_headers
        ).status_code
        == 200
    )

    sio_alice = _connect_socket(app, socketio, alice_client, alice_headers, user_id=1)
    sio_alice.emit("blackjack:join", {"code": code_a}, namespace="/blackjack", callback=True)
    sio_bob = _connect_socket(app, socketio, bob_client, bob_headers, user_id=2)
    sio_bob.emit("blackjack:join", {"code": code_a}, namespace="/blackjack", callback=True)
    sio_charlie = _connect_socket(app, socketio, charlie_client, charlie_headers, user_id=3)
    sio_charlie.emit("blackjack:join", {"code": code_b}, namespace="/blackjack", callback=True)

    sio_alice.get_received("/blackjack")
    sio_bob.get_received("/blackjack")
    sio_charlie.get_received("/blackjack")

    # 1. Bob runs watch_table -> moves from seated to spectator with live broadcast to Alice & Bob
    watch_resp = bob_client.post(
        f"/api/blackjack/rooms/{code_a}/command",
        json={"action": "watch_table"},
        headers=bob_headers,
    )
    assert watch_resp.status_code == 200
    assert watch_resp.get_json()["room"]["spectators"] == {
        "users": [{"name": "Bob", "icon": "cat", "you": True}],
        "guestCount": 0,
    }
    assert _latest_state(sio_alice)["spectators"] == {
        "users": [{"name": "Bob", "icon": "cat", "you": False}],
        "guestCount": 0,
    }
    assert _latest_state(sio_bob)["spectators"] == {
        "users": [{"name": "Bob", "icon": "cat", "you": True}],
        "guestCount": 0,
    }

    # 2. Bob takes a seat again -> live broadcast clears spectators
    sio_alice.get_received("/blackjack")
    take_resp = bob_client.post(
        f"/api/blackjack/rooms/{code_a}/command",
        json={"action": "take_seat"},
        headers=bob_headers,
    )
    assert take_resp.status_code == 200
    assert take_resp.get_json()["room"]["spectators"] == {"users": [], "guestCount": 0}
    assert _latest_state(sio_alice)["spectators"] == {"users": [], "guestCount": 0}

    # 3. Bob watches Room A, then switches socket to watch Room B -> Room A clears, Room B adds Bob
    bob_client.post(
        f"/api/blackjack/rooms/{code_a}/command",
        json={"action": "watch_table"},
        headers=bob_headers,
    )
    sio_alice.get_received("/blackjack")
    sio_charlie.get_received("/blackjack")

    ack_b = sio_bob.emit("blackjack:join", {"code": code_b}, namespace="/blackjack", callback=True)
    assert ack_b["room"]["spectating"] is True
    assert ack_b["room"]["spectators"] == {
        "users": [{"name": "Bob", "icon": "cat", "you": True}],
        "guestCount": 0,
    }
    assert _latest_state(sio_alice)["spectators"] == {"users": [], "guestCount": 0}
    assert _latest_state(sio_charlie)["spectators"] == {
        "users": [{"name": "Bob", "icon": "cat", "you": False}],
        "guestCount": 0,
    }

    # 4. Bob's account is deleted while spectating Room B -> Charlie immediately sees Bob removed
    sio_charlie.get_received("/blackjack")
    sio_bob.get_received("/blackjack")
    del_resp = alice_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 2, "request_id": "del-spec-bob"},
        headers={
            "X-Cards-Service": "accounts",
            "Authorization": f"Bearer {DELETE_TOKEN}",
        },
    )
    assert del_resp.status_code == 200
    assert "account:2" not in runtime.actor_profiles
    assert _latest_state(sio_charlie)["spectators"] == {"users": [], "guestCount": 0}
    assert not sio_bob.is_connected("/blackjack")
    assert any(
        evt["name"] == "blackjack:removed"
        and evt["args"][0].get("reason") == "account_deleted"
        for evt in sio_bob.queue
    )

    sio_alice.disconnect("/blackjack")
    sio_charlie.disconnect("/blackjack")


def test_solo_room_always_returns_empty_spectators(app_ctx):
    app, _, _ = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    solo_room = alice_client.post(
        "/api/blackjack/solo", json={"botCount": 2}, headers=alice_headers
    ).get_json()["room"]
    assert solo_room["spectators"] == {"users": [], "guestCount": 0}


def test_actor_profiles_lru_bounded_preserves_active_and_prunes_on_disconnect_and_cleanup(
    app_ctx,
):
    app, socketio, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    assert isinstance(runtime.actor_profiles, OrderedDict)

    code = alice_client.post(
        "/api/blackjack/lobbies", json={}, headers=alice_headers
    ).get_json()["room"]["code"]

    # Connect Alice (seated) and Bob (spectating across two tabs)
    sio_alice = _connect_socket(app, socketio, alice_client, alice_headers, user_id=1)
    sio_alice.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    sio_bob_1 = _connect_socket(app, socketio, bob_client, bob_headers, user_id=2)
    sio_bob_1.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    sio_bob_2 = _connect_socket(app, socketio, bob_client, bob_headers, user_id=2)
    sio_bob_2.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)

    assert "account:1" in runtime.actor_profiles
    assert "account:2" in runtime.actor_profiles

    # Flood past MAX_ACTOR_PREF_ENTRIES with inactive users
    flood_total = MAX_ACTOR_PREF_ENTRIES + 80
    for i in range(flood_total):
        uid = 10_000 + i
        runtime._remember_actor_profile(
            {
                "key": f"account:{uid}",
                "user": SimpleNamespace(username=f"Visitor{i}", profile_icon="star"),
            }
        )

    assert len(runtime.actor_profiles) == MAX_ACTOR_PREF_ENTRIES
    # Active connected player (Alice) and active spectator (Bob) must never be evicted
    assert "account:1" in runtime.actor_profiles
    assert "account:2" in runtime.actor_profiles
    # Oldest inactive visitors were evicted; newest inactive visitors retained
    assert "account:10000" not in runtime.actor_profiles
    assert f"account:{10_000 + flood_total - 1}" in runtime.actor_profiles

    # Closing one of Bob's two tabs keeps Bob's profile; closing the second prunes it
    sio_bob_1.disconnect("/blackjack")
    assert "account:2" in runtime.actor_profiles
    sio_bob_2.disconnect("/blackjack")
    assert "account:2" not in runtime.actor_profiles

    # cleanup_storage prunes all remaining inactive profiles while keeping connected Alice
    runtime.cleanup_storage()
    assert list(runtime.actor_profiles.keys()) == ["account:1"]

    sio_alice.disconnect("/blackjack")
    assert "account:1" not in runtime.actor_profiles
