"""Targeted regression tests for Round 2 backend audit findings (#571-1, #572-1..6)."""

from __future__ import annotations

import copy
from datetime import datetime, timedelta, timezone
import os
import subprocess
import sys
import threading
import time

import pytest
from sqlalchemy.exc import IntegrityError

from blackjack_server import schema as schema_mod, wallets
from blackjack_server.account_cleanup import delete_user_data
from blackjack_server.application import create_app
from blackjack_server.models import (
    AchievementUnlock,
    DeletedAccount,
    HandResult,
    PracticeStats,
    Room,
    Wallet,
    db,
)
from blackjack_server.statistics import (
    _stats_write_lock,
    record_practice_answer,
    record_settled_round,
    unlock_client_achievement,
)
from blackjack_server.storage_cleanup import (
    LOBBY_ABANDON_SECONDS,
    SOLO_ABANDON_SECONDS,
    cleanup_closed_rooms,
)

from conftest import FakeAccounts, make_client


# ---------------------------------------------------------------------------
# #572-1: Gate runtime.recover_on_startup() behind explicit config flag
# ---------------------------------------------------------------------------


def test_schema_cli_check_and_upgrade_never_close_or_mutate_live_rooms(tmp_path, monkeypatch):
    db_file = tmp_path / "schema_live.sqlite"
    db_url = f"sqlite:///{db_file.as_posix()}"
    base_cfg = {
        "TESTING": True,
        "SQLALCHEMY_DATABASE_URI": db_url,
        "SECRET_KEY": "s" * 40,
        "BLACKJACK_AUTO_CREATE_SCHEMA": True,
        "BLACKJACK_START_WORKER": False,
        "BLACKJACK_REQUIRE_ACCOUNTS": False,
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

    app, _ = create_app(dict(base_cfg), accounts_provider=FakeAccounts())
    runtime = app.extensions["blackjack_runtime"]
    with app.app_context():
        alice_client, alice_headers = make_client(app, user_id=1)
        bob_client, bob_headers = make_client(app, user_id=2)

        # Create a mid-hand solo table ($500 wager in flight) and an active online table
        solo_code = alice_client.post(
            "/api/blackjack/solo", json={}, headers=alice_headers
        ).get_json()["room"]["code"]
        row = db.session.get(Room, solo_code)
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
        alice_client.post(
            f"/api/blackjack/rooms/{solo_code}/command",
            json={"action": "lock_bet"},
            headers=alice_headers,
        )
        runtime.drain_room(solo_code)

        online_code = bob_client.post(
            "/api/blackjack/lobbies", json={}, headers=bob_headers
        ).get_json()["room"]["code"]

        solo_before = copy.deepcopy(db.session.get(Room, solo_code).payload)
        online_before = copy.deepcopy(db.session.get(Room, online_code).payload)
        assert solo_before["phase"] == "player_turn"
        assert db.session.get(Wallet, "account:1").balance_cents == 450_000

    # Even if BLACKJACK_RECOVER_ON_STARTUP=1 is set in env, schema CLI check & upgrade
    # MUST NOT recover, settle, or close any live rooms!
    env = {
        **os.environ,
        "BLACKJACK_DATABASE_URL": db_url,
        "BLACKJACK_SECRET_KEY": "s" * 40,
        "BLACKJACK_RECOVER_ON_STARTUP": "1",
        "BLACKJACK_START_WORKER": "1",
    }
    api_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    for action in ("check", "upgrade"):
        proc = subprocess.run(
            [sys.executable, "-m", "blackjack_server.schema", action],
            cwd=api_dir,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"schema {action} failed: {proc.stderr}"

    # Also invoke schema.main directly in-process with BLACKJACK_RECOVER_ON_STARTUP=1 in env
    monkeypatch.setenv("BLACKJACK_DATABASE_URL", db_url)
    monkeypatch.setenv("BLACKJACK_SECRET_KEY", "s" * 40)
    monkeypatch.setenv("BLACKJACK_RECOVER_ON_STARTUP", "1")
    schema_mod.main(["check"])
    schema_mod.main(["upgrade"])
    monkeypatch.delenv("BLACKJACK_RECOVER_ON_STARTUP", raising=False)

    # Verify live rooms and wallet are completely untouched
    verify_app, _ = create_app(dict(base_cfg), accounts_provider=FakeAccounts())
    with verify_app.app_context():
        solo_after = db.session.get(Room, solo_code)
        online_after = db.session.get(Room, online_code)
        assert solo_after.status == "playing"
        assert solo_after.payload["closed"] is False
        assert solo_after.payload["phase"] == "player_turn"
        assert solo_after.payload["revision"] == solo_before["revision"]
        assert online_after.status == "playing"
        assert online_after.payload["closed"] is False
        assert online_after.payload["revision"] == online_before["revision"]
        assert db.session.get(Wallet, "account:1").balance_cents == 450_000
        assert HandResult.query.filter_by(room_code=solo_code).count() == 0

    # When BLACKJACK_START_WORKER=0 via env (without explicit recover flag), create_app does NOT recover
    monkeypatch.setenv("BLACKJACK_START_WORKER", "0")
    monkeypatch.delenv("BLACKJACK_RECOVER_ON_STARTUP", raising=False)
    env_no_worker_app, _ = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": db_url,
            "SECRET_KEY": "s" * 40,
            "BLACKJACK_AUTO_CREATE_SCHEMA": False,
            "BLACKJACK_REQUIRE_ACCOUNTS": False,
        },
        accounts_provider=FakeAccounts(),
    )
    assert env_no_worker_app.config["BLACKJACK_RECOVER_ON_STARTUP"] is False
    with env_no_worker_app.app_context():
        assert db.session.get(Room, solo_code).status == "playing"
        assert db.session.get(Room, online_code).status == "playing"

    # Explicit BLACKJACK_RECOVER_ON_STARTUP=True DOES recover and settle live rooms
    recover_app, _ = create_app(
        {**base_cfg, "BLACKJACK_RECOVER_ON_STARTUP": True},
        accounts_provider=FakeAccounts(),
    )
    assert recover_app.config["BLACKJACK_RECOVER_ON_STARTUP"] is True
    with recover_app.app_context():
        assert db.session.get(Room, solo_code).status == "closed"
        assert db.session.get(Room, online_code).status == "closed"
        assert db.session.get(Wallet, "account:1").balance_cents == 550_000


# ---------------------------------------------------------------------------
# #572-2: tzdata installed & IANA timezone resolution works
# ---------------------------------------------------------------------------


def test_resolve_utc_offset_iana_america_denver_mst_and_mdt(app_ctx):
    app, _, _ = app_ctx
    winter_utc = datetime(2026, 1, 15, 12, 0, 0, tzinfo=timezone.utc)
    summer_utc = datetime(2026, 7, 15, 12, 0, 0, tzinfo=timezone.utc)

    # Even with utc_offset=0, IANA timeZone resolves exact MST (420) and MDT (360)
    assert (
        wallets.resolve_utc_offset(
            utc_offset=0, time_zone="America/Denver", now=winter_utc
        )
        == 420
    )
    assert (
        wallets.resolve_utc_offset(
            utc_offset=0, time_zone="America/Denver", now=summer_utc
        )
        == 360
    )

    # End-to-end HTTP claim with X-Blackjack-UTC-Offset: 0 and X-Blackjack-Timezone: America/Denver
    # must persist Denver's offset (420 or 360), never fall back to 0.
    client, headers = make_client(app, user_id=1)
    resp = client.post(
        "/api/blackjack/wallet/daily",
        json={},
        headers={
            **headers,
            "X-Blackjack-UTC-Offset": "0",
            "X-Blackjack-Timezone": "America/Denver",
        },
    )
    assert resp.status_code == 200
    w = db.session.get(Wallet, "account:1")
    assert w.last_daily_claim_offset in (360, 420)


# ---------------------------------------------------------------------------
# #572-3: Synchronized AchievementUnlock & deletion writes
# ---------------------------------------------------------------------------


def test_record_settled_round_handles_existing_and_integrity_error_unlocks(
    app_ctx, monkeypatch
):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)

    code = alice_client.post(
        "/api/blackjack/solo", json={}, headers=alice_headers
    ).get_json()["room"]["code"]
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "K", "suit": "clubs"},
        {"id": "s1-c4", "rank": "8", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 50
    row.payload = data
    db.session.commit()

    alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    )
    runtime.drain_room(code)

    # Verify _stats_write_lock is held during record_settled_round AND a concurrent
    # IntegrityError on an AchievementUnlock insert does NOT roll back HandResult or Wallet.
    lock_held_on_bundle = {"held": False}
    orig_bundle = sys.modules["blackjack_server.statistics"]._compute_user_profile_bundle

    def spy_bundle(uid: int):
        # Probe from a second thread: non-blocking acquire MUST fail if _stats_write_lock is held
        probe_acquired = [False]

        def probe():
            got = _stats_write_lock.acquire(blocking=False)
            if got:
                probe_acquired[0] = True
                _stats_write_lock.release()

        t = threading.Thread(target=probe)
        t.start()
        t.join()
        lock_held_on_bundle["held"] = not probe_acquired[0]
        return orig_bundle(uid)

    monkeypatch.setattr(
        "blackjack_server.statistics._compute_user_profile_bundle", spy_bundle
    )

    orig_flush = db.session.flush
    raised_once = {"done": False}

    def flaky_achievement_flush(*args, **kwargs):
        if not raised_once["done"] and any(
            isinstance(obj, AchievementUnlock) for obj in db.session.new
        ):
            raised_once["done"] = True
            raise IntegrityError("INSERT", {}, Exception("UNIQUE constraint failed"))
        return orig_flush(*args, **kwargs)

    monkeypatch.setattr(db.session, "flush", flaky_achievement_flush)

    alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "stand"},
        headers=alice_headers,
    )
    runtime.drain_room(code)

    assert lock_held_on_bundle["held"] is True
    assert raised_once["done"] is True
    # Outer transaction survived: wallet credited (+$50 -> $5,050) and HandResult recorded!
    assert db.session.get(Wallet, "account:1").balance_cents == 505_000
    assert HandResult.query.filter_by(room_code=code, user_id=1).count() == 1


def test_unlock_client_achievement_and_practice_serialize_against_delete_user_data(
    app_ctx, monkeypatch
):
    app, _, runtime = app_ctx

    # Verify _deleted_user_ids() in unlock_client_achievement runs INSIDE _stats_write_lock
    orig_deleted = sys.modules["blackjack_server.statistics"]._deleted_user_ids
    lock_held_during_deleted_check = {"held": False}

    def spy_deleted():
        probe_acquired = [False]

        def probe():
            got = _stats_write_lock.acquire(blocking=False)
            if got:
                probe_acquired[0] = True
                _stats_write_lock.release()

        t = threading.Thread(target=probe)
        t.start()
        t.join()
        lock_held_during_deleted_check["held"] = not probe_acquired[0]
        return orig_deleted()

    monkeypatch.setattr(
        "blackjack_server.statistics._deleted_user_ids", spy_deleted
    )
    unlocks = unlock_client_achievement(1, "geezer")
    assert "geezer" in unlocks
    assert lock_held_during_deleted_check["held"] is True

    # Verify delete_user_data holds _stats_write_lock while committing deletion, so a concurrent
    # unlock_client_achievement or record_practice_answer blocks until deletion commits and then
    # sees DeletedAccount instead of writing orphaned rows.
    monkeypatch.setattr(
        "blackjack_server.statistics._deleted_user_ids", orig_deleted
    )
    entered_delete = threading.Event()
    allow_delete_commit = threading.Event()
    orig_commit = db.session.commit

    def gated_commit():
        if threading.current_thread().name == "delete-thread":
            entered_delete.set()
            allow_delete_commit.wait(timeout=5.0)
        return orig_commit()

    monkeypatch.setattr(db.session, "commit", gated_commit)

    writer_errors: list[Exception] = []

    def concurrent_writers():
        with app.app_context():
            try:
                unlock_client_achievement(1, "geezer")
            except Exception as err:
                writer_errors.append(err)
            try:
                record_practice_answer(1, "hard", True)
            except Exception as err:
                writer_errors.append(err)
            db.session.remove()

    def run_delete():
        with app.app_context():
            delete_user_data(1, "del-sync-r2", runtime)
            db.session.remove()

    t_del = threading.Thread(target=run_delete, name="delete-thread")
    t_del.start()
    assert entered_delete.wait(timeout=5.0)

    t_writers = threading.Thread(target=concurrent_writers)
    t_writers.start()
    time.sleep(0.05)  # Give writers time to block on _stats_write_lock
    allow_delete_commit.set()

    t_del.join(timeout=5.0)
    t_writers.join(timeout=5.0)

    assert len(writer_errors) == 2
    assert all(
        isinstance(e, ValueError) and "Account deleted" in str(e) for e in writer_errors
    )
    # Zero orphaned rows remain for deleted user 1
    assert db.session.get(DeletedAccount, 1) is not None
    assert AchievementUnlock.query.filter_by(user_id=1).count() == 0
    assert PracticeStats.query.filter_by(user_id=1).count() == 0


# ---------------------------------------------------------------------------
# #572-4: take_seat authorizes via _viewer_seat_index before 409 ROOM_CLOSED
# ---------------------------------------------------------------------------


def test_command_take_seat_authorizes_before_closed_room_409(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)
    charlie_client, charlie_headers = make_client(app, user_id=3)
    dana_client, dana_headers = make_client(app, user_id=4)
    guest_client, guest_headers = make_client(app, user_id=None)

    code = alice_client.post(
        "/api/blackjack/lobbies", json={}, headers=alice_headers
    ).get_json()["room"]["code"]
    bob_client.post("/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers)
    charlie_join = charlie_client.post(
        "/api/blackjack/lobbies/join", json={"code": code}, headers=charlie_headers
    ).get_json()["room"]
    charlie_seat_id = charlie_join["mySeatId"]

    # Host removes Charlie -> banned with removed_by_host
    assert (
        alice_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "remove_player", "seatId": charlie_seat_id},
            headers=alice_headers,
        ).status_code
        == 200
    )

    # On an ACTIVE online table: banned Charlie gets 403, valid spectator Dana can take_seat (200)
    banned_active = charlie_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "take_seat"},
        headers=charlie_headers,
    )
    assert banned_active.status_code == 403
    assert banned_active.get_json()["reason"] == "removed_by_host"

    dana_take = dana_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "take_seat"},
        headers=dana_headers,
    )
    assert dana_take.status_code == 200
    assert dana_take.get_json()["room"]["spectating"] is False

    # Dana switches to watching so Dana is a non-seated spectator when room closes
    assert (
        dana_client.post(
            f"/api/blackjack/rooms/{code}/command",
            json={"action": "watch_table"},
            headers=dana_headers,
        ).status_code
        == 200
    )

    # Close the online room while Alice and Bob remain seated
    assert runtime.recover_on_startup() >= 1

    # Banned user on closed online room -> 403 NOT_SEATED with reason="removed_by_host"
    charlie_closed = charlie_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "take_seat"},
        headers=charlie_headers,
    )
    assert charlie_closed.status_code == 403
    assert charlie_closed.get_json()["code"] == "NOT_SEATED"
    assert charlie_closed.get_json()["reason"] == "removed_by_host"

    # Unrelated non-member and logged-out guest on closed online room -> 403 NOT_SEATED
    dana_closed = dana_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "take_seat"},
        headers=dana_headers,
    )
    assert dana_closed.status_code == 403
    assert dana_closed.get_json()["code"] == "NOT_SEATED"

    guest_closed = guest_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "take_seat"},
        headers=guest_headers,
    )
    assert guest_closed.status_code == 403
    assert guest_closed.get_json()["code"] == "NOT_SEATED"

    # Seated members (Alice & Bob) on closed online room -> 409 ROOM_CLOSED
    alice_closed = alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "take_seat"},
        headers=alice_headers,
    )
    assert alice_closed.status_code == 409
    assert alice_closed.get_json()["code"] == "ROOM_CLOSED"

    bob_closed = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "take_seat"},
        headers=bob_headers,
    )
    assert bob_closed.status_code == 409
    assert bob_closed.get_json()["code"] == "ROOM_CLOSED"


# ---------------------------------------------------------------------------
# #572-5: HTTP poll timestamps prevent premature cleanup & clean up on close
# ---------------------------------------------------------------------------


def test_http_polling_keeps_room_alive_past_abandon_timeout_and_cleans_up_on_close(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)

    # Online table uses LOBBY_ABANDON_SECONDS
    code = alice_client.post(
        "/api/blackjack/lobbies", json={}, headers=alice_headers
    ).get_json()["room"]["code"]

    # Backdate room createdAt and seat lastSeen well past LOBBY_ABANDON_SECONDS
    old_ts = time.time() - LOBBY_ABANDON_SECONDS - 60.0
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["createdAt"] = old_ts
    data["seats"][0]["lastSeen"] = old_ts
    row.payload = data
    db.session.commit()

    # Client polls via HTTP GET (no Socket.IO connection) -> updates in-memory room_last_poll
    poll_resp = alice_client.get(f"/api/blackjack/rooms/{code}", headers=alice_headers)
    assert poll_resp.status_code == 200
    assert code in runtime.room_last_poll
    poll_ts = runtime.room_last_poll[code]

    # Cleanup running shortly after the HTTP poll MUST NOT reap the active room
    res_alive = cleanup_closed_rooms(runtime, now=poll_ts + 30.0)
    assert res_alive["closed_lobbies"] == 0
    assert db.session.get(Room, code).status == "playing"

    # Once polling stops for > LOBBY_ABANDON_SECONDS, cleanup closes the online room and cleans up room_last_poll
    res_reaped = cleanup_closed_rooms(runtime, now=poll_ts + LOBBY_ABANDON_SECONDS + 10.0)
    assert res_reaped["closed_lobbies"] == 1
    assert db.session.get(Room, code).status == "closed"
    assert code not in runtime.room_last_poll

    # Solo table uses SOLO_ABANDON_SECONDS and stays open across short disconnects/idle periods
    solo_code = alice_client.post(
        "/api/blackjack/solo", json={}, headers=alice_headers
    ).get_json()["room"]["code"]
    solo_poll_resp = alice_client.get(f"/api/blackjack/rooms/{solo_code}", headers=alice_headers)
    assert solo_poll_resp.status_code == 200
    solo_poll_ts = runtime.room_last_poll[solo_code]

    res_solo_alive = cleanup_closed_rooms(runtime, now=solo_poll_ts + LOBBY_ABANDON_SECONDS + 3600.0)
    assert res_solo_alive["closed_lobbies"] == 0
    assert db.session.get(Room, solo_code).status == "playing"

    res_solo_reaped = cleanup_closed_rooms(runtime, now=solo_poll_ts + SOLO_ABANDON_SECONDS + 10.0)
    assert res_solo_reaped["closed_lobbies"] == 1
    assert db.session.get(Room, solo_code).status == "closed"
    assert solo_code not in runtime.room_last_poll


# ---------------------------------------------------------------------------
# #572-6: Legacy wallet rows (last_daily_claim_offset IS NULL) require 20h cooldown
# ---------------------------------------------------------------------------


def test_legacy_wallet_without_offset_requires_full_20h_cooldown(app_ctx):
    app, _, _ = app_ctx
    with app.app_context():
        w = wallets.get_or_create_wallet("account:77", user_id=77)
        claim_time = datetime(2026, 12, 28, 10, 0, 0, tzinfo=timezone.utc)
        w.last_daily_claim_date = "2026-12-27"
        w.last_daily_claim_at = claim_time.replace(tzinfo=None)
        w.last_daily_claim_offset = None  # legacy row from before offset tracking
        db.session.commit()

        # 60 seconds later with an arbitrary minute offset placing midnight between claim_time and now:
        # 10:00 UTC with offset=-839 is 23:59 on Dec 28; 10:01 UTC with offset=-839 is 00:00 on Dec 29!
        # MUST be blocked because elapsed < TIMEZONE_SHIFT_COOLDOWN_SECONDS (20h).
        one_min_later = claim_time + timedelta(seconds=60)
        assert wallets.can_claim_daily(w, utc_offset=-839, now=one_min_later) is False

        # Still blocked at 19h59m59s
        just_under = claim_time + timedelta(seconds=wallets.TIMEZONE_SHIFT_COOLDOWN_SECONDS - 1)
        assert wallets.can_claim_daily(w, utc_offset=0, now=just_under) is False

        # Allowed at >= 20h once local calendar day advanced, and backfills last_daily_claim_offset
        at_cooldown = claim_time + timedelta(seconds=wallets.TIMEZONE_SHIFT_COOLDOWN_SECONDS)
        assert wallets.can_claim_daily(w, utc_offset=420, now=at_cooldown) is True
        wallets.apply_daily_claim(w, utc_offset=420, now=at_cooldown)
        assert w.last_daily_claim_offset == 420


# ---------------------------------------------------------------------------
# #571-1 (backend): settle_table_round clears waitingForNextRound for drop-ins
# ---------------------------------------------------------------------------


def test_mid_hand_drop_in_clears_waiting_for_next_round_on_settle(app_ctx):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    code = alice_client.post(
        "/api/blackjack/lobbies", json={}, headers=alice_headers
    ).get_json()["room"]["code"]
    row = db.session.get(Room, code)
    data = copy.deepcopy(row.payload)
    data["shoe"] = [
        {"id": "s1-c1", "rank": "10", "suit": "spades"},
        {"id": "s1-c2", "rank": "10", "suit": "hearts"},
        {"id": "s1-c3", "rank": "K", "suit": "clubs"},
        {"id": "s1-c4", "rank": "8", "suit": "diamonds"},
        *data["shoe"],
    ]
    data["seats"][0]["bet"] = 50
    row.payload = data
    db.session.commit()

    # Alice deals -> player_turn
    alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "lock_bet"},
        headers=alice_headers,
    )
    runtime.drain_room(code)

    # Bob drops in mid-hand -> waitingForNextRound is True while round is active
    join_room = bob_client.post(
        "/api/blackjack/lobbies/join", json={"code": code}, headers=bob_headers
    ).get_json()["room"]
    bob_seat = next(s for s in join_room["seats"] if s["displayName"] == "Bob")
    assert join_room["phase"] == "player_turn"
    assert bob_seat["waitingForNextRound"] is True
    assert bob_seat["hands"] == []

    # Alice stands -> round settles
    alice_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "stand"},
        headers=alice_headers,
    )
    runtime.drain_room(code)

    # Once settled, waitingForNextRound MUST be cleared for Bob so Bob is immediately ready
    bob_settled = bob_client.get(
        f"/api/blackjack/rooms/{code}", headers=bob_headers
    ).get_json()["room"]
    assert bob_settled["phase"] == "settled"
    bob_seat_settled = next(s for s in bob_settled["seats"] if s["displayName"] == "Bob")
    assert bob_seat_settled["waitingForNextRound"] is False
    assert bob_seat_settled["hands"] == []

    # Bob can immediately click next_round in settled phase to advance into betting
    next_resp = bob_client.post(
        f"/api/blackjack/rooms/{code}/command",
        json={"action": "next_round"},
        headers=bob_headers,
    )
    assert next_resp.status_code == 200
    assert next_resp.get_json()["room"]["phase"] == "betting"
