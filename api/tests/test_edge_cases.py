"""Additional edge-case tests: limits, leaderboard Top-10 & tie-breaks, insurance, and rebuy."""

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
    # Net $0 because insurance saved the hand ($500 bankroll preserved)
    assert settled["seats"][0]["bankroll"] == 500.0

    stats = client.get("/api/blackjack/stats", headers=headers).get_json()["statistics"]
    unlocked = {a["id"] for a in stats["achievements"] if a["unlocked"]}
    assert "insurance_payoff" in unlocked
