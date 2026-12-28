"""Tests for explicit Blackjack schema versioning, readiness checks, and SQL grants."""

from pathlib import Path

import pytest
from sqlalchemy import inspect, text

from blackjack_server.application import create_app
from blackjack_server.models import (
    AchievementUnlock,
    DeletedAccount,
    HandResult,
    PracticeStats,
    Receipt,
    Room,
    Wallet,
    db,
)
from blackjack_server.schema import (
    REVISION,
    SCHEMA_VERSION_TABLE,
    _schema_metadata,
    current_revision,
    schema_ready,
    upgrade_schema,
)
from blackjack_server.time_utils import utcnow


def test_schema_upgrade_and_readiness(tmp_path):
    db_file = tmp_path / "schema_test.sqlite"
    app, _ = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_file.as_posix()}",
            "SECRET_KEY": "k" * 40,
            "BLACKJACK_AUTO_CREATE_SCHEMA": False,
            "BLACKJACK_START_WORKER": False,
            "BLACKJACK_REQUIRE_ACCOUNTS": False,
        }
    )
    client = app.test_client()

    # Before upgrade, /ready returns 503 while /health returns 200
    assert client.get("/health").status_code == 200
    assert client.get("/api/blackjack/health").get_json()["component"] == "blackjack-game"
    assert client.get("/ready").status_code == 503

    with app.app_context():
        assert current_revision() is None
        assert not schema_ready()
        assert upgrade_schema() == REVISION
        # Idempotent second upgrade
        assert upgrade_schema() == REVISION
        assert current_revision() == REVISION
        assert schema_ready()

    ready_resp = client.get("/ready")
    assert ready_resp.status_code == 200
    assert ready_resp.get_json() == {"status": "ready", "component": "blackjack-game"}


def test_schema_upgrade_from_blackjack_001_preserves_rows_and_rejects_unknown_revision(tmp_path):
    db_file = tmp_path / "upgrade_001_to_002.sqlite"
    app, _ = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_file.as_posix()}",
            "SECRET_KEY": "k" * 40,
            "BLACKJACK_AUTO_CREATE_SCHEMA": False,
            "BLACKJACK_START_WORKER": False,
            "BLACKJACK_REQUIRE_ACCOUNTS": False,
        }
    )
    client = app.test_client()

    with app.app_context():
        # Create only the blackjack_001 tables (omit blackjack_wallets)
        v1_tables = [
            table
            for name, table in db.metadata.tables.items()
            if name != "blackjack_wallets"
        ]
        db.metadata.create_all(bind=db.engine, tables=v1_tables)
        _schema_metadata.create_all(bind=db.engine)
        with db.engine.begin() as conn:
            conn.execute(
                text(f"INSERT INTO {SCHEMA_VERSION_TABLE} (version_num) VALUES ('blackjack_001')")
            )

        now = utcnow()
        db.session.add(
            Room(
                code="V1ROOM",
                mode="solo",
                status="closed",
                payload={"code": "V1ROOM", "closed": True, "seats": []},
                updated_at=now,
            )
        )
        db.session.add(
            Receipt(
                code="V1ROOM",
                action_id="v1-act",
                principal="account:1",
                fingerprint="a" * 64,
                revision=1,
            )
        )
        db.session.add(
            HandResult(
                room_code="V1ROOM",
                round_number=1,
                shoe_id="shoe-v1",
                user_id=1,
                mode="solo",
                completed_at=now,
                total_wagered_cents=5000,
                net_profit_cents=5000,
                bankroll_after_cents=105000,
                detail={},
            )
        )
        db.session.add(
            PracticeStats(
                user_id=1,
                total_answered=5,
                total_correct=4,
                current_streak=2,
                best_streak=3,
                updated_at=now,
            )
        )
        db.session.add(
            AchievementUnlock(user_id=1, achievement_id="geezer", earned_at=now)
        )
        db.session.add(
            DeletedAccount(user_id=99, request_id="r" * 32, deleted_at=now)
        )
        db.session.commit()

        assert current_revision() == "blackjack_001"
        assert not schema_ready()
        assert client.get("/ready").status_code == 503

        # Upgrade blackjack_001 -> blackjack_002
        assert upgrade_schema() == REVISION
        assert current_revision() == REVISION
        assert schema_ready()
        assert client.get("/ready").status_code == 200

        inspector = inspect(db.engine)
        assert inspector.has_table("blackjack_wallets")
        wallet_cols = {col["name"] for col in inspector.get_columns("blackjack_wallets")}
        assert {
            "actor_key",
            "user_id",
            "balance_cents",
            "last_daily_claim_date",
            "last_daily_claim_at",
            "last_daily_claim_offset",
            "rebought_from_broke",
            "updated_at",
        }.issubset(wallet_cols)
        wallet_indexes = {idx["name"] for idx in inspector.get_indexes("blackjack_wallets")}
        assert "ix_blackjack_wallets_user_id" in wallet_indexes
        assert "ix_blackjack_wallets_updated_at" in wallet_indexes

        # Pre-existing rows remain intact
        assert db.session.get(Room, "V1ROOM") is not None
        assert db.session.get(Receipt, ("V1ROOM", "v1-act")) is not None
        assert HandResult.query.filter_by(room_code="V1ROOM", user_id=1).count() == 1
        assert db.session.get(PracticeStats, 1).total_answered == 5
        assert db.session.get(AchievementUnlock, (1, "geezer")) is not None
        assert db.session.get(DeletedAccount, 99) is not None
        assert Wallet.query.count() == 0

        # Unknown revision must fail closed and reject upgrade
        with db.engine.begin() as conn:
            conn.execute(
                text(f"UPDATE {SCHEMA_VERSION_TABLE} SET version_num = 'blackjack_999'")
            )
        assert not schema_ready()
        with pytest.raises(RuntimeError, match="Unsupported Blackjack schema revision"):
            upgrade_schema()


def test_grants_sql_covers_all_model_tables():
    grants_path = Path(__file__).resolve().parents[2] / "deploy" / "grants.sql"
    sql = grants_path.read_text(encoding="utf-8")
    for table_name in db.metadata.tables:
        assert table_name in sql, f"{table_name} missing from deploy/grants.sql"
    assert "to_regclass('blackjack_wallets')" in sql
    assert "blackjack_schema_version" in sql
    assert "blackjack_runtime" in sql
