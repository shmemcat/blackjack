"""Tests for profile stats, all 5 leaderboards, Strategy Practice, achievements, deletion, and cleanup."""

from datetime import datetime, timedelta

from blackjack_server.models import (
    AchievementUnlock,
    DeletedAccount,
    HandResult,
    PracticeStats,
    Receipt,
    Room,
    db,
)
from blackjack_server.storage_cleanup import cleanup_closed_rooms, mark_closed
from blackjack_server.time_utils import utcnow
from conftest import DELETE_TOKEN, make_client


def _seed_result(
    *,
    room_code: str,
    round_number: int,
    shoe_id: str,
    user_id: int,
    mode: str,
    completed_at: datetime,
    round_won: bool = True,
    hands_played: int = 1,
    hands_won: int = 1,
    natural_blackjacks: int = 0,
    net_profit_cents: int = 10000,
    bankroll_after_cents: int = 150000,
    best_strategy_streak: int = 0,
    detail: dict | None = None,
):
    row = HandResult(
        room_code=room_code,
        round_number=round_number,
        shoe_id=shoe_id,
        user_id=user_id,
        mode=mode,
        completed_at=completed_at,
        hands_played=hands_played,
        hands_won=hands_won,
        hands_lost=0 if round_won else hands_played,
        hands_pushed=0,
        round_won=round_won,
        natural_blackjacks=natural_blackjacks,
        doubles_played=1 if (detail or {}).get("double_10_11_win") else 0,
        doubles_won=1 if (detail or {}).get("double_10_11_win") else 0,
        splits_played=0,
        splits_won=0,
        total_wagered_cents=10000,
        net_profit_cents=net_profit_cents,
        bankroll_after_cents=bankroll_after_cents,
        strategy_decisions=2,
        strategy_optimal=2,
        best_strategy_streak=best_strategy_streak,
        human_count=2 if mode == "online" else 1,
        table_capacity=6 if mode == "online" else 1,
        utc_offset_minutes=0,
        detail=detail or {},
    )
    db.session.add(row)


def test_profile_stats_results_practice_and_all_five_leaderboards(app_ctx, accounts):
    app, _, _ = app_ctx
    now = utcnow()
    last_month = (now.replace(day=1) - timedelta(days=2))

    # Seed Alice (1): strong Solo peak bankroll & High Roller single shoe net, plus old month record
    _seed_result(
        room_code="SOLO01",
        round_number=1,
        shoe_id="shoe-a-1",
        user_id=1,
        mode="solo",
        completed_at=now,
        natural_blackjacks=1,
        net_profit_cents=35000,
        bankroll_after_cents=620000,  # $6,200 -> unlocks velvet-vip
        best_strategy_streak=12,
        detail={"double_10_11_win": True, "holidays": ["christmas_spirit"]},
    )
    _seed_result(
        room_code="SOLO01",
        round_number=2,
        shoe_id="shoe-a-1",
        user_id=1,
        mode="solo",
        completed_at=now,
        net_profit_cents=45000,  # Same shoe -> total single shoe net $800
        bankroll_after_cents=665000,
        best_strategy_streak=14,
    )
    _seed_result(
        room_code="OLD001",
        round_number=1,
        shoe_id="shoe-a-old",
        user_id=1,
        mode="solo",
        completed_at=last_month,
        net_profit_cents=200000,  # $2,000 all-time single shoe net (not monthly)
        bankroll_after_cents=1200000,  # $12,000 all-time peak (unlocks velvet-vip >= $10k)
    )

    # Seed Bob (2): multiplayer wins leader & Strategy Practice champion
    for rnd in range(1, 5):
        _seed_result(
            room_code="MP0001",
            round_number=rnd,
            shoe_id="shoe-b-1",
            user_id=2,
            mode="online",
            completed_at=now,
            round_won=True,
            net_profit_cents=5000,
            bankroll_after_cents=120000,
            detail={"better_with_friends": True},
        )
    # Seed Charlie (3): tied with Alice on multiplayer? No, give 1 solo win
    _seed_result(
        room_code="SOLO03",
        round_number=1,
        shoe_id="shoe-c-1",
        user_id=3,
        mode="solo",
        completed_at=now,
        net_profit_cents=95000,  # $950 monthly shoe net (beats Alice's $800 monthly!)
        bankroll_after_cents=200000,
    )
    db.session.commit()

    # Bob answers 10 Strategy Practice questions correctly -> unlocks practice_streak!
    bob_client, bob_headers = make_client(app, user_id=2)
    for i in range(10):
        resp = bob_client.post(
            "/api/blackjack/practice/answer",
            json={"category": ("hard", "soft", "pairs")[i % 3], "correct": True},
            headers=bob_headers,
        )
        assert resp.status_code == 200
    last_payload = resp.get_json()
    assert last_payload["practice"]["bestStreak"] == 10
    assert any(a["id"] == "practice_streak" for a in last_payload["newly_unlocked"])

    # Alice unlocks `geezer` via POST /api/blackjack/achievements
    alice_client, alice_headers = make_client(app, user_id=1)
    ach_resp = alice_client.post(
        "/api/blackjack/achievements",
        json={"id": "geezer", "userId": "1"},
        headers=alice_headers,
    )
    assert ach_resp.status_code == 200
    assert "geezer" in ach_resp.get_json()["unlocks"]

    # Guests cannot access /stats or /results
    guest_client, guest_headers = make_client(app, user_id=None)
    assert guest_client.get("/api/blackjack/stats", headers=guest_headers).status_code == 401
    assert guest_client.get("/api/blackjack/results", headers=guest_headers).status_code == 401

    # Alice's profile stats & paginated results
    stats = alice_client.get("/api/blackjack/stats", headers=alice_headers).get_json()["statistics"]
    assert stats["allTime"]["roundsPlayed"] == 3
    assert stats["allTime"]["blackjacks"] == 1
    assert stats["allTime"]["peakBankroll"] == "$12,000"
    assert stats["allTime"]["biggestHand"] == "+$2,000"
    assert stats["byPreset"]["Solo"]["roundsPlayed"] == 3
    assert stats["byPreset"]["Online"]["roundsPlayed"] == 0
    unlocked_ids = {a["id"] for a in stats["achievements"] if a["unlocked"]}
    assert {
        "newcomer",
        "first_light",
        "natural-21",
        "velvet-vip",
        "profit_milestone",
        "monster_hand",
        "geezer",
        "christmas_spirit",
    }.issubset(unlocked_ids)

    results_page = alice_client.get("/api/blackjack/results?offset=0", headers=alice_headers).get_json()
    assert len(results_page["results"]) == 3
    assert results_page["next_offset"] is None

    # 1. Bankroll Leaderboard (Live permanent standings, single column)
    from blackjack_server.models import Wallet
    db.session.merge(Wallet(actor_key="account:1", user_id=1, balance_cents=2600000))  # $26,000 -> parlor_tycoon
    db.session.merge(Wallet(actor_key="account:2", user_id=2, balance_cents=850000))
    db.session.merge(Wallet(actor_key="account:3", user_id=3, balance_cents=700000))
    db.session.commit()

    lb_bankroll = guest_client.get("/api/blackjack/leaderboard?category=bankroll").get_json()
    assert lb_bankroll["monthly"] == []
    assert lb_bankroll["all_time"][0]["username"] == "Alice"
    assert lb_bankroll["all_time"][0]["bankroll"] == 26000.0
    assert lb_bankroll["all_time"][0]["score_label"] == "$26,000"

    # Hitting #1 on Bankroll persistently unlocks "Top of the Felt" (top_of_the_board),
    # and $26,000 wallet unlocks "Parlor Tycoon" (parlor_tycoon).
    alice_stats_after = alice_client.get("/api/blackjack/stats", headers=alice_headers).get_json()["statistics"]
    alice_unlocked_after = {a["id"] for a in alice_stats_after["achievements"] if a["unlocked"]}
    assert "top_of_the_board" in alice_unlocked_after
    assert "parlor_tycoon" in alice_unlocked_after

    # 2. Net Profit Leaderboard (Monthly & All-Time, pure gameplay net excluding Daily $1,000)
    lb_profit = guest_client.get("/api/blackjack/leaderboard?category=net_profit").get_json()
    assert lb_profit["monthly"][0]["username"] == "Charlie"  # +$950 monthly > Alice's +$800
    assert lb_profit["monthly"][0]["net_profit"] == 950.0
    assert lb_profit["all_time"][0]["username"] == "Alice"  # +$2,800 all-time
    assert lb_profit["all_time"][0]["net_profit"] == 2800.0

    # 3. Biggest Hand Leaderboard (Monthly & All-Time, largest single-round win)
    lb_big = guest_client.get("/api/blackjack/leaderboard?category=biggest_hand").get_json()
    assert lb_big["monthly"][0]["username"] == "Charlie"  # +$950 single round
    assert lb_big["monthly"][0]["biggest_hand"] == 950.0
    assert lb_big["all_time"][0]["username"] == "Alice"  # +$2,000 single round
    assert lb_big["all_time"][0]["biggest_hand"] == 2000.0

    # 4. Strategy Streak Leaderboard (combines live table streak & practice streak)
    lb_strat = guest_client.get("/api/blackjack/leaderboard?category=strategy_streak").get_json()
    assert lb_strat["monthly"][0]["username"] == "Alice"
    assert lb_strat["monthly"][0]["optimal_streak"] == 14
    assert lb_strat["monthly"][1]["username"] == "Bob"
    assert lb_strat["monthly"][1]["optimal_streak"] == 10

    # 5. Achievements Leaderboard (All-Time only, sister-site "X achievements" format)
    lb_ach = guest_client.get("/api/blackjack/leaderboard?category=achievements").get_json()
    assert lb_ach["monthly"] == []
    assert len(lb_ach["all_time"]) >= 2
    assert lb_ach["all_time"][0]["username"] == "Alice"
    assert lb_ach["all_time"][0]["score_label"].endswith("achievements")


def test_account_deletion_outage_fail_closed_and_storage_cleanup(app_ctx, accounts):
    app, _, runtime = app_ctx
    alice_client, alice_headers = make_client(app, user_id=1)

    # Create a solo room + practice answer + geezer unlock for Alice
    solo_code = alice_client.post(
        "/api/blackjack/solo",
        json={"bankroll": 1000},
        headers=alice_headers,
    ).get_json()["room"]["code"]
    alice_client.post(
        f"/api/blackjack/rooms/{solo_code}/command",
        json={"action": "add_chip", "amount": 25, "actionId": "del-receipt-1"},
        headers=alice_headers,
    )
    alice_client.post(
        "/api/blackjack/practice/answer",
        json={"category": "hard", "correct": True},
        headers=alice_headers,
    )
    alice_client.post(
        "/api/blackjack/achievements",
        json={"id": "geezer"},
        headers=alice_headers,
    )
    _seed_result(
        room_code=solo_code,
        round_number=1,
        shoe_id="shoe-del-1",
        user_id=1,
        mode="solo",
        completed_at=utcnow(),
    )
    db.session.commit()

    # Fail closed with 503 when Cards accounts is down for a signed-in user
    accounts.unavailable = True
    outage_resp = alice_client.get("/api/blackjack/stats", headers=alice_headers)
    assert outage_resp.status_code == 503
    assert outage_resp.get_json()["code"] == "ACCOUNTS_UNAVAILABLE"
    accounts.unavailable = False

    # Unauthorized deletion callback is rejected
    bad_del = alice_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 1, "request_id": "a" * 32},
        headers={"X-Cards-Service": "accounts", "Authorization": "Bearer wrong"},
    )
    assert bad_del.status_code == 401

    # Valid deletion callback wipes user stats, practice, unlocks, anonymizes receipts, closes solo room
    del_headers = {
        "X-Cards-Service": "accounts",
        "Authorization": f"Bearer {DELETE_TOKEN}",
    }
    ok_del = alice_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 1, "request_id": "b" * 32},
        headers=del_headers,
    )
    assert ok_del.status_code == 200
    assert ok_del.get_json() == {"version": 1, "deleted": True, "request_id": "b" * 32}

    assert db.session.get(DeletedAccount, 1) is not None
    assert HandResult.query.filter_by(user_id=1).count() == 0
    assert db.session.get(PracticeStats, 1) is None
    assert AchievementUnlock.query.filter_by(user_id=1).count() == 0
    assert db.session.get(Receipt, (solo_code, "del-receipt-1")).principal == "deleted"

    room_row = db.session.get(Room, solo_code)
    assert room_row.status == "closed"
    assert room_row.payload["seats"][0]["displayName"] == "Deleted player"

    # Idempotent second callback returns 200 with original request_id
    retry_del = alice_client.post(
        "/_internal/games/v1/blackjack/delete-user",
        json={"user_id": 1, "request_id": "c" * 32},
        headers=del_headers,
    )
    assert retry_del.status_code == 200
    assert retry_del.get_json()["request_id"] == "b" * 32

    # Storage cleanup compacts closed rooms >24h old and removes their receipts
    old_payload = dict(room_row.payload)
    mark_closed(old_payload, "account_deleted", now=1000.0)
    old_payload["_closed_at"] = 1000.0
    room_row.payload = old_payload
    db.session.commit()

    stats_cleanup = cleanup_closed_rooms(runtime, now=1000.0 + 30 * 3600)
    assert stats_cleanup["compacted_rooms"] == 1
    assert stats_cleanup["deleted_receipts"] == 1
    assert db.session.get(Room, solo_code).payload["_storage_pruned"] is True
    assert db.session.get(Receipt, (solo_code, "del-receipt-1")) is None


def test_unverified_accounts_are_excluded_from_all_five_leaderboards(app_ctx, accounts):
    from blackjack_server.account_remote import RemoteAccounts
    from blackjack_server.application import _allowed_origins
    from flask import Flask

    app, _, _ = app_ctx
    now = utcnow()
    last_month = now.replace(day=1) - timedelta(days=2)

    accounts.add_user(5, "UnverifiedTop", "cat", email_verified=False)

    # Seed verified Alice (1) and unverified UnverifiedTop (5) with higher scores in all 5 categories.
    for uid, mult in ((1, 1), (5, 10)):
        _seed_result(
            room_code=f"UVS{uid:03d}",
            round_number=1,
            shoe_id=f"uv-shoe-{uid}-cur",
            user_id=uid,
            mode="solo",
            completed_at=now,
            natural_blackjacks=1,
            net_profit_cents=50000 * mult,
            bankroll_after_cents=200000 * mult,
            best_strategy_streak=5 * mult,
        )
        _seed_result(
            room_code=f"UVO{uid:03d}",
            round_number=1,
            shoe_id=f"uv-shoe-{uid}-old",
            user_id=uid,
            mode="solo",
            completed_at=last_month,
            net_profit_cents=75000 * mult,
            bankroll_after_cents=300000 * mult,
            best_strategy_streak=6 * mult,
        )
        _seed_result(
            room_code=f"UVM{uid:03d}",
            round_number=1,
            shoe_id=f"uv-shoe-{uid}-mp",
            user_id=uid,
            mode="online",
            completed_at=now,
            round_won=True,
            net_profit_cents=10000 * mult,
            bankroll_after_cents=120000 * mult,
        )
        _seed_result(
            room_code=f"UVP{uid:03d}",
            round_number=1,
            shoe_id=f"uv-shoe-{uid}-mp-old",
            user_id=uid,
            mode="online",
            completed_at=last_month,
            round_won=True,
            net_profit_cents=10000 * mult,
            bankroll_after_cents=120000 * mult,
        )
        db.session.add(
            PracticeStats(
                user_id=uid,
                total_answered=10 * mult,
                total_correct=10 * mult,
                current_streak=10 * mult,
                best_streak=10 * mult,
                monthly_best_streak=10 * mult,
                best_streak_month=now.strftime("%Y-%m"),
                updated_at=now,
            )
        )
        db.session.add(
            AchievementUnlock(user_id=uid, achievement_id="geezer", earned_at=now)
        )
    db.session.commit()

    guest_client, _ = make_client(app, user_id=None)
    for category in ("net_profit", "biggest_hand", "strategy_streak"):
        data = guest_client.get(f"/api/blackjack/leaderboard?category={category}").get_json()
        assert [row["username"] for row in data["monthly"]] == ["Alice"]
        assert [row["username"] for row in data["all_time"]] == ["Alice"]

    for category in ("bankroll", "achievements"):
        data = guest_client.get(f"/api/blackjack/leaderboard?category={category}").get_json()
        assert data["monthly"] == []
        assert [row["username"] for row in data["all_time"]] == ["Alice"]

    # Unverified users must never receive top_of_the_board even with higher raw numbers
    unverified_top = db.session.get(AchievementUnlock, (5, "top_of_the_board"))
    assert unverified_top is None
    alice_top = db.session.get(AchievementUnlock, (1, "top_of_the_board"))
    assert alice_top is not None

    # Localhost dev origin allowlist covers ports 3000..3019 in both application and account_remote.
    origins = _allowed_origins(app)
    assert "http://localhost:3019" in origins
    assert "http://127.0.0.1:3006" in origins
    assert "http://localhost:3020" not in origins

    remote = RemoteAccounts("http://127.0.0.1:5100", "blackjack-game", "service-token-" * 4)
    probe = Flask(__name__)
    probe.config["CARDS_PUBLIC_URL"] = "http://localhost:3000"
    with probe.test_request_context(headers={"Origin": "http://localhost:3019"}):
        assert remote.valid_origin() is True
    with probe.test_request_context(headers={"Origin": "http://localhost:3020"}):
        assert remote.valid_origin() is False


def test_remote_accounts_accepts_secure_and_host_session_cookies(monkeypatch):
    from flask import Flask
    from blackjack_server.account_remote import RemoteAccounts

    calls: list[str] = []
    remote = RemoteAccounts("http://127.0.0.1:5100", "blackjack-game", "service-token-" * 4)

    def fake_call(path, data, browser=False):
        calls.append(path)
        return {
            "version": 1,
            "user": {
                "id": 7,
                "username": "Alice",
                "profile_icon": "crown",
                "email_verified": True,
                "blackjack_card_back": "midnight-espresso",
            },
            "session": {"csrf_token": "tok"},
            "valid_origin": True,
            "valid_csrf": True,
        }

    monkeypatch.setattr(remote, "_call", fake_call)

    probe = Flask(__name__)
    probe.config["CARDS_COOKIE_SECURE"] = True

    with probe.test_request_context(headers={"Cookie": "__Secure-cards_session=s1"}):
        assert remote.cookie_user().username == "Alice"
    with probe.test_request_context(headers={"Cookie": "__Host-cards_session=s2"}):
        assert remote.cookie_user().username == "Alice"
    with probe.test_request_context(headers={"Cookie": "cards_session=s3"}):
        assert remote.cookie_user() is None
    assert len(calls) == 2

    probe.config["CARDS_COOKIE_NAME"] = "cards_session_3000"
    with probe.test_request_context(headers={"Cookie": "__Secure-cards_session=s1"}):
        assert remote.cookie_user() is None
    with probe.test_request_context(headers={"Cookie": "cards_session_3000=s4"}):
        assert remote.cookie_user().username == "Alice"
    assert len(calls) == 3


def test_top_of_the_board_persists_after_overtake_and_daily_bonus_excluded_from_profit(app_ctx, accounts):
    from blackjack_server.models import Wallet

    app, _, _ = app_ctx
    now = utcnow()
    alice_client, alice_headers = make_client(app, user_id=1)
    bob_client, bob_headers = make_client(app, user_id=2)

    # Alice plays one winning hand (+$500 net profit, $5,500 bankroll) -> hits #1 on leaderboards
    db.session.merge(Wallet(actor_key="account:1", user_id=1, balance_cents=550000, updated_at=now))
    _seed_result(
        room_code="TOP001",
        round_number=1,
        shoe_id="top-shoe-1",
        user_id=1,
        mode="solo",
        completed_at=now,
        round_won=True,
        net_profit_cents=50000,
        bankroll_after_cents=550000,
    )
    db.session.commit()

    # Viewing leaderboard awards Alice top_of_the_board permanently
    lb_bankroll = alice_client.get("/api/blackjack/leaderboard?category=bankroll").get_json()
    assert lb_bankroll["all_time"][0]["username"] == "Alice"
    assert db.session.get(AchievementUnlock, (1, "top_of_the_board")) is not None

    # Alice claims Daily $1,000 -> bankroll becomes $6,500, but net profit stays +$500 (< $1,000 Bronze profit_milestone)
    daily_resp = alice_client.post(
        "/api/blackjack/wallet/daily",
        json={"utcOffsetMinutes": 0},
        headers=alice_headers,
    )
    assert daily_resp.status_code == 200
    assert daily_resp.get_json()["wallet"]["balance"] == 6500

    lb_bankroll_after = alice_client.get("/api/blackjack/leaderboard?category=bankroll").get_json()
    assert lb_bankroll_after["all_time"][0]["score_label"] == "$6,500"
    lb_profit = alice_client.get("/api/blackjack/leaderboard?category=net_profit").get_json()
    assert lb_profit["all_time"][0]["score_label"] == "+$500"
    alice_ach = {
        a["id"]: a
        for a in alice_client.get("/api/blackjack/stats", headers=alice_headers).get_json()["statistics"]["achievements"]
    }
    assert alice_ach["profit_milestone"]["unlocked"] is False

    # Bob overtakes Alice on both bankroll and net profit
    db.session.merge(Wallet(actor_key="account:2", user_id=2, balance_cents=1200000, updated_at=now))
    _seed_result(
        room_code="TOP002",
        round_number=1,
        shoe_id="top-shoe-2",
        user_id=2,
        mode="solo",
        completed_at=now,
        round_won=True,
        net_profit_cents=700000,
        bankroll_after_cents=1200000,
    )
    db.session.commit()

    lb_after = bob_client.get("/api/blackjack/leaderboard?category=bankroll").get_json()
    assert lb_after["all_time"][0]["username"] == "Bob"
    assert lb_after["all_time"][1]["username"] == "Alice"

    # Both Bob (new #1) and Alice (former #1) have top_of_the_board unlocked permanently
    bob_ach = {
        a["id"]: a
        for a in bob_client.get("/api/blackjack/stats", headers=bob_headers).get_json()["statistics"]["achievements"]
    }
    alice_ach_after = {
        a["id"]: a
        for a in alice_client.get("/api/blackjack/stats", headers=alice_headers).get_json()["statistics"]["achievements"]
    }
    assert bob_ach["top_of_the_board"]["unlocked"] is True
    assert alice_ach_after["top_of_the_board"]["unlocked"] is True
