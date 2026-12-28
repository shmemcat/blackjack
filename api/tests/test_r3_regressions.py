"""Round 3 backend & script audit regression tests (#582-1 through #582-6)."""

from __future__ import annotations

from pathlib import Path
import threading
import time

import pytest

from blackjack_server import engine
from blackjack_server.account_cleanup import delete_user_data
from blackjack_server.application import create_app
from blackjack_server.game_limits import (
    CREATION_WINDOW_SECONDS,
    MAX_CREATIONS_PER_WINDOW,
    MAX_TRACKED_ACTORS,
    CreationLimiter,
    LimitExceeded,
)
from blackjack_server.models import (
    AchievementUnlock,
    DeletedAccount,
    HandResult,
    PracticeStats,
    Room,
    Wallet,
    db,
)
from blackjack_server.runtime import (
    MAX_ACTOR_PREF_ENTRIES,
    Rejected,
)
from blackjack_server.statistics import (
    AccountDeletedError,
    record_practice_answer,
    unlock_client_achievement,
)
from conftest import DELETE_TOKEN, make_client


def _card(rank: str, suit: str = "spades", idx: int = 0) -> dict:
    return {"id": f"{rank}{suit[0].upper()}-{idx}", "rank": rank, "suit": suit, "faceDown": False}


# ---------------------------------------------------------------------------
# #582-1 [HIGH]: rehearse-release.mjs one-off exec must not import wsgi:app
#                or trigger startup recovery / competing clock thread
# ---------------------------------------------------------------------------


def test_rehearse_release_exec_disables_worker_and_startup_recovery(tmp_path, accounts):
    script_path = Path(__file__).resolve().parents[2] / "scripts" / "rehearse-release.mjs"
    source = script_path.read_text(encoding="utf-8")

    # Must not import blackjack_server.wsgi in the one-off exec command
    assert "blackjack_server.wsgi" not in source
    assert "BLACKJACK_START_WORKER=0" in source
    assert "BLACKJACK_RECOVER_ON_STARTUP=0" in source
    assert '"BLACKJACK_START_WORKER": False' in source
    assert '"BLACKJACK_RECOVER_ON_STARTUP": False' in source

    # Functional proof: creating a one-off app with those flags against a live DB
    # leaves open rooms intact and does not spawn a competing clock thread.
    db_file = tmp_path / "rehearse_check.sqlite"
    db_uri = f"sqlite:///{db_file.as_posix()}"

    primary_app, _ = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": db_uri,
            "SECRET_KEY": "s" * 40,
            "BLACKJACK_AUTO_CREATE_SCHEMA": True,
            "BLACKJACK_START_WORKER": False,
            "BLACKJACK_RECOVER_ON_STARTUP": False,
            "BLACKJACK_REQUIRE_ACCOUNTS": True,
            "CARDS_GAME_ACCOUNT_TOKENS": {"blackjack": DELETE_TOKEN},
        },
        accounts_provider=accounts,
    )
    with primary_app.app_context():
        client, headers = make_client(primary_app, user_id=1)
        created = client.post("/api/blackjack/solo", json={}, headers=headers)
        assert created.status_code == 201
        code = created.get_json()["room"]["code"]

    # Simulate one-off exec check constructed with worker & startup recovery disabled
    one_off_app, _ = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": db_uri,
            "SECRET_KEY": "s" * 40,
            "BLACKJACK_AUTO_CREATE_SCHEMA": False,
            "BLACKJACK_START_WORKER": False,
            "BLACKJACK_RECOVER_ON_STARTUP": False,
            "BLACKJACK_REQUIRE_ACCOUNTS": True,
            "CARDS_GAME_ACCOUNT_TOKENS": {"blackjack": DELETE_TOKEN},
        },
        accounts_provider=accounts,
    )
    one_off_runtime = one_off_app.extensions["blackjack_runtime"]
    assert one_off_runtime.worker is None

    with one_off_app.app_context():
        row = db.session.get(Room, code)
        assert row is not None
        assert row.status == "playing"
        assert not row.payload.get("closed")


# ---------------------------------------------------------------------------
# #582-2 [HIGH]: Concurrent account deletion must never resurrect Wallet rows
#                or allow post-deletion runtime operations / socket subscribe
# ---------------------------------------------------------------------------


def test_runtime_rejects_deleted_account_under_lock_without_wallet_resurrection(
    app_ctx, accounts
):
    app, socketio, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    # Bob creates an online room so we can also test join_lobby, state, command, subscribe
    online_code = bob_client.post(
        "/api/blackjack/lobbies", json={}, headers=bob_headers
    ).get_json()["room"]["code"]

    # Ensure Alice has an initial wallet & socket connection
    assert alice_client.get("/api/blackjack/wallet", headers=alice_headers).status_code == 200
    assert Wallet.query.filter_by(user_id=1).count() == 1

    # Delete Alice
    res = delete_user_data(1, "del-r3-wallet", runtime)
    assert res["deleted"] is True
    assert db.session.get(DeletedAccount, 1) is not None
    assert Wallet.query.filter_by(user_id=1).count() == 0

    # Simulate a request whose resolve_actor() already ran BEFORE deletion committed
    # and now enters runtime methods holding `actor` for deleted user 1.
    stale_actor = {
        "key": "account:1",
        "guest_key": "guest:stale-alice",
        "user": accounts.users[1],
    }

    calls = [
        lambda: runtime.get_wallet_view(stale_actor, utc_offset=-360, time_zone="America/Denver"),
        lambda: runtime.claim_daily(stale_actor, utc_offset=-360),
        lambda: runtime.create_solo(stale_actor),
        lambda: runtime.create_lobby(stale_actor),
        lambda: runtime.join_lobby(stale_actor, online_code),
        lambda: runtime.state(stale_actor, online_code),
        lambda: runtime.command(stale_actor, online_code, {"action": "take_seat"}),
        lambda: runtime.subscribe("sid-stale-alice", online_code, stale_actor),
    ]
    for fn in calls:
        with pytest.raises(Rejected) as exc_info:
            fn()
        assert exc_info.value.code == "ACCOUNT_DELETED"
        assert exc_info.value.status == 401

    # Critical invariant: ZERO Wallet rows resurrected and ZERO socket subscriptions attached
    assert Wallet.query.filter_by(user_id=1).count() == 0
    assert Wallet.query.filter_by(actor_key="account:1").count() == 0
    assert "sid-stale-alice" not in runtime.connections
    assert "sid-stale-alice" not in runtime.spectators
    assert "account:1" not in runtime.user_sockets
    assert "account:1" not in runtime.actor_utc_offsets
    assert "account:1" not in runtime.actor_time_zones


def test_concurrent_deletion_race_wallet_and_socket_subscribe(app_ctx, accounts, monkeypatch):
    app, socketio, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    online_code = bob_client.post(
        "/api/blackjack/lobbies", json={}, headers=bob_headers
    ).get_json()["room"]["code"]

    # Connect Alice's socket before deletion
    sio_alice = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
        auth={"csrf": alice_headers["X-Blackjack-CSRF"]},
    )
    assert sio_alice.is_connected("/blackjack")

    # Gate delete_user_data inside runtime.lock before commit so concurrent
    # get_wallet_view / claim_daily / subscribe block on runtime.lock after
    # resolve_actor would have already succeeded.
    entered_delete = threading.Event()
    allow_commit = threading.Event()
    orig_commit = db.session.commit

    def gated_commit():
        if threading.current_thread().name == "r3-delete-thread":
            entered_delete.set()
            allow_commit.wait(timeout=5.0)
        return orig_commit()

    monkeypatch.setattr(db.session, "commit", gated_commit)

    stale_actor = {
        "key": "account:1",
        "guest_key": "guest:r3-race",
        "user": accounts.users[1],
    }
    race_results: list[tuple[str, str | None, int | None]] = []

    def run_delete():
        with app.app_context():
            delete_user_data(1, "del-r3-concurrent", runtime)
            db.session.remove()

    def run_racing_ops():
        with app.app_context():
            for name, op in (
                ("wallet", lambda: runtime.get_wallet_view(stale_actor)),
                ("daily", lambda: runtime.claim_daily(stale_actor)),
                ("join_lobby", lambda: runtime.join_lobby(stale_actor, online_code)),
                ("subscribe", lambda: runtime.subscribe("sid-race", online_code, stale_actor)),
            ):
                try:
                    op()
                    race_results.append((name, None, 200))
                except Rejected as err:
                    race_results.append((name, err.code, err.status))
            db.session.remove()

    t_del = threading.Thread(target=run_delete, name="r3-delete-thread")
    t_del.start()
    assert entered_delete.wait(timeout=5.0)

    t_ops = threading.Thread(target=run_racing_ops, name="r3-ops-thread")
    t_ops.start()
    time.sleep(0.05)  # Ensure racing ops are queued behind runtime.lock
    allow_commit.set()

    t_del.join(timeout=5.0)
    t_ops.join(timeout=5.0)

    assert len(race_results) == 4
    for name, code, status in race_results:
        assert code == "ACCOUNT_DELETED", f"{name} returned {code}"
        assert status == 401, f"{name} returned {status}"

    # Verify zero resurrected wallets or spectator sockets
    assert Wallet.query.filter_by(user_id=1).count() == 0
    assert "sid-race" not in runtime.spectators
    assert "sid-race" not in runtime.connections

    # Verify Socket.IO blackjack:join also returns ok:False + ACCOUNT_DELETED and disconnects
    # even if _resolve_socket_actor were bypassed and runtime.subscribe raised Rejected.
    ack = sio_alice.emit(
        "blackjack:join",
        {"code": online_code},
        namespace="/blackjack",
        callback=True,
    )
    assert ack["ok"] is False
    assert ack["code"] == "ACCOUNT_DELETED"
    assert not sio_alice.is_connected("/blackjack")


def test_socket_join_subscribe_race_drops_socket_and_returns_ok_false(
    app_ctx, accounts, monkeypatch
):
    """If subscribe() itself raises ACCOUNT_DELETED (post-resolve_actor race), socket disconnects."""
    app, socketio, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    online_code = bob_client.post(
        "/api/blackjack/lobbies", json={}, headers=bob_headers
    ).get_json()["room"]["code"]

    sio_alice = socketio.test_client(
        app,
        namespace="/blackjack",
        flask_test_client=alice_client,
        headers={"Origin": "http://localhost:3005", "X-Test-User": "1"},
        auth={"csrf": alice_headers["X-Blackjack-CSRF"]},
    )
    assert sio_alice.is_connected("/blackjack")

    # Simulate deletion committing between _resolve_socket_actor() and runtime.subscribe()
    orig_subscribe = runtime.subscribe

    def delete_then_subscribe(sid, code, actor):
        delete_user_data(1, "del-between-resolve-and-subscribe", runtime)
        return orig_subscribe(sid, code, actor)

    monkeypatch.setattr(runtime, "subscribe", delete_then_subscribe)

    ack = sio_alice.emit(
        "blackjack:join",
        {"code": online_code},
        namespace="/blackjack",
        callback=True,
    )
    assert ack["ok"] is False
    assert ack["code"] == "ACCOUNT_DELETED"
    assert not sio_alice.is_connected("/blackjack")
    assert Wallet.query.filter_by(user_id=1).count() == 0


# ---------------------------------------------------------------------------
# #582-3 [MEDIUM]: practice/answer & achievements must return 401 ACCOUNT_DELETED
#                  (never 500 or 400 INVALID_ACHIEVEMENT) when deletion races
# ---------------------------------------------------------------------------


def test_practice_answer_and_achievements_return_401_account_deleted_on_race(
    app_ctx, monkeypatch
):
    app, _, runtime = app_ctx
    bob_client, bob_headers = make_client(app, user_id=2)

    # First verify normal invalid achievement ID still returns 400 INVALID_ACHIEVEMENT
    bad_ach = bob_client.post(
        "/api/blackjack/achievements",
        json={"id": "not_a_real_client_achievement"},
        headers=bob_headers,
    )
    assert bad_ach.status_code == 400
    assert bad_ach.get_json()["code"] == "INVALID_ACHIEVEMENT"

    # Simulate the race where require_signed_in() passed, and deletion committed
    # right before record_practice_answer() / unlock_client_achievement() ran.
    orig_practice = record_practice_answer
    orig_unlock = unlock_client_achievement

    def delete_before_practice(user_id, category, correct, **kwargs):
        delete_user_data(user_id, "del-r3-practice-race", runtime)
        return orig_practice(user_id, category, correct, **kwargs)

    monkeypatch.setattr(
        "blackjack_server.application.record_practice_answer", delete_before_practice
    )
    resp_practice = bob_client.post(
        "/api/blackjack/practice/answer",
        json={"category": "hard", "correct": True},
        headers=bob_headers,
    )
    assert resp_practice.status_code == 401
    assert resp_practice.is_json
    assert resp_practice.get_json()["code"] == "ACCOUNT_DELETED"
    assert PracticeStats.query.filter_by(user_id=2).count() == 0

    # Now test POST /api/blackjack/achievements in the exact same race for user 3
    charlie_client, charlie_headers = make_client(app, user_id=3)

    def delete_before_unlock(user_id, ach_id):
        delete_user_data(user_id, "del-r3-ach-race", runtime)
        return orig_unlock(user_id, ach_id)

    monkeypatch.setattr(
        "blackjack_server.application.unlock_client_achievement", delete_before_unlock
    )
    resp_ach = charlie_client.post(
        "/api/blackjack/achievements",
        json={"id": "geezer"},
        headers=charlie_headers,
    )
    assert resp_ach.status_code == 401
    assert resp_ach.is_json
    assert resp_ach.get_json()["code"] == "ACCOUNT_DELETED"
    assert AchievementUnlock.query.filter_by(user_id=3).count() == 0

    # AccountDeletedError remains a ValueError subclass for backward compatibility
    with pytest.raises(AccountDeletedError) as exc_info:
        orig_practice(2, "hard", True)
    assert isinstance(exc_info.value, ValueError)
    assert "Account deleted" in str(exc_info.value)


# ---------------------------------------------------------------------------
# #582-4 [MEDIUM]: _force_settle_round handles 6-seat (5-bot 2+2 resplit)
#                  without truncating mid-round and dropping human wagers
# ---------------------------------------------------------------------------


def test_force_settle_round_completes_5_bot_resplit_and_settles_human_wallet(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)

    # Create a 6-seat solo table: 1 human (Alice) + 5 bots
    created = alice_client.post(
        "/api/blackjack/solo", json={"botCount": 5}, headers=alice_headers
    )
    assert created.status_code == 201
    code = created.get_json()["room"]["code"]

    # Place $100 wager for Alice
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "clear_bet"},
            headers=alice_headers,
        ).status_code
        == 200
    )
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "add_chip", "amount": 100},
            headers=alice_headers,
        ).status_code
        == 200
    )

    # Stack the shoe with valid 6-deck card counts (<=24 per rank) so:
    # - Deal order: pass 1 (seat 0..5, dealer down), pass 2 (seat 0..5, dealer up)
    #   Seat 0 (Alice): 10 + K = 20 (wins against dealer 17!)
    #   Seats 1..5 (5 bots): 2 + 2 each -> bots split vs dealer 7 upcard, and draw
    #   more 2s (resplitting to 3 hands each!) followed by 3s/4s so every bot hits
    #   multiple times -> >80 total iterations across dealing + 5 bots + dealer!
    #   Dealer: 10 (hole) + 7 (upcard) = 17 (stands immediately on reveal).
    idx = 0

    def c(rank: str) -> dict:
        nonlocal idx
        suits = ("spades", "hearts", "diamonds", "clubs")
        card = _card(rank, suits[idx % 4], idx)
        idx += 1
        return card

    # Pass 1: Alice 10, 5 bots get 2, Dealer hole 10
    dealt_cards = [c("10"), c("2"), c("2"), c("2"), c("2"), c("2"), c("10")]
    # Pass 2: Alice K, 5 bots get 2, Dealer up 7
    dealt_cards += [c("K"), c("2"), c("2"), c("2"), c("2"), c("2"), c("7")]

    # Bot split & hit draws: each of 5 bots splits 2+2 -> draws (2, 3) on split 1,
    # resplits 2+2 -> draws (3, 3) on split 2, then hits low cards (3s/4s/5s/6s)
    # before standing/busting. Keep each rank <= 24 (6 decks = 24 of each rank).
    bot_draws = []
    # 5 bots * (2 cards on first split + 2 cards on second split + 10 hit cards) = 70 draws
    # Already used 10 twos in initial deal, leaving 14 twos available (1 per bot for resplit = 5).
    for _ in range(5):
        bot_draws.extend(
            [
                c("2"),  # split 1 hand A gets 2 -> 2+2 -> resplit!
                c("3"),  # split 1 hand B gets 3 -> 2+3=5
                c("3"),  # split 2 hand A gets 3 -> 2+3=5
                c("3"),  # split 2 hand B gets 3 -> 2+3=5
                # Hits for hand 1 (5 -> 8 -> 11 -> 15 -> 19)
                c("3"),
                c("3"),
                c("4"),
                c("4"),
                # Hits for hand 2 (5 -> 9 -> 13 -> 17)
                c("4"),
                c("4"),
                c("4"),
                # Hits for hand 3 (5 -> 9 -> 14 -> 19)
                c("4"),
                c("5"),
                c("5"),
            ]
        )
    # Pad tail of shoe so draw_from_shoe never runs low/reshuffles mid-round
    tail = [c(r) for r in ("6", "7", "8", "9", "J", "Q") * 30]

    row = db.session.get(Room, code)
    payload = dict(row.payload)
    # Lock bot bets explicitly so lock_bet starts dealing immediately
    for s in payload["seats"]:
        if s["isBot"]:
            s["bet"] = 25
            s["betLocked"] = True
    payload["shoe"] = dealt_cards + bot_draws + tail
    payload["needsShuffle"] = False
    row.payload = payload
    db.session.commit()

    # Alice locks her $100 bet -> round enters `dealing`, wallet debited to $4,900
    lock_resp = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    )
    assert lock_resp.status_code == 200
    assert lock_resp.get_json()["room"]["phase"] == "dealing"
    assert alice_client.get("/api/blackjack/wallet", headers=alice_headers).get_json()["wallet"]["balance"] == 4900

    # Alice leaves immediately during `dealing` -> triggers _force_settle_round + mark_closed
    leave_resp = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "leave"},
        headers=alice_headers,
    )
    assert leave_resp.status_code == 200

    # Room must be settled AND closed, HandResult recorded, and Alice's winning 20 vs 17
    # must credit her wallet from $4,900 to $5,100!
    closed_row = db.session.get(Room, code)
    assert closed_row.status == "closed"
    assert closed_row.payload["closed"] is True
    assert closed_row.payload["phase"] == "settled"
    assert closed_row.payload["seats"][0]["hands"][0]["outcome"] == "win"

    wallet_after = alice_client.get("/api/blackjack/wallet", headers=alice_headers).get_json()["wallet"]
    assert wallet_after["balance"] == 5100

    hr = HandResult.query.filter_by(room_code=code, user_id=1).first()
    assert hr is not None
    assert hr.net_profit_cents == 10000
    assert hr.bankroll_after_cents == 510000


def test_force_settle_round_fallback_guarantees_settlement_even_under_tiny_bound(
    app_ctx, monkeypatch
):
    """Even if FORCE_SETTLE_MAX_STEPS is artificially tiny, the fallback still settles cleanly."""
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)

    code = alice_client.post(
        "/api/blackjack/solo", json={"botCount": 2}, headers=alice_headers
    ).get_json()["room"]["code"]

    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "lock_bet"},
            headers=alice_headers,
        ).status_code
        == 200
    )

    # Artificially clamp main loop to 2 iterations so the deterministic fallback MUST finish the round
    monkeypatch.setattr("blackjack_server.runtime.FORCE_SETTLE_MAX_STEPS", 2)

    leave_resp = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "leave"},
        headers=alice_headers,
    )
    assert leave_resp.status_code == 200

    closed_row = db.session.get(Room, code)
    assert closed_row.status == "closed"
    assert closed_row.payload["phase"] == "settled"
    assert HandResult.query.filter_by(room_code=code, user_id=1).count() == 1


# ---------------------------------------------------------------------------
# #582-5 [LOW]: Spectator view() exposes take_seat actionToken so taking a seat
#               survives benign revision bumps
# ---------------------------------------------------------------------------


def test_spectator_action_token_allows_take_seat_after_benign_revision_bump(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    code = alice_client.post(
        "/api/blackjack/lobbies", json={}, headers=alice_headers
    ).get_json()["room"]["code"]

    # Bob views the online table as a spectator
    spec_view = bob_client.get(
        f"/api/blackjack/rooms/{code}", headers=bob_headers
    ).get_json()["room"]
    assert spec_view["spectating"] is True
    assert set(spec_view["actionTokens"]) == {"take_seat"}
    spec_revision = spec_view["revision"]
    take_seat_token = spec_view["actionTokens"]["take_seat"]
    assert isinstance(take_seat_token, str) and len(take_seat_token) == 64

    # Alice adds a chip -> benign revision bump (seats/phase/status unchanged)
    chip_resp = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "add_chip", "amount": 25},
        headers=alice_headers,
    )
    assert chip_resp.status_code == 200
    assert chip_resp.get_json()["room"]["revision"] == spec_revision + 1

    # Bob sends take_seat using the earlier revision + take_seat actionToken -> succeeds!
    seat_resp = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={
            "action": "take_seat",
            "revision": spec_revision,
            "actionToken": take_seat_token,
        },
        headers=bob_headers,
    )
    assert seat_resp.status_code == 200
    seated_view = seat_resp.get_json()["room"]
    assert seated_view["spectating"] is False
    assert seated_view["mySeatId"] is not None
    assert len(seated_view["seats"]) == 2

    # Closed online table spectator view must not expose take_seat
    row = db.session.get(Room, code)
    closed_data = dict(row.payload)
    closed_data["closed"] = True
    closed_view = runtime.view(closed_data, "account:3")
    assert closed_view["actionTokens"] == {}


# ---------------------------------------------------------------------------
# #582-6 [LOW]: Bounded actor_utc_offsets / actor_time_zones & CreationLimiter
# ---------------------------------------------------------------------------


def test_actor_pref_maps_are_bounded_and_cleaned_on_delete(app_ctx, accounts):
    app, _, runtime = app_ctx

    # Populate well past MAX_ACTOR_PREF_ENTRIES unique guest keys
    total = MAX_ACTOR_PREF_ENTRIES + 120
    for i in range(total):
        runtime._remember_actor_prefs(
            f"guest:flood-{i}",
            utc_offset=(i % 12) * 60,
            time_zone="America/Denver",
        )

    assert len(runtime.actor_utc_offsets) == MAX_ACTOR_PREF_ENTRIES
    assert len(runtime.actor_time_zones) == MAX_ACTOR_PREF_ENTRIES
    # Oldest entries were evicted, newest entries retained
    assert "guest:flood-0" not in runtime.actor_utc_offsets
    assert "guest:flood-0" not in runtime.actor_time_zones
    assert f"guest:flood-{total - 1}" in runtime.actor_utc_offsets
    assert f"guest:flood-{total - 1}" in runtime.actor_time_zones

    # Signed-in user prefs are popped on account deletion
    alice_client, alice_headers = make_client(app, user_id=1)
    assert (
        alice_client.get(
            "/api/blackjack/wallet",
            headers={
                **alice_headers,
                "X-Blackjack-UTC-Offset": "-360",
                "X-Blackjack-Timezone": "America/Denver",
            },
        ).status_code
        == 200
    )
    assert "account:1" in runtime.actor_utc_offsets
    assert "account:1" in runtime.actor_time_zones

    delete_user_data(1, "del-r3-prefs", runtime)
    assert "account:1" not in runtime.actor_utc_offsets
    assert "account:1" not in runtime.actor_time_zones


def test_creation_limiter_prunes_empty_deques_and_caps_tracked_actors():
    limiter = CreationLimiter(max_actors=8)
    t0 = 1000.0

    # check_rate on unknown actors must NOT allocate empty deque entries
    for i in range(50):
        limiter.check_rate(f"guest:probe-{i}", now=t0)
    assert len(limiter._events) == 0

    # Recording and later checking after window expires removes the empty deque
    limiter.record("guest:ephemeral", now=t0)
    assert "guest:ephemeral" in limiter._events
    limiter.check_rate("guest:ephemeral", now=t0 + CREATION_WINDOW_SECONDS + 1.0)
    assert "guest:ephemeral" not in limiter._events

    # Rate limit still enforces MAX_CREATIONS_PER_WINDOW within window
    for i in range(MAX_CREATIONS_PER_WINDOW):
        limiter.check_rate("guest:burst", now=t0 + i)
        limiter.record("guest:burst", now=t0 + i)
    with pytest.raises(LimitExceeded) as exc_info:
        limiter.check_rate("guest:burst", now=t0 + MAX_CREATIONS_PER_WINDOW)
    assert exc_info.value.code == "RATE_LIMITED"

    # Flooding beyond max_actors caps _events size cleanly
    for i in range(40):
        limiter.record(f"guest:flood-{i}", now=t0 + 10.0 + i * 0.01)
    assert len(limiter._events) <= 8
    assert "guest:flood-39" in limiter._events

    # Default cap is MAX_TRACKED_ACTORS (2048)
    default_limiter = CreationLimiter()
    assert default_limiter._max_actors == MAX_TRACKED_ACTORS
