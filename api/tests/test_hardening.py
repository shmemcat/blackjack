"""Tier-1 security, reliability, and parity hardening tests for the Blackjack API."""

from __future__ import annotations

from collections import deque
import time

from flask import request
import pytest

from blackjack_server.account_contracts import AccountIdentity
from blackjack_server.achievements import MAX_ACHIEVEMENT_SCORE, TOTAL_ACHIEVEMENT_COUNT
from blackjack_server.application import (
    HTTP_RATE_MAX_IPS,
    MAX_REQUEST_BYTES,
    create_app,
)
from blackjack_server.models import HandResult, PracticeStats, Room, db
from blackjack_server.time_utils import utcnow
from conftest import DELETE_TOKEN, FakeAccounts, make_client


def _make_non_testing_app(tmp_path, accounts=None, extra_config=None):
    db_file = tmp_path / "hardening_prod.sqlite"
    cfg = {
        "TESTING": False,
        "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_file.as_posix()}",
        "SECRET_KEY": "p" * 40,
        "BLACKJACK_AUTO_CREATE_SCHEMA": True,
        "BLACKJACK_START_WORKER": False,
        "BLACKJACK_REQUIRE_ACCOUNTS": True,
        "CARDS_GAME_ACCOUNT_TOKENS": {"blackjack": DELETE_TOKEN},
        "BLACKJACK_TIMINGS": {
            "tick": 0.01,
            "bot_bet": 0.0,
            "deal_shuffle": 0.0,
            "deal_step_solo": 0.0,
            "deal_step_online": 0.0,
            "deal_land": 0.0,
            "bot_turn": 0.0,
            "dealer_flip": 0.0,
            "dealer_hit": 0.0,
        },
    }
    if extra_config:
        cfg.update(extra_config)
    return create_app(cfg, accounts_provider=accounts if accounts is not None else FakeAccounts())


class CachingAccounts(FakeAccounts):
    """Test double that mirrors RemoteAccounts per-environ caching until refresh() is called."""

    def __init__(self):
        super().__init__()
        self.refresh_calls = 0

    def cookie_user(self):
        cache = request.environ.setdefault("test.cached_accounts", {})
        if "user" not in cache:
            cache["user"] = super().cookie_user()
        return cache["user"]

    def refresh(self) -> None:
        self.refresh_calls += 1
        request.environ.pop("test.cached_accounts", None)


def test_max_content_length_and_socketio_buffer_size(app_ctx):
    app, socketio, _ = app_ctx
    assert app.config["MAX_CONTENT_LENGTH"] == MAX_REQUEST_BYTES == 32768
    assert socketio.server.eio.max_http_buffer_size == 32768

    client, headers = make_client(app, user_id=1)
    oversized = '{"padding":"' + ("x" * (32768 + 256)) + '"}'
    resp = client.post(
        "/api/blackjack/solo",
        data=oversized,
        content_type="application/json",
        headers=headers,
    )
    assert resp.status_code == 413
    assert resp.get_json()["code"] == "PAYLOAD_TOO_LARGE"


def test_missing_and_bad_origin_rejected_when_not_testing(tmp_path):
    app, _ = _make_non_testing_app(tmp_path)
    with app.app_context():
        client, headers = make_client(app, user_id=1)

        # Missing Origin header on POST mutation must be rejected with 403 INVALID_ORIGIN
        no_origin = {k: v for k, v in headers.items() if k != "Origin"}
        resp = client.post("/api/blackjack/solo", json={"bankroll": 1000}, headers=no_origin)
        assert resp.status_code == 403
        assert resp.get_json()["code"] == "INVALID_ORIGIN"

        # Disallowed Origin header must also be rejected
        bad_origin = {**headers, "Origin": "https://evil.example"}
        resp2 = client.post("/api/blackjack/solo", json={"bankroll": 1000}, headers=bad_origin)
        assert resp2.status_code == 403
        assert resp2.get_json()["code"] == "INVALID_ORIGIN"

        # Allowed Origin succeeds
        ok = client.post("/api/blackjack/solo", json={"bankroll": 1000}, headers=headers)
        assert ok.status_code == 201


def test_non_ascii_and_surrogate_csrf_and_bearer_tokens_never_500(app_ctx):
    app, _, _ = app_ctx
    client, headers = make_client(app, user_id=1)

    # Non-ASCII CSRF header -> 403 CSRF_INVALID (not 500 TypeError)
    resp_non_ascii = client.post(
        "/api/blackjack/solo",
        json={"bankroll": 1000},
        headers={**headers, "X-Blackjack-CSRF": "caf\u00e9-token"},
    )
    assert resp_non_ascii.status_code == 403
    assert resp_non_ascii.get_json()["code"] == "CSRF_INVALID"

    # Lone surrogate in CSRF header -> 403 CSRF_INVALID (not 500 UnicodeEncodeError)
    surrogate_headers = {k: v for k, v in headers.items() if k != "X-Blackjack-CSRF"}
    resp_surrogate = client.post(
        "/api/blackjack/solo",
        json={"bankroll": 1000},
        headers=surrogate_headers,
        environ_base={"HTTP_X_BLACKJACK_CSRF": "bad-\ud800-token"},
    )
    assert resp_surrogate.status_code == 403
    assert resp_surrogate.get_json()["code"] == "CSRF_INVALID"

    # Non-ASCII Bearer token on internal delete-user -> 401 (not 500)
    del_non_ascii = client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 1, "request_id": "r" * 32},
        headers={"X-Cards-Service": "accounts", "Authorization": "Bearer caf\u00e9"},
    )
    assert del_non_ascii.status_code == 401

    # Lone surrogate Bearer token on internal delete-user -> 401 (not 500)
    del_surrogate = client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 1, "request_id": "r" * 32},
        headers={"X-Cards-Service": "accounts"},
        environ_base={"HTTP_AUTHORIZATION": "Bearer \ud800bad"},
    )
    assert del_surrogate.status_code == 401


def test_retry_after_header_on_429_and_http_hits_bounded_pruning(tmp_path):
    # 1. Creation rate limit 429 includes Retry-After: 60
    app, _ = _make_non_testing_app(
        tmp_path,
        extra_config={"HTTP_RATE_LIMIT": 3},
    )
    with app.app_context():
        client, headers = make_client(app, user_id=1)

        # Pre-populate http_hits with > 2048 stale IPs to verify pruning
        http_hits = app.extensions["blackjack_http_hits"]
        stale_ts = time.monotonic() - 120.0
        for i in range(HTTP_RATE_MAX_IPS + 50):
            http_hits[f"198.51.{i // 256}.{i % 256}"] = deque([stale_ts])
        assert len(http_hits) > HTTP_RATE_MAX_IPS

        # First 3 mutations succeed and prune stale IP buckets
        for _ in range(3):
            r = client.post("/api/blackjack/solo", json={"bankroll": 500}, headers=headers)
            assert r.status_code == 201
        assert len(http_hits) == 1

        # 4th mutation hits HTTP 429 with Retry-After: 60
        r4 = client.post("/api/blackjack/solo", json={"bankroll": 500}, headers=headers)
        assert r4.status_code == 429
        assert r4.headers.get("Retry-After") == "60"
        assert r4.get_json()["code"] == "RATE_LIMITED"

        # Fresh flood > 2048 IPs stays strictly bounded <= 2048
        now = time.monotonic()
        for i in range(HTTP_RATE_MAX_IPS + 25):
            http_hits[f"203.0.{i // 256}.{i % 256}"] = deque([now])
        # Request from a fresh IP triggers eviction back to <= 2048
        r_fresh = client.post(
            "/api/blackjack/solo",
            json={"bankroll": 500},
            headers=headers,
            environ_base={"REMOTE_ADDR": "192.0.2.99"},
        )
        assert r_fresh.status_code == 201
        assert len(http_hits) <= HTTP_RATE_MAX_IPS


@pytest.mark.parametrize(
    "bad_value",
    [-1, 4, 10, True, False, "abc", "1.5", "", " ", "-1", "4", "true", 1.5, None],
)
def test_trusted_proxy_hops_validation_rejects_invalid(tmp_path, bad_value):
    db_file = tmp_path / "hops_bad.sqlite"
    with pytest.raises(ValueError, match="TRUSTED_PROXY_HOPS"):
        create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_file.as_posix()}",
                "SECRET_KEY": "h" * 40,
                "BLACKJACK_START_WORKER": False,
                "TRUSTED_PROXY_HOPS": bad_value,
            }
        )


@pytest.mark.parametrize("good_value,expected", [(0, 0), (1, 1), (3, 3), ("0", 0), ("2", 2)])
def test_trusted_proxy_hops_validation_accepts_valid(tmp_path, good_value, expected):
    db_file = tmp_path / f"hops_ok_{expected}.sqlite"
    app, _ = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_file.as_posix()}",
            "SECRET_KEY": "h" * 40,
            "BLACKJACK_START_WORKER": False,
            "TRUSTED_PROXY_HOPS": good_value,
        }
    )
    assert app.config["TRUSTED_PROXY_HOPS"] == expected


def test_socketio_csrf_auth_and_mid_session_reauth_after_deletion_and_logout(tmp_path):
    accounts = CachingAccounts()
    app, socketio = _make_non_testing_app(tmp_path, accounts=accounts)
    with app.app_context():
        alice_client, alice_headers = make_client(app, user_id=1)
        csrf = alice_headers["X-Blackjack-CSRF"]
        lobby = alice_client.post(
            "/api/blackjack/lobbies",
            json={"capacity": 3, "bankroll": 1000},
            headers=alice_headers,
        ).get_json()["room"]
        code = lobby["code"]

        # Non-testing mode rejects missing CSRF auth
        sio_no_auth = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=alice_client,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
        )
        assert not sio_no_auth.is_connected("/blackjack")

        # Rejects wrong / non-ASCII CSRF token in auth
        sio_bad_csrf = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=alice_client,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            auth={"csrf_token": "caf\u00e9-\ud800"},
        )
        assert not sio_bad_csrf.is_connected("/blackjack")

        # Valid CSRF token connects cleanly
        sio_alice = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=alice_client,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            auth={"csrf_token": csrf},
        )
        assert sio_alice.is_connected("/blackjack")
        refreshes_after_connect = accounts.refresh_calls
        assert refreshes_after_connect >= 1

        ack = sio_alice.emit(
            "blackjack:join", {"code": code}, namespace="/blackjack", callback=True
        )
        assert ack["room"]["code"] == code
        assert accounts.refresh_calls > refreshes_after_connect

        # Simulate mid-session account deletion (removing user from provider + tombstone)
        accounts.users.pop(1, None)
        refreshes_before_evt = accounts.refresh_calls
        rejected_ack = sio_alice.emit(
            "blackjack:join", {"code": code}, namespace="/blackjack", callback=True
        )
        assert accounts.refresh_calls > refreshes_before_evt
        assert rejected_ack["code"] in ("AUTH_CHANGED", "ACCOUNT_DELETED")
        assert not sio_alice.is_connected("/blackjack")

        # Also verify DeletedAccount tombstone disconnects even if provider still returns cached user
        bob_client, bob_headers = make_client(app, user_id=2)
        sio_bob = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=bob_client,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "2"},
            auth={"csrf": bob_headers["X-Blackjack-CSRF"]},
        )
        assert sio_bob.is_connected("/blackjack")

        # Delete Bob via internal deletion callback while Bob is still in accounts.users
        # (sio_bob has not subscribed to a room yet, so it is still connected until its next event)
        del_resp = bob_client.post(
            "/_internal/games/v1/blackjack/delete-user",
            json={"user_id": 2, "request_id": "d" * 32},
            headers={
                "X-Cards-Service": "accounts",
                "Authorization": f"Bearer {DELETE_TOKEN}",
            },
        )
        assert del_resp.status_code == 200
        assert sio_bob.is_connected("/blackjack")
        # Next socket event for user 2 after tombstone is immediately rejected & disconnected
        res_after_del = sio_bob.emit(
            "blackjack:join", {"code": code}, namespace="/blackjack", callback=True
        )
        assert res_after_del["code"] == "ACCOUNT_DELETED"
        assert not sio_bob.is_connected("/blackjack")


def test_host_remove_player_kick_socket_event_and_rejoin_block(app_ctx):
    app, socketio, _ = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    charlie_client, charlie_headers = make_client(app, user_id=3)

    lobby = alice_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000},
        headers=alice_headers,
    ).get_json()["room"]
    code = lobby["code"]

    bob_view = bob_client.post(
        "/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers
    ).get_json()["room"]
    bob_seat_id = bob_view["mySeatId"]

    charlie_view = charlie_client.post(
        "/api/blackjack/lobbies/join", json={"code": code}, headers=charlie_headers
    ).get_json()["room"]
    assert len(charlie_view["seats"]) == 3

    # Connect Alice and Bob over Socket.IO
    sio_alice = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
        auth={"csrf_token": alice_headers["X-Blackjack-CSRF"]},
    )
    sio_bob = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=bob_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "2"},
        auth={"csrf_token": bob_headers["X-Blackjack-CSRF"]},
    )
    assert sio_alice.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)["room"]["code"] == code
    assert sio_bob.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)["room"]["code"] == code
    sio_alice.get_received("/blackjack")
    sio_bob.get_received("/blackjack")

    # Non-host cannot remove players
    forbid = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "remove_player", "seatId": charlie_view["mySeatId"]},
        headers=bob_headers,
    )
    assert forbid.status_code == 403
    assert forbid.get_json()["code"] == "FORBIDDEN"

    # Host cannot remove themselves
    self_kick = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "remove_player", "seatIndex": 0},
        headers=alice_headers,
    )
    assert self_kick.status_code == 400
    assert self_kick.get_json()["code"] == "INVALID_TARGET"

    # Host removes Bob by seatId
    kicked = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "remove_player", "seatId": bob_seat_id},
        headers=alice_headers,
    )
    assert kicked.status_code == 200
    updated_room = kicked.get_json()["room"]
    assert [s["displayName"] for s in updated_room["seats"]] == ["Alice", "Charlie"]

    # Bob's socket receives blackjack:removed (reason: removed_by_host) and disconnects
    assert not sio_bob.is_connected("/blackjack")
    bob_events = [pkt for pkt in sio_bob.queue if pkt["namespace"] == "/blackjack"]
    removed_events = [e for e in bob_events if e["name"] == "blackjack:removed"]
    assert len(removed_events) == 1
    assert removed_events[0]["args"][0] == {"code": code, "reason": "removed_by_host"}

    # Alice receives updated lobby state broadcast without Bob
    alice_events = sio_alice.get_received("/blackjack")
    state_events = [e for e in alice_events if e["name"] == "blackjack:state"]
    assert any(len(e["args"][0]["seats"]) == 2 for e in state_events)

    # Bob's HTTP state & rejoin attempts report removed_by_host
    bob_state_resp = bob_client.get(f"/api/blackjack/rooms/{code}", headers=bob_headers)
    assert bob_state_resp.status_code == 403
    assert bob_state_resp.get_json()["reason"] == "removed_by_host"

    bob_rejoin = bob_client.post(
        "/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers
    )
    assert bob_rejoin.status_code == 403
    assert bob_rejoin.get_json()["reason"] == "removed_by_host"

    # Host can also remove Charlie by seatIndex
    kicked_charlie = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "remove_player", "seatIndex": 1},
        headers=alice_headers,
    )
    assert kicked_charlie.status_code == 200
    assert [s["displayName"] for s in kicked_charlie.get_json()["room"]["seats"]] == ["Alice"]

    # Once started, remove_player is rejected with 409 INVALID_STATE
    alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "start", "fillBots": True},
        headers=alice_headers,
    )
    after_start = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "remove_player", "seatIndex": 1},
        headers=alice_headers,
    )
    assert after_start.status_code == 409
    assert after_start.get_json()["code"] == "INVALID_STATE"

    sio_alice.disconnect("/blackjack")


def test_startup_orphan_lobby_recovery_and_loop_session_cleanup(tmp_path, monkeypatch):
    db_file = tmp_path / "recovery.sqlite"
    base_cfg = {
        "TESTING": True,
        "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_file.as_posix()}",
        "SECRET_KEY": "r" * 40,
        "BLACKJACK_AUTO_CREATE_SCHEMA": True,
        "BLACKJACK_START_WORKER": False,
        "BLACKJACK_REQUIRE_ACCOUNTS": False,
    }

    # Process 1 creates a waiting lobby AND an active playing solo game
    app1, _ = create_app(dict(base_cfg), accounts_provider=FakeAccounts())
    with app1.app_context():
        client, headers = make_client(app1, user_id=1)
        lobby_code = client.post(
            "/api/blackjack/lobbies",
            json={"capacity": 3, "bankroll": 1000},
            headers=headers,
        ).get_json()["room"]["code"]
        solo_code = client.post(
            "/api/blackjack/solo",
            json={"bankroll": 1000},
            headers=headers,
        ).get_json()["room"]["code"]
        assert db.session.get(Room, lobby_code).status == "lobby"
        assert db.session.get(Room, solo_code).status == "playing"

    # Process 2 boots against the same DB -> recover_on_startup closes orphan waiting lobby only
    app2, _ = create_app(dict(base_cfg), accounts_provider=FakeAccounts())
    runtime2 = app2.extensions["blackjack_runtime"]
    with app2.app_context():
        recovered_lobby = db.session.get(Room, lobby_code)
        preserved_solo = db.session.get(Room, solo_code)
        assert recovered_lobby.status == "closed"
        assert recovered_lobby.payload["closed"] is True
        assert recovered_lobby.payload["closedReason"] == "empty"
        assert preserved_solo.status == "playing"
        assert preserved_solo.payload["closed"] is False

    # Verify _loop() calls db.session.remove() even when tick() raises
    remove_calls = 0
    orig_remove = db.session.remove

    def spy_remove():
        nonlocal remove_calls
        remove_calls += 1
        return orig_remove()

    tick_calls = 0

    def failing_tick():
        nonlocal tick_calls
        tick_calls += 1
        runtime2.stop_event.set()
        raise RuntimeError("boom")

    monkeypatch.setattr(db.session, "remove", spy_remove)
    monkeypatch.setattr(runtime2, "tick", failing_tick)
    runtime2.stop_event.clear()
    runtime2._loop()
    assert tick_calls == 1
    assert remove_calls >= 2  # initial cleanup_storage + tick iteration


def test_card_back_refresh_on_state_and_subscribe_and_host_card_back(app_ctx, accounts):
    app, socketio, _ = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    lobby = alice_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 3, "bankroll": 1000},
        headers=alice_headers,
    ).get_json()["room"]
    code = lobby["code"]
    assert lobby["hostCardBack"] == "midnight-espresso"
    assert lobby["seats"][0]["cardBack"] == "midnight-espresso"

    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)

    # Alice updates her card back preference in Cards -> state() refreshes seat & hostCardBack
    accounts.users[1] = AccountIdentity(1, "Alice", "crown", True, "ruby-velvet")
    refreshed = alice_client.get(f"/api/blackjack/rooms/{code}", headers=alice_headers).get_json()["room"]
    assert refreshed["seats"][0]["cardBack"] == "ruby-velvet"
    assert refreshed["hostCardBack"] == "ruby-velvet"

    # Bob updates his card back preference -> Socket.IO subscribe() refreshes Bob's seat cardBack
    accounts.users[2] = AccountIdentity(2, "Bob", "cat", True, "emerald-parlor")
    sio_bob = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=bob_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "2"},
        auth={"csrf_token": bob_headers["X-Blackjack-CSRF"]},
    )
    ack = sio_bob.emit("blackjack:join", {"code": code}, namespace="/blackjack", callback=True)
    assert ack["room"]["seats"][1]["cardBack"] == "emerald-parlor"
    assert ack["room"]["hostCardBack"] == "ruby-velvet"
    sio_bob.disconnect("/blackjack")


def test_unverified_accounts_excluded_from_all_leaderboards(app_ctx, accounts):
    app, _, _ = app_ctx
    now = utcnow()
    # User 10 is unverified; User 1 (Alice) is verified
    accounts.users[10] = AccountIdentity(10, "UnverifiedAce", "crown", False, "midnight-espresso")

    # Give UnverifiedAce huge stats across every category
    db.session.add(
        HandResult(
            room_code="UNV001",
            round_number=1,
            shoe_id="shoe-unv",
            user_id=10,
            mode="solo",
            completed_at=now,
            round_won=True,
            hands_played=1,
            hands_won=1,
            natural_blackjacks=1,
            net_profit_cents=500000,
            bankroll_after_cents=999900,
            best_strategy_streak=50,
            total_wagered_cents=50000,
        )
    )
    db.session.add(
        HandResult(
            room_code="UNV002",
            round_number=1,
            shoe_id="shoe-unv-mp",
            user_id=10,
            mode="online",
            completed_at=now,
            round_won=True,
            hands_played=1,
            hands_won=1,
            net_profit_cents=50000,
            bankroll_after_cents=150000,
            total_wagered_cents=50000,
        )
    )
    # Give verified Alice modest stats
    db.session.add(
        HandResult(
            room_code="VER001",
            round_number=1,
            shoe_id="shoe-ver",
            user_id=1,
            mode="solo",
            completed_at=now,
            round_won=True,
            hands_played=1,
            hands_won=1,
            net_profit_cents=10000,
            bankroll_after_cents=110000,
            best_strategy_streak=5,
            total_wagered_cents=10000,
        )
    )
    db.session.add(
        HandResult(
            room_code="VER002",
            round_number=1,
            shoe_id="shoe-ver-mp",
            user_id=1,
            mode="online",
            completed_at=now,
            round_won=True,
            hands_played=1,
            hands_won=1,
            net_profit_cents=10000,
            bankroll_after_cents=110000,
            total_wagered_cents=10000,
        )
    )
    db.session.commit()

    client = app.test_client()
    for category in ("solo_classic", "high_roller", "strategy_streak", "multiplayer", "achievements"):
        lb = client.get(f"/api/blackjack/leaderboard?category={category}").get_json()
        all_names = [e["username"] for e in lb["all_time"]] + [e["username"] for e in lb["monthly"]]
        assert "UnverifiedAce" not in all_names, f"Unverified user leaked into {category}"
        assert "Alice" in [e["username"] for e in lb["all_time"]]


def test_tiered_achievement_scoring_in_profile_and_leaderboard(app_ctx):
    app, _, _ = app_ctx
    now = utcnow()

    # Alice (user 1): 2 single badges (newcomer, first_light) + practice_streak GOLD (50 -> 3 pts)
    #                 + textbook-play GOLD (25 -> 3 pts)
    # Total unique unlockedCount = 4 out of 44
    # Total achievementScore = 1 + 1 + 3 + 3 = 8 out of 54!
    db.session.add(
        HandResult(
            room_code="TIER01",
            round_number=1,
            shoe_id="shoe-t1",
            user_id=1,
            mode="solo",
            completed_at=now,
            round_won=True,
            hands_played=1,
            hands_won=1,
            net_profit_cents=5000,
            bankroll_after_cents=105000,
            best_strategy_streak=10,
            total_wagered_cents=5000,
        )
    )
    db.session.add(
        PracticeStats(
            user_id=1,
            total_answered=50,
            total_correct=50,
            current_streak=50,
            best_streak=50,
            updated_at=now,
        )
    )

    # Bob (user 2): 5 unique single/bronze badges (newcomer, first_light, natural-21, geezer,
    #               velvet-vip -> 5 single badges = score 5, unlockedCount = 5)
    # Note: Bob has MORE unique badges (5 > 4), but Alice has HIGHER tiered achievementScore (8 > 5)!
    db.session.add(
        HandResult(
            room_code="TIER02",
            round_number=1,
            shoe_id="shoe-t2",
            user_id=2,
            mode="solo",
            completed_at=now,
            round_won=True,
            hands_played=1,
            hands_won=1,
            natural_blackjacks=1,
            net_profit_cents=5000,
            bankroll_after_cents=600000,  # unlocks velvet-vip
            best_strategy_streak=0,
            total_wagered_cents=5000,
        )
    )
    db.session.commit()

    bob_client, bob_headers = make_client(app, user_id=2)
    bob_client.post("/api/blackjack/achievements", json={"id": "geezer"}, headers=bob_headers)

    alice_client, alice_headers = make_client(app, user_id=1)
    alice_stats = alice_client.get("/api/blackjack/stats", headers=alice_headers).get_json()["statistics"]
    bob_stats = bob_client.get("/api/blackjack/stats", headers=bob_headers).get_json()["statistics"]

    assert TOTAL_ACHIEVEMENT_COUNT == 44
    assert MAX_ACHIEVEMENT_SCORE == 54
    assert alice_stats["unlockedCount"] == 4
    assert alice_stats["totalAchievements"] == 44
    assert alice_stats["achievementScore"] == 8
    assert alice_stats["maxAchievementScore"] == 54

    assert bob_stats["unlockedCount"] == 5
    assert bob_stats["achievementScore"] == 5
    assert bob_stats["maxAchievementScore"] == 54

    # Achievements leaderboard ranks by tiered achievementScore and formats "X / 54"
    lb = alice_client.get("/api/blackjack/leaderboard?category=achievements").get_json()
    assert lb["monthly"] == []
    assert lb["all_time"][0]["username"] == "Alice"
    assert lb["all_time"][0]["achievement_count"] == 8
    assert lb["all_time"][0]["total_achievements"] == 54
    assert lb["all_time"][0]["score_label"] == "8 / 54"
    assert lb["all_time"][1]["username"] == "Bob"
    assert lb["all_time"][1]["achievement_count"] == 5
    assert lb["all_time"][1]["score_label"] == "5 / 54"


def test_concurrent_action_tokens_and_spectator_restrictions(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    charlie_client, charlie_headers = make_client(app, user_id=3)

    lobby = alice_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 3, "bankroll": 1000},
        headers=alice_headers,
    ).get_json()["room"]
    code = lobby["code"]

    # Charlie cannot spectate a waiting lobby before the game starts
    spec_lobby = charlie_client.get(f"/api/blackjack/rooms/{code}", headers=charlie_headers)
    assert spec_lobby.status_code == 403
    assert spec_lobby.get_json()["code"] == "NOT_SEATED"

    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)
    alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "start", "fillBots": False},
        headers=alice_headers,
    )

    # Both Alice & Bob read initial betting state at the same revision
    alice_view = alice_client.get(f"/api/blackjack/rooms/{code}", headers=alice_headers).get_json()["room"]
    bob_view = bob_client.get(f"/api/blackjack/rooms/{code}", headers=bob_headers).get_json()["room"]
    assert alice_view["revision"] == bob_view["revision"]

    # Alice locks her bet first, advancing room revision
    r_alice = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "lock_bet",
            "revision": alice_view["revision"],
            "actionToken": alice_view["actionTokens"]["lock_bet"],
        },
        headers=alice_headers,
    )
    assert r_alice.status_code == 200

    # Bob concurrently submits lock_bet using the OLD revision + his still-valid actionToken -> succeeds!
    r_bob = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "lock_bet",
            "revision": bob_view["revision"],
            "actionToken": bob_view["actionTokens"]["lock_bet"],
        },
        headers=bob_headers,
    )
    assert r_bob.status_code == 200

    # Reusing Bob's now-stale actionToken fails with 409 STALE_STATE + latest snapshot
    r_bob_stale = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "lock_bet",
            "revision": bob_view["revision"],
            "actionToken": bob_view["actionTokens"]["lock_bet"],
        },
        headers=bob_headers,
    )
    assert r_bob_stale.status_code == 409
    assert r_bob_stale.get_json()["code"] == "STALE_STATE"
    assert r_bob_stale.get_json()["state"]["code"] == code

    # Charlie can spectate the started online table, sees masked hole card, and CANNOT send commands
    runtime.drain_room(code)
    spec_playing = charlie_client.get(f"/api/blackjack/rooms/{code}", headers=charlie_headers)
    assert spec_playing.status_code == 200
    spec_room = spec_playing.get_json()["room"]
    assert spec_room["spectating"] is True
    assert spec_room["actionTokens"] == {}
    assert "shoe" not in spec_room
    if not spec_room["dealer"]["holeRevealed"] and spec_room["dealer"]["cards"]:
        assert "rank" not in spec_room["dealer"]["cards"][0]

    spec_cmd = charlie_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "stand"},
        headers=charlie_headers,
    )
    assert spec_cmd.status_code == 403
    assert spec_cmd.get_json()["code"] == "NOT_SEATED"


def test_postgres_ddl_omits_serial_for_external_user_id_pks():
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.schema import CreateTable

    from blackjack_server.models import AchievementUnlock, DeletedAccount, PracticeStats

    dialect = postgresql.dialect()
    for model in (PracticeStats, AchievementUnlock, DeletedAccount):
        ddl = str(CreateTable(model.__table__).compile(dialect=dialect))
        assert "SERIAL" not in ddl.upper(), f"Unexpected SERIAL sequence in {model.__tablename__}: {ddl}"


def test_signed_in_lobby_seat_not_hijacked_or_orphaned_via_guest_key(app_ctx):
    import copy

    app, _, _ = app_ctx

    # Shared browser client: Alice signs in and creates a waiting lobby
    shared_client, alice_headers = make_client(app, user_id=1)
    lobby = shared_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000},
        headers=alice_headers,
    ).get_json()["room"]
    code = lobby["code"]

    # Alice's signed-in seat must NOT store guestKey
    row = db.session.get(Room, code)
    assert row.payload["seats"][0]["actorKey"] == "account:1"
    assert row.payload["seats"][0]["userId"] == 1
    assert row.payload["seats"][0]["guestKey"] is None

    # Trigger 1: Alice signs out and Bob signs in on the SAME browser (same blackjack_session guestKey)
    bob_headers = {**alice_headers, "X-Test-User": "2"}
    sess = shared_client.get("/api/blackjack/session", headers=bob_headers)
    assert sess.status_code == 200
    bob_headers["X-Blackjack-CSRF"] = sess.get_json()["csrf_token"]

    row = db.session.get(Room, code)
    assert row.payload["hostActorKey"] == "account:1"
    assert len(row.payload["seats"]) == 1
    assert row.payload["seats"][0]["actorKey"] == "account:1"
    assert row.payload["seats"][0]["userId"] == 1

    # Trigger 2: Bob joins Alice's lobby from the same browser -> joins as seat 2, never hijacks host
    bob_join = shared_client.post(
        "/api/blackjack/lobbies/join",
        json={"code": code},
        headers=bob_headers,
    )
    assert bob_join.status_code == 200
    joined_room = bob_join.get_json()["room"]
    assert joined_room["isHost"] is False
    assert [s["displayName"] for s in joined_room["seats"]] == ["Alice", "Bob"]
    row = db.session.get(Room, code)
    assert row.payload["hostActorKey"] == "account:1"
    assert row.payload["seats"][1]["guestKey"] is None

    # Trigger 3: Guest (signed out) on the SAME browser joins Alice's lobby -> new seat 3, not 403 NOT_SEATED
    guest_headers = {k: v for k, v in bob_headers.items() if k != "X-Test-User"}
    guest_join = shared_client.post(
        "/api/blackjack/lobbies/join",
        json={"code": code, "guestName": "WalkIn"},
        headers=guest_headers,
    )
    assert guest_join.status_code == 200
    guest_room = guest_join.get_json()["room"]
    assert guest_room["isHost"] is False
    assert len(guest_room["seats"]) == 3
    assert guest_room["seats"][2]["displayName"] == "WalkIn"

    # Legacy DB row protection: even if a legacy signed-in seat still has guestKey populated,
    # neither transfer_guest_lobbies nor join_lobby may hijack or orphan it.
    legacy_client, legacy_alice = make_client(app, user_id=1)
    legacy_code = legacy_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 3, "bankroll": 1000},
        headers=legacy_alice,
    ).get_json()["room"]["code"]
    with legacy_client.session_transaction() as sess_data:
        browser_guest_key = sess_data["guest"]
    legacy_row = db.session.get(Room, legacy_code)
    mutated = copy.deepcopy(legacy_row.payload)
    mutated["seats"][0]["guestKey"] = browser_guest_key
    legacy_row.payload = mutated
    db.session.commit()

    legacy_bob = {**legacy_alice, "X-Test-User": "2"}
    legacy_client.get("/api/blackjack/session", headers=legacy_bob)
    legacy_row = db.session.get(Room, legacy_code)
    assert legacy_row.payload["hostActorKey"] == "account:1"
    assert legacy_row.payload["seats"][0]["actorKey"] == "account:1"

    bob_legacy_join = legacy_client.post(
        "/api/blackjack/lobbies/join",
        json={"code": legacy_code},
        headers=legacy_bob,
    )
    assert bob_legacy_join.status_code == 200
    assert bob_legacy_join.get_json()["room"]["isHost"] is False
    assert len(bob_legacy_join.get_json()["room"]["seats"]) == 2

    # Upgraded guest lobby clears guestKey so subsequent user on same browser cannot hijack it
    up_client, up_guest = make_client(app, user_id=None)
    up_code = up_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 3, "bankroll": 1000, "guestName": "TempGuest"},
        headers=up_guest,
    ).get_json()["room"]["code"]
    up_alice = {**up_guest, "X-Test-User": "1"}
    up_client.get("/api/blackjack/session", headers=up_alice)
    up_row = db.session.get(Room, up_code)
    assert up_row.payload["seats"][0]["actorKey"] == "account:1"
    assert up_row.payload["seats"][0]["guestKey"] is None

    up_bob = {**up_guest, "X-Test-User": "2"}
    up_client.get("/api/blackjack/session", headers=up_bob)
    up_row = db.session.get(Room, up_code)
    assert up_row.payload["hostActorKey"] == "account:1"
    assert up_row.payload["seats"][0]["actorKey"] == "account:1"


def test_dockerfile_threads_and_max_socket_connections_cap(tmp_path):
    from pathlib import Path

    dockerfile = (Path(__file__).resolve().parents[1] / "Dockerfile").read_text(encoding="utf-8")
    assert '"--threads", "128"' in dockerfile
    assert '"--worker-class", "gthread"' in dockerfile

    # Invalid cap values raise ValueError
    for bad in (0, -5, True, False, "abc", "0"):
        with pytest.raises(ValueError, match="BLACKJACK_MAX_SOCKET_CONNECTIONS"):
            create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{(tmp_path / 'badcap.sqlite').as_posix()}",
                    "SECRET_KEY": "c" * 40,
                    "BLACKJACK_START_WORKER": False,
                    "BLACKJACK_MAX_SOCKET_CONNECTIONS": bad,
                }
            )

    app, socketio = _make_non_testing_app(
        tmp_path, extra_config={"BLACKJACK_MAX_SOCKET_CONNECTIONS": 2}
    )
    active_sockets = app.extensions["blackjack_active_sockets"]
    with app.app_context():
        c1, h1 = make_client(app, user_id=1)
        c2, h2 = make_client(app, user_id=2)
        c3, h3 = make_client(app, user_id=3)

        # Failed auth must NOT leak an active socket slot
        bad_sio = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=c1,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            auth={"csrf_token": "wrong-csrf"},
        )
        assert not bad_sio.is_connected("/blackjack")
        assert len(active_sockets) == 0

        # First two valid connections succeed and fill cap
        s1 = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=c1,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            auth={"csrf_token": h1["X-Blackjack-CSRF"]},
        )
        s2 = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=c2,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "2"},
            auth={"csrf_token": h2["X-Blackjack-CSRF"]},
        )
        assert s1.is_connected("/blackjack")
        assert s2.is_connected("/blackjack")
        assert len(active_sockets) == 2

        # 3rd connection exceeds cap and is refused cleanly
        s3_blocked = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=c3,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "3"},
            auth={"csrf_token": h3["X-Blackjack-CSRF"]},
        )
        assert not s3_blocked.is_connected("/blackjack")
        assert len(active_sockets) == 2

        # Disconnecting s1 frees a slot so s3 can now connect
        s1.disconnect("/blackjack")
        assert len(active_sockets) == 1

        s3 = socketio.test_client(
            app,
            namespace="/blackjack",
            flask_test_client=c3,
            headers={"Origin": "http://localhost:3005", "X-Test-User": "3"},
            auth={"csrf_token": h3["X-Blackjack-CSRF"]},
        )
        assert s3.is_connected("/blackjack")
        assert len(active_sockets) == 2

        s2.disconnect("/blackjack")
        s3.disconnect("/blackjack")
        assert len(active_sockets) == 0


def test_remote_accounts_caches_on_flask_g_not_shared_environ(app_ctx):
    import threading
    from werkzeug.test import EnvironBuilder

    from blackjack_server.account_remote import RemoteAccounts

    app, _, _ = app_ctx
    provider = RemoteAccounts("http://127.0.0.1:5100", "blackjack-game", "t" * 40)

    call_count = 0
    call_lock = threading.Lock()

    def fake_call(path, data, browser=False):
        nonlocal call_count
        with call_lock:
            call_count += 1
            uid = call_count
        return {
            "version": 1,
            "user": {
                "id": uid,
                "username": f"User{uid}",
                "profile_icon": "crown",
                "email_verified": True,
                "blackjack_card_back": "midnight-espresso",
            },
            "session": {"csrf_token": f"csrf-{uid}"},
            "valid_origin": True,
            "valid_csrf": True,
        }

    provider._call = fake_call

    # Single shared WSGI environ dict (mirroring Flask-SocketIO concurrent event threads)
    shared_environ = EnvironBuilder(
        path="/blackjack/socket.io/",
        headers={"Cookie": "cards_session=abc123"},
    ).get_environ()

    barrier = threading.Barrier(2)
    results: dict[str, tuple[int, int]] = {}
    errors: list[BaseException] = []

    def worker(name: str, do_refresh: bool):
        try:
            with app.request_context(shared_environ):
                u1 = provider.cookie_user()
                barrier.wait(timeout=5)
                if do_refresh:
                    provider.refresh()
                barrier.wait(timeout=5)
                u2 = provider.cookie_user()
                results[name] = (u1.id, u2.id)
        except BaseException as exc:  # pragma: no cover
            errors.append(exc)

    t1 = threading.Thread(target=worker, args=("refresher", True))
    t2 = threading.Thread(target=worker, args=("reader", False))
    t1.start()
    t2.start()
    t1.join(timeout=5)
    t2.join(timeout=5)

    assert not errors
    assert "cards.remote_accounts" not in shared_environ
    # Reader's per-event flask.g cache stayed intact even though refresher called refresh()!
    assert results["reader"][0] == results["reader"][1]
    # Refresher got a fresh lookup after refresh()
    assert results["refresher"][0] != results["refresher"][1]


def test_storage_cleanup_does_not_stall_after_200_pruned_rooms(app_ctx):
    from datetime import timedelta
    from sqlalchemy.dialects import postgresql, sqlite

    from blackjack_server.models import Receipt
    from blackjack_server.storage_cleanup import (
        BATCH_LIMIT,
        RETENTION_SECONDS,
        cleanup_closed_rooms,
    )

    app, _, runtime = app_ctx

    # Verify SQLAlchemy JSON predicate compiles cleanly on BOTH SQLite and PostgreSQL
    predicate = (
        ((Room.status == "closed") | (Room.status == "lobby"))
        & Room.payload["_storage_pruned"].as_boolean().is_not(True)
    )
    sqlite_sql = str(predicate.compile(dialect=sqlite.dialect())).upper()
    pg_sql = str(predicate.compile(dialect=postgresql.dialect())).upper()
    assert "JSON_EXTRACT" in sqlite_sql and "IS NOT" in sqlite_sql
    assert "->>" in pg_sql and "IS NOT TRUE" in pg_sql

    old_ts = 1000.0
    now_ts = old_ts + RETENTION_SECONDS + 3600.0
    old_dt = utcnow() - timedelta(hours=48)

    # Seed >200 already-pruned closed rooms
    for i in range(BATCH_LIMIT + 50):
        db.session.add(
            Room(
                code=f"PR{i:04d}",
                mode="solo",
                status="closed",
                payload={
                    "code": f"PR{i:04d}",
                    "status": "closed",
                    "closed": True,
                    "_closed_at": old_ts,
                    "_storage_pruned": True,
                    "seats": [],
                    "dealer": {"cards": [], "holeRevealed": True},
                },
                updated_at=old_dt,
            )
        )

    # Seed 2 eligible unpruned closed rooms with receipts + 1 abandoned waiting lobby
    for code in ("UNP001", "UNP002"):
        db.session.add(
            Room(
                code=code,
                mode="solo",
                status="closed",
                payload={
                    "id": f"solo-{code}",
                    "code": code,
                    "mode": "solo",
                    "status": "closed",
                    "closed": True,
                    "closedReason": "left",
                    "roundNumber": 3,
                    "_closed_at": old_ts,
                    "seats": [{"id": "self"}],
                    "shoe": [{"id": "c1", "rank": "A", "suit": "spades"}],
                    "dealer": {"cards": [], "holeRevealed": True},
                },
                updated_at=old_dt,
            )
        )
        db.session.add(
            Receipt(
                code=code,
                action_id="act-1",
                principal="account:1",
                fingerprint="f" * 64,
                revision=2,
            )
        )

    db.session.add(
        Room(
            code="ABN001",
            mode="online",
            status="lobby",
            payload={
                "id": "online-ABN001",
                "code": "ABN001",
                "mode": "online",
                "status": "lobby",
                "closed": False,
                "createdAt": old_ts,
                "seats": [{"id": "seat-0", "isBot": False, "left": False, "lastSeen": old_ts}],
                "dealer": {"cards": [], "holeRevealed": False},
            },
            updated_at=old_dt,
        )
    )
    db.session.commit()

    result = cleanup_closed_rooms(runtime, now=now_ts)
    assert result["compacted_rooms"] == 2
    assert result["deleted_receipts"] == 2
    assert result["closed_lobbies"] == 1

    for code in ("UNP001", "UNP002"):
        row = db.session.get(Room, code)
        assert row.payload["_storage_pruned"] is True
        assert "shoe" not in row.payload
        assert Receipt.query.filter_by(code=code).count() == 0
    assert db.session.get(Room, "ABN001").status == "closed"


def test_malformed_json_bodies_revision_and_amount_return_400_never_500(app_ctx):
    app, _, runtime = app_ctx
    client, headers = make_client(app, user_id=1)

    room = client.post("/api/blackjack/solo", json={"bankroll": 1000}, headers=headers).get_json()["room"]
    code = room["code"]

    # Non-object JSON bodies across all POST endpoints must return 400 (never 500)
    endpoints = [
        "/api/blackjack/solo",
        "/api/blackjack/lobbies",
        "/api/blackjack/lobbies/join",
        f"/api/blackjack/rooms/{code}/command",
        "/api/blackjack/practice/answer",
        "/api/blackjack/achievements",
    ]
    for path in endpoints:
        for raw in ("[]", '"hello"', "123", "true", "null"):
            resp = client.post(
                path,
                data=raw,
                content_type="application/json",
                headers=headers,
            )
            assert resp.status_code == 400, f"{path} with {raw} returned {resp.status_code}"
            assert resp.get_json()["code"] == "INVALID_PAYLOAD"

    # Malformed revision values return 400 INVALID_REVISION
    for bad_rev in ("abc", [], {}, True, False, -1, 1.5):
        resp = client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "clear_bet", "revision": bad_rev},
            headers=headers,
        )
        assert resp.status_code == 400, f"revision={bad_rev!r} returned {resp.status_code}"
        assert resp.get_json()["code"] == "INVALID_REVISION"

    # Malformed amount values on rebet, add_chip, rebuy return 400 INVALID_AMOUNT
    for action in ("rebet", "add_chip", "rebuy"):
        for bad_amt in ("abc", [], {}, True, False, -10):
            resp = client.post(
                f"/api/blackjack/rooms/{code}/command",
                json={"action": action, "amount": bad_amt},
                headers=headers,
            )
            assert resp.status_code == 400, f"{action} amount={bad_amt!r} returned {resp.status_code}"
            assert resp.get_json()["code"] == "INVALID_AMOUNT"

    # Non-finite float amounts (NaN / Inf) rejected cleanly by runtime.command
    from blackjack_server.runtime import Rejected

    actor = {"key": "account:1", "guest_key": "guest:test", "user": None}
    for action in ("rebet", "add_chip", "rebuy"):
        for non_finite in (float("nan"), float("inf"), float("-inf")):
            with pytest.raises(Rejected) as exc_info:
                runtime.command(actor, code, {"action": action, "amount": non_finite})
            assert exc_info.value.status == 400
            assert exc_info.value.code == "INVALID_AMOUNT"


def test_engineio_cap_default_namespace_rejection_and_eio_session_cleanup(tmp_path):
    import json

    app, socketio = _make_non_testing_app(
        tmp_path, extra_config={"BLACKJACK_MAX_SOCKET_CONNECTIONS": 2}
    )
    eio = socketio.server.eio
    active_sockets = app.extensions["blackjack_active_sockets"]

    def _open_eio_polling(client, headers=None):
        resp = client.get(
            "/blackjack/socket.io/?EIO=4&transport=polling",
            headers=headers or {},
        )
        return resp

    def _extract_eio_sid(resp) -> str:
        text = resp.get_data(as_text=True)
        assert text.startswith("0{"), f"Unexpected Engine.IO OPEN payload: {text!r}"
        return json.loads(text[1:])["sid"]

    try:
        with app.app_context():
            c1, h1 = make_client(app, user_id=1)
            c2, h2 = make_client(app, user_id=2)
            c3, _ = make_client(app, user_id=3)

            # 1. Default "/" namespace is explicitly rejected (test_client AND raw Engine.IO)
            sio_default = socketio.test_client(
                app,
                namespace="/",
                flask_test_client=c1,
                headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            )
            assert not sio_default.is_connected("/")
            assert len(active_sockets) == 0

            r_default_open = _open_eio_polling(c1)
            assert r_default_open.status_code == 200
            default_eio_sid = _extract_eio_sid(r_default_open)
            assert default_eio_sid in eio.sockets

            r_default_connect = c1.post(
                f"/blackjack/socket.io/?EIO=4&transport=polling&sid={default_eio_sid}",
                data="40",
                content_type="text/plain; charset=utf-8",
            )
            assert r_default_connect.status_code == 200
            assert default_eio_sid not in eio.sockets
            assert len(eio.sockets) == 0
            assert len(active_sockets) == 0

            # 1b. Batched polling POST (40\x1e40/blackjack,) must not raise KeyError or leak a zombie sid
            r_batch_open = _open_eio_polling(
                c1, headers={"Origin": "http://localhost:3005", "X-Test-User": "1"}
            )
            assert r_batch_open.status_code == 200
            batch_eio_sid = _extract_eio_sid(r_batch_open)
            assert batch_eio_sid in eio.sockets

            r_batch_connect = c1.post(
                f"/blackjack/socket.io/?EIO=4&transport=polling&sid={batch_eio_sid}",
                data=f'40\x1e40/blackjack,{{"csrf_token":"{h1["X-Blackjack-CSRF"]}"}}',
                content_type="text/plain; charset=utf-8",
                headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            )
            assert r_batch_connect.status_code == 200
            assert batch_eio_sid not in eio.sockets
            assert batch_eio_sid not in socketio.server.environ
            assert socketio.server.manager.sid_from_eio_sid(batch_eio_sid, "/") is None
            assert socketio.server.manager.sid_from_eio_sid(batch_eio_sid, "/blackjack") is None
            assert len(socketio.server.manager.rooms.get("/blackjack", {}).get(None, {})) == 0
            assert len(eio.sockets) == 0
            assert len(active_sockets) == 0

            # 2. Rejected /blackjack connect (missing/bad CSRF) cleanly closes eio_sid
            r_bad_csrf_open = _open_eio_polling(c1)
            assert r_bad_csrf_open.status_code == 200
            bad_csrf_sid = _extract_eio_sid(r_bad_csrf_open)
            assert bad_csrf_sid in eio.sockets

            r_bad_csrf_connect = c1.post(
                f"/blackjack/socket.io/?EIO=4&transport=polling&sid={bad_csrf_sid}",
                data='40/blackjack,{"csrf_token":"wrong-token"}',
                content_type="text/plain; charset=utf-8",
                headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            )
            assert r_bad_csrf_connect.status_code == 200
            assert bad_csrf_sid not in eio.sockets
            assert len(eio.sockets) == 0
            assert len(active_sockets) == 0

            # 3. Valid /blackjack connect stays open; rejecting "/" on SAME eio_sid keeps /blackjack open
            r_valid_open = _open_eio_polling(
                c1, headers={"Origin": "http://localhost:3005", "X-Test-User": "1"}
            )
            assert r_valid_open.status_code == 200
            valid_eio_sid = _extract_eio_sid(r_valid_open)

            r_valid_connect = c1.post(
                f"/blackjack/socket.io/?EIO=4&transport=polling&sid={valid_eio_sid}",
                data=f'40/blackjack,{{"csrf_token":"{h1["X-Blackjack-CSRF"]}"}}',
                content_type="text/plain; charset=utf-8",
                headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            )
            assert r_valid_connect.status_code == 200
            assert valid_eio_sid in eio.sockets
            assert len(active_sockets) == 1

            # Attempting to also join "/" on that same eio_sid is rejected without killing /blackjack
            r_extra_root = c1.post(
                f"/blackjack/socket.io/?EIO=4&transport=polling&sid={valid_eio_sid}",
                data="40",
                content_type="text/plain; charset=utf-8",
                headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
            )
            assert r_extra_root.status_code == 200
            assert valid_eio_sid in eio.sockets
            assert socketio.server.manager.sid_from_eio_sid(valid_eio_sid, "/") is None
            assert socketio.server.manager.sid_from_eio_sid(valid_eio_sid, "/blackjack") is not None

            # 4. Raw Engine.IO handshakes are capped at BLACKJACK_MAX_SOCKET_CONNECTIONS (HTTP 503)
            r_raw_2 = _open_eio_polling(c2)
            assert r_raw_2.status_code == 200
            raw_sid_2 = _extract_eio_sid(r_raw_2)
            assert len(eio.sockets) == 2

            # 3rd polling handshake exceeds cap -> HTTP 503 before creating eio session
            r_raw_3 = _open_eio_polling(c3)
            assert r_raw_3.status_code == 503
            assert r_raw_3.get_json()["code"] == "SOCKET_LIMIT_REACHED"
            assert len(eio.sockets) == 2

            # 3rd websocket handshake also returns HTTP 503 before WebSocket upgrade
            r_ws_3 = c3.get(
                "/blackjack/socket.io/?EIO=4&transport=websocket",
                headers={"Upgrade": "websocket", "Connection": "Upgrade"},
            )
            assert r_ws_3.status_code == 503
            assert r_ws_3.get_json()["code"] == "SOCKET_LIMIT_REACHED"
            assert len(eio.sockets) == 2

            # Closing one Engine.IO session frees capacity for a new handshake
            eio.sockets[raw_sid_2].close(wait=False)
            eio.sockets.pop(raw_sid_2, None)
            assert len(eio.sockets) == 1

            r_raw_retry = _open_eio_polling(c3)
            assert r_raw_retry.status_code == 200
            retry_sid = _extract_eio_sid(r_raw_retry)
            assert retry_sid in eio.sockets
            assert len(eio.sockets) == 2

            # At-cap /blackjack connect on an open eio_sid also closes that eio_sid cleanly
            # Fill active_sockets via a test_client so retry_sid hits the /blackjack cap check
            s_fill = socketio.test_client(
                app,
                namespace="/blackjack",
                flask_test_client=c2,
                headers={"Origin": "http://localhost:3005", "X-Test-User": "2"},
                auth={"csrf_token": h2["X-Blackjack-CSRF"]},
            )
            assert s_fill.is_connected("/blackjack")
            assert len(active_sockets) == 2

            r_at_cap_connect = c3.post(
                f"/blackjack/socket.io/?EIO=4&transport=polling&sid={retry_sid}",
                data='40/blackjack,{"csrf_token":"ignored-at-cap"}',
                content_type="text/plain; charset=utf-8",
                headers={"Origin": "http://localhost:3005", "X-Test-User": "3"},
            )
            assert r_at_cap_connect.status_code == 200
            assert retry_sid not in eio.sockets
            assert len(eio.sockets) == 1

            s_fill.disconnect("/blackjack")
    finally:
        for sid, sock in list(eio.sockets.items()):
            sock.close(wait=False)
            eio.sockets.pop(sid, None)


def test_guest_lobby_transfer_after_signout_and_join_lobby_dedup(app_ctx, accounts):
    app, _, runtime = app_ctx

    # Trigger 1: Alice signs in -> signs out -> creates lobby as guest -> re-signs into Alice
    browser_a, alice_headers = make_client(app, user_id=1)
    with browser_a.session_transaction() as sess_data:
        assert sess_data.get("guest_lobbies_claimed") == f"1:{sess_data['guest']}"

    # Alice signs out (no X-Test-User header) and creates a waiting lobby as guest
    guest_headers = {k: v for k, v in alice_headers.items() if k != "X-Test-User"}
    created = browser_a.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000, "guestName": "GuestAlice"},
        headers=guest_headers,
    )
    assert created.status_code == 201
    code1 = created.get_json()["room"]["code"]

    with browser_a.session_transaction() as sess_data:
        assert "guest_lobbies_claimed" not in sess_data

    # Alice re-signs in on the same browser -> waiting guest lobby is transferred to account:1
    active = browser_a.get("/api/blackjack/active", headers=alice_headers)
    assert active.status_code == 200
    assert [r["code"] for r in active.get_json()["rooms"]] == [code1]

    room_resp = browser_a.get(f"/api/blackjack/rooms/{code1}", headers=alice_headers)
    assert room_resp.status_code == 200
    room_view = room_resp.get_json()["room"]
    assert room_view["isHost"] is True
    assert len(room_view["seats"]) == 1
    assert room_view["seats"][0]["displayName"] == "Alice"

    # Trigger 1b: Same flow when guest JOINS someone else's waiting lobby after sign-out
    bob_client, bob_headers = make_client(app, user_id=2)
    bob_code = bob_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000},
        headers=bob_headers,
    ).get_json()["room"]["code"]

    guest_join = browser_a.post(
        "/api/blackjack/lobbies/join",
        json={"code": bob_code, "guestName": "GuestJoiner"},
        headers=guest_headers,
    )
    assert guest_join.status_code == 200
    with browser_a.session_transaction() as sess_data:
        assert "guest_lobbies_claimed" not in sess_data

    # Alice re-signs in -> guest seat in Bob's lobby is also transferred cleanly
    active2 = browser_a.get("/api/blackjack/active", headers=alice_headers)
    assert active2.status_code == 200
    assert set(r["code"] for r in active2.get_json()["rooms"]) == {code1, bob_code}
    bob_room_for_alice = browser_a.get(
        f"/api/blackjack/rooms/{bob_code}", headers=alice_headers
    )
    assert bob_room_for_alice.status_code == 200
    assert [s["displayName"] for s in bob_room_for_alice.get_json()["room"]["seats"]] == [
        "Bob",
        "Alice",
    ]

    # Trigger 2 (multi-device join deduplication when BOTH guest seat and account seat exist):
    # Case A: Guest on Browser C is HOST, Alice joins from Browser B, then Browser C calls join_lobby as Alice
    browser_c, c_guest_headers = make_client(app, user_id=None)
    multi_code = browser_c.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000, "guestName": "HostGuest"},
        headers=c_guest_headers,
    ).get_json()["room"]["code"]

    browser_b, b_alice_headers = make_client(app, user_id=1)
    b_join = browser_b.post(
        "/api/blackjack/lobbies/join",
        json={"code": multi_code},
        headers=b_alice_headers,
    )
    assert b_join.status_code == 200
    row_before = db.session.get(Room, multi_code)
    assert len(row_before.payload["seats"]) == 2
    assert row_before.payload["seats"][0]["actorKey"].startswith("guest:")
    assert row_before.payload["seats"][1]["actorKey"] == "account:1"

    # Simulate Browser C calling runtime.join_lobby directly as Alice (even if transfer_guest_lobbies hadn't run)
    with browser_c.session_transaction() as sess_data:
        c_guest_key = sess_data["guest"]
        sess_data["guest_lobbies_claimed"] = f"1:{c_guest_key}"

    c_alice_headers = {**c_guest_headers, "X-Test-User": "1"}
    dedup_resp = browser_c.post(
        "/api/blackjack/lobbies/join",
        json={"code": multi_code},
        headers=c_alice_headers,
    )
    assert dedup_resp.status_code == 200
    dedup_view = dedup_resp.get_json()["room"]
    assert dedup_view["isHost"] is True
    assert len(dedup_view["seats"]) == 1
    assert dedup_view["seats"][0]["displayName"] == "Alice"

    row_after = db.session.get(Room, multi_code)
    assert row_after.payload["hostActorKey"] == "account:1"
    assert [s["actorKey"] for s in row_after.payload["seats"]] == ["account:1"]
    assert row_after.payload["seats"][0]["guestKey"] is None

    # Case B: Non-host guest seat + account seat in Bob's lobby -> deduplicates without taking Bob's host
    bob_lobby2 = bob_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000},
        headers=bob_headers,
    ).get_json()["room"]["code"]
    browser_d, d_guest_headers = make_client(app, user_id=None)
    assert (
        browser_d.post(
            "/api/blackjack/lobbies/join",
            json={"code": bob_lobby2, "guestName": "SideGuest"},
            headers=d_guest_headers,
        ).status_code
        == 200
    )
    assert (
        browser_b.post(
            "/api/blackjack/lobbies/join",
            json={"code": bob_lobby2},
            headers=b_alice_headers,
        ).status_code
        == 200
    )
    with browser_d.session_transaction() as sess_data:
        d_guest_key = sess_data["guest"]
    dedup_view2 = runtime.join_lobby(
        {"key": "account:1", "guest_key": d_guest_key, "user": accounts.users[1]},
        bob_lobby2,
    )
    assert dedup_view2["isHost"] is False
    assert [s["displayName"] for s in dedup_view2["seats"]] == ["Bob", "Alice"]
    row_after2 = db.session.get(Room, bob_lobby2)
    assert row_after2.payload["hostActorKey"] == "account:2"
    assert [s["actorKey"] for s in row_after2.payload["seats"]] == [
        "account:2",
        "account:1",
    ]


def _raw_http_get(port: int, path: str, headers: dict[str, str]):
    import http.client

    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", path, headers=headers)
        resp = conn.getresponse()
        body = resp.read()
        return resp.status, body
    finally:
        conn.close()


def _wait_for(predicate, timeout: float = 2.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return bool(predicate())


def test_malformed_websocket_upgrade_returns_400_and_never_leaks_eio_sessions(tmp_path):
    import threading
    import simple_websocket
    from werkzeug.serving import make_server

    app, socketio = _make_non_testing_app(
        tmp_path, extra_config={"BLACKJACK_MAX_SOCKET_CONNECTIONS": 2}
    )
    sio = socketio.server
    eio = sio.eio
    active_sockets = app.extensions["blackjack_active_sockets"]
    server = make_server("127.0.0.1", 0, app, threaded=True)
    port = server.server_port
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    ws_path = "/blackjack/socket.io/?EIO=4&transport=websocket"
    polling_path = "/blackjack/socket.io/?EIO=4&transport=polling"
    ws_url = f"ws://127.0.0.1:{port}{ws_path}"

    try:
        # 1. WSGI test client check: missing Connection: Upgrade -> 400 with zero leaks
        wsgi_resp = app.test_client().get(ws_path, headers={"Upgrade": "websocket"})
        assert wsgi_resp.status_code == 400
        assert len(eio.sockets) == 0
        assert len(sio.environ) == 0
        assert len(active_sockets) == 0

        # 2. Live make_server: malformed Upgrade/Connection headers -> 400 with zero leaks
        for headers in (
            {"Upgrade": "websocket"},
            {"Upgrade": "websocket", "Connection": "keep-alive"},
        ):
            status, _body = _raw_http_get(port, ws_path, headers)
            assert status == 400
            assert len(eio.sockets) == 0
            assert len(sio.environ) == 0
            assert len(active_sockets) == 0

        # 3. Live make_server: Upgrade + Connection without valid Sec-WebSocket-* -> 400 (not 500) & zero leaks
        for headers in (
            {"Upgrade": "websocket", "Connection": "Upgrade"},
            {
                "Upgrade": "websocket",
                "Connection": "keep-alive, Upgrade",
                "Sec-WebSocket-Version": "13",
            },
            {
                "Upgrade": "websocket",
                "Connection": "Upgrade",
                "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            },
            {
                "Upgrade": "websocket",
                "Connection": "Upgrade",
                "Sec-WebSocket-Version": "99",
                "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            },
        ):
            status, _body = _raw_http_get(port, ws_path, headers)
            assert status == 400
            assert len(eio.sockets) == 0
            assert len(sio.environ) == 0
            assert len(active_sockets) == 0

        # 4. Under BLACKJACK_MAX_SOCKET_CONNECTIONS=2, subsequent polling + WebSocket both succeed
        poll_status, poll_body = _raw_http_get(port, polling_path, {})
        assert poll_status == 200
        assert poll_body.startswith(b"0")
        assert len(eio.sockets) == 1

        ws_client = simple_websocket.Client.connect(ws_url)
        try:
            open_pkt = ws_client.receive(timeout=2)
            assert open_pkt.startswith("0")
            assert len(eio.sockets) == 2
        finally:
            if ws_client.connected:
                ws_client.close()
        assert _wait_for(lambda: len(eio.sockets) == 1 and len(sio.environ) == 1)
    finally:
        for sid, sock in list(eio.sockets.items()):
            try:
                sock.close(wait=False)
            except Exception:
                pass
            eio.sockets.pop(sid, None)
            sio.environ.pop(sid, None)
        eio.shutdown()
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_removed_by_host_cannot_bypass_via_guest_transfer_or_join_lobby(app_ctx):
    app, socketio, runtime = app_ctx

    # --- Path A: transfer_guest_lobbies ---
    bob_client, bob_headers = make_client(app, user_id=2)
    alice_browser, alice_headers = make_client(app, user_id=1)

    # Bob creates lobby 1, Alice joins, Bob kicks Alice (removed_by_host)
    banned_code = bob_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000},
        headers=bob_headers,
    ).get_json()["room"]["code"]
    alice_seat_id = alice_browser.post(
        "/api/blackjack/lobbies/join",
        json={"code": banned_code},
        headers=alice_headers,
    ).get_json()["room"]["mySeatId"]

    kick_resp = bob_client.post(
        f"/api/blackjack/rooms/{banned_code}/command",
        json={"action": "remove_player", "seatId": alice_seat_id},
        headers=bob_headers,
    )
    assert kick_resp.status_code == 200

    # Also create lobby 2 where Alice voluntarily left earlier (stale "left" in removed, NOT banned)
    charlie_client, charlie_headers = make_client(app, user_id=3)
    ok_code = charlie_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000},
        headers=charlie_headers,
    ).get_json()["room"]["code"]
    assert (
        alice_browser.post(
            "/api/blackjack/lobbies/join",
            json={"code": ok_code},
            headers=alice_headers,
        ).status_code
        == 200
    )
    assert (
        alice_browser.post(
            f"/api/blackjack/rooms/{ok_code}/command",
            json={"action": "leave"},
            headers=alice_headers,
        ).status_code
        == 200
    )
    assert db.session.get(Room, ok_code).payload["removed"].get("account:1") == "left"

    # Alice signs out on browser and joins BOTH lobbies as a guest
    guest_headers = {k: v for k, v in alice_headers.items() if k != "X-Test-User"}
    assert (
        alice_browser.post(
            "/api/blackjack/lobbies/join",
            json={"code": banned_code, "guestName": "SneakyGuest"},
            headers=guest_headers,
        ).status_code
        == 200
    )
    assert (
        alice_browser.post(
            "/api/blackjack/lobbies/join",
            json={"code": ok_code, "guestName": "FriendlyGuest"},
            headers=guest_headers,
        ).status_code
        == 200
    )
    with alice_browser.session_transaction() as sess_data:
        guest_key = sess_data["guest"]

    # Seed departure timers and connect guest sockets to both lobbies
    runtime.lobby_departures[(banned_code, guest_key)] = time.time() + 60.0
    runtime.lobby_departures[(ok_code, guest_key)] = time.time() + 60.0

    sio_guest_banned = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_browser,
        headers={"Origin": "http://localhost:3005"},
        auth={"csrf_token": guest_headers["X-Blackjack-CSRF"]},
    )
    assert (
        sio_guest_banned.emit(
            "blackjack:join", {"code": banned_code}, namespace="/blackjack", callback=True
        )["room"]["code"]
        == banned_code
    )
    sio_guest_banned.get_received("/blackjack")

    sio_guest_ok = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_browser,
        headers={"Origin": "http://localhost:3005"},
        auth={"csrf_token": guest_headers["X-Blackjack-CSRF"]},
    )
    assert (
        sio_guest_ok.emit(
            "blackjack:join", {"code": ok_code}, namespace="/blackjack", callback=True
        )["room"]["code"]
        == ok_code
    )
    sio_guest_ok.get_received("/blackjack")

    # Alice signs back in -> GET /api/blackjack/session runs transfer_guest_lobbies
    sess_resp = alice_browser.get("/api/blackjack/session", headers=alice_headers)
    assert sess_resp.status_code == 200

    # Banned lobby: guest seat removed (NOT upgraded), ban preserved, guest socket kicked with removed_by_host
    banned_row = db.session.get(Room, banned_code)
    assert [s["displayName"] for s in banned_row.payload["seats"]] == ["Bob"]
    assert banned_row.payload["removed"].get("account:1") == "removed_by_host"
    assert (banned_code, guest_key) not in runtime.lobby_departures
    assert not sio_guest_banned.is_connected("/blackjack")
    banned_events = [
        pkt
        for pkt in sio_guest_banned.queue
        if pkt["namespace"] == "/blackjack" and pkt["name"] == "blackjack:removed"
    ]
    assert banned_events == [
        {
            "name": "blackjack:removed",
            "args": [{"code": banned_code, "reason": "removed_by_host"}],
            "namespace": "/blackjack",
        }
    ]
    alice_banned_get = alice_browser.get(
        f"/api/blackjack/rooms/{banned_code}", headers=alice_headers
    )
    assert alice_banned_get.status_code == 403
    assert alice_banned_get.get_json()["reason"] == "removed_by_host"

    # Non-banned lobby: guest seat legitimately upgraded, stale "left" & lobby_departures cleared
    ok_row = db.session.get(Room, ok_code)
    assert [s["displayName"] for s in ok_row.payload["seats"]] == ["Charlie", "Alice"]
    assert "account:1" not in (ok_row.payload.get("removed") or {})
    assert (ok_code, guest_key) not in runtime.lobby_departures
    assert not sio_guest_ok.is_connected("/blackjack")
    ok_events = [
        pkt
        for pkt in sio_guest_ok.queue
        if pkt["namespace"] == "/blackjack" and pkt["name"] == "blackjack:removed"
    ]
    assert ok_events == [
        {
            "name": "blackjack:removed",
            "args": [{"code": ok_code, "reason": "signed_in"}],
            "namespace": "/blackjack",
        }
    ]

    # --- Path B: join_lobby when guest_lobbies_claimed is already set ---
    banned_code_2 = bob_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 4, "bankroll": 1000},
        headers=bob_headers,
    ).get_json()["room"]["code"]
    alice_seat_2 = alice_browser.post(
        "/api/blackjack/lobbies/join",
        json={"code": banned_code_2},
        headers=alice_headers,
    ).get_json()["room"]["mySeatId"]
    assert (
        bob_client.post(
            f"/api/blackjack/rooms/{banned_code_2}/command",
            json={"action": "remove_player", "seatId": alice_seat_2},
            headers=bob_headers,
        ).status_code
        == 200
    )

    # Alice signs out, joins banned_code_2 as guest, connects guest socket
    assert (
        alice_browser.post(
            "/api/blackjack/lobbies/join",
            json={"code": banned_code_2, "guestName": "SneakyGuest2"},
            headers=guest_headers,
        ).status_code
        == 200
    )
    sio_guest_b2 = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_browser,
        headers={"Origin": "http://localhost:3005"},
        auth={"csrf_token": guest_headers["X-Blackjack-CSRF"]},
    )
    assert (
        sio_guest_b2.emit(
            "blackjack:join", {"code": banned_code_2}, namespace="/blackjack", callback=True
        )["room"]["code"]
        == banned_code_2
    )
    sio_guest_b2.get_received("/blackjack")

    # Force guest_lobbies_claimed so POST /lobbies/join hits Path B directly
    with alice_browser.session_transaction() as sess_data:
        sess_data["guest_lobbies_claimed"] = f"1:{sess_data['guest']}"

    rejoin_resp = alice_browser.post(
        "/api/blackjack/lobbies/join",
        json={"code": banned_code_2},
        headers=alice_headers,
    )
    assert rejoin_resp.status_code == 403
    assert rejoin_resp.get_json()["code"] == "REMOVED_BY_HOST"
    assert rejoin_resp.get_json()["reason"] == "removed_by_host"

    # Guest seat dropped, ban intact, guest socket disconnected with removed_by_host
    b2_row = db.session.get(Room, banned_code_2)
    assert [s["displayName"] for s in b2_row.payload["seats"]] == ["Bob"]
    assert b2_row.payload["removed"].get("account:1") == "removed_by_host"
    assert not sio_guest_b2.is_connected("/blackjack")
    b2_events = [
        pkt
        for pkt in sio_guest_b2.queue
        if pkt["namespace"] == "/blackjack" and pkt["name"] == "blackjack:removed"
    ]
    assert b2_events == [
        {
            "name": "blackjack:removed",
            "args": [{"code": banned_code_2, "reason": "removed_by_host"}],
            "namespace": "/blackjack",
        }
    ]


def test_spectators_disconnected_when_online_table_closes_on_leave_or_deletion(app_ctx):
    app, socketio, runtime = app_ctx

    # Case 1: Last seated human leaves an active online table
    alice_client, alice_headers = make_client(app, user_id=1)
    charlie_client, charlie_headers = make_client(app, user_id=3)

    code1 = alice_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 3, "bankroll": 1000},
        headers=alice_headers,
    ).get_json()["room"]["code"]
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{code1}/command",
            json={"action": "start", "fillBots": True},
            headers=alice_headers,
        ).status_code
        == 200
    )

    sio_spec_1 = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=charlie_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "3"},
        auth={"csrf_token": charlie_headers["X-Blackjack-CSRF"]},
    )
    join_ack_1 = sio_spec_1.emit(
        "blackjack:join", {"code": code1}, namespace="/blackjack", callback=True
    )
    assert join_ack_1["room"]["spectating"] is True
    assert any(c == code1 and a == "account:3" for c, a in runtime.spectators.values())
    sio_spec_1.get_received("/blackjack")

    leave_resp = alice_client.post(
        f"/api/blackjack/rooms/{code1}/command",
        json={"action": "leave"},
        headers=alice_headers,
    )
    assert leave_resp.status_code == 200
    assert db.session.get(Room, code1).status == "closed"

    assert not sio_spec_1.is_connected("/blackjack")
    assert not any(c == code1 for c, _ in runtime.spectators.values())
    spec1_removed = [
        pkt
        for pkt in sio_spec_1.queue
        if pkt["namespace"] == "/blackjack" and pkt["name"] == "blackjack:removed"
    ]
    assert spec1_removed == [
        {
            "name": "blackjack:removed",
            "args": [{"code": code1, "reason": "room_closed"}],
            "namespace": "/blackjack",
        }
    ]

    # Case 2: Last seated human's account is deleted via internal delete-user callback
    bob_client, bob_headers = make_client(app, user_id=2)
    code2 = bob_client.post(
        "/api/blackjack/lobbies",
        json={"capacity": 3, "bankroll": 1000},
        headers=bob_headers,
    ).get_json()["room"]["code"]
    assert (
        bob_client.post(
            f"/api/blackjack/rooms/{code2}/command",
            json={"action": "start", "fillBots": True},
            headers=bob_headers,
        ).status_code
        == 200
    )

    sio_spec_2 = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=charlie_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "3"},
        auth={"csrf_token": charlie_headers["X-Blackjack-CSRF"]},
    )
    join_ack_2 = sio_spec_2.emit(
        "blackjack:join", {"code": code2}, namespace="/blackjack", callback=True
    )
    assert join_ack_2["room"]["spectating"] is True
    assert any(c == code2 and a == "account:3" for c, a in runtime.spectators.values())
    sio_spec_2.get_received("/blackjack")

    del_resp = bob_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 2, "request_id": "s" * 32},
        headers={
            "X-Cards-Service": "accounts",
            "Authorization": f"Bearer {DELETE_TOKEN}",
        },
    )
    assert del_resp.status_code == 200
    assert db.session.get(Room, code2).status == "closed"

    assert not sio_spec_2.is_connected("/blackjack")
    assert not any(c == code2 for c, _ in runtime.spectators.values())
    spec2_removed = [
        pkt
        for pkt in sio_spec_2.queue
        if pkt["namespace"] == "/blackjack" and pkt["name"] == "blackjack:removed"
    ]
    assert spec2_removed == [
        {
            "name": "blackjack:removed",
            "args": [{"code": code2, "reason": "room_closed"}],
            "namespace": "/blackjack",
        }
    ]
