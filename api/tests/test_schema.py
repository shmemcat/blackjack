"""Tests for explicit Blackjack schema versioning, readiness checks, and SQL grants."""

from pathlib import Path

from blackjack_server.application import create_app
from blackjack_server.models import db
from blackjack_server.schema import REVISION, current_revision, schema_ready, upgrade_schema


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


def test_grants_sql_covers_all_model_tables():
    grants_path = Path(__file__).resolve().parents[2] / "deploy" / "grants.sql"
    sql = grants_path.read_text(encoding="utf-8")
    for table_name in db.metadata.tables:
        assert table_name in sql, f"{table_name} missing from deploy/grants.sql"
    assert "blackjack_schema_version" in sql
    assert "blackjack_runtime" in sql
