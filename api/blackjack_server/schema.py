"""Explicit schema management for the independent Blackjack service.

Matches Golf & Hand & Foot:
- Dedicated `blackjack_schema_version` table tracking revision (`blackjack_002`).
- Runtime containers set `BLACKJACK_AUTO_CREATE_SCHEMA=0` and never run DDL.
- CLI: `python -m blackjack_server.schema upgrade` and `python -m blackjack_server.schema check`.
"""

import argparse
import sys

from sqlalchemy import Column, MetaData, String, Table, inspect, select, text

from .models import db

SCHEMA_VERSION_TABLE = "blackjack_schema_version"
REVISION = "blackjack_002"
SUPPORTED_REVISIONS = {None, "blackjack_001", REVISION}

_schema_metadata = MetaData()
_version_table = Table(
    SCHEMA_VERSION_TABLE,
    _schema_metadata,
    Column("version_num", String(32), primary_key=True),
)


def current_revision(engine=None) -> str | None:
    bind = engine or db.engine
    inspector = inspect(bind)
    if not inspector.has_table(SCHEMA_VERSION_TABLE):
        return None
    with bind.connect() as conn:
        rows = conn.execute(select(_version_table.c.version_num)).scalars().all()
    if len(rows) > 1:
        raise RuntimeError(f"Multiple rows in {SCHEMA_VERSION_TABLE}: {rows!r}")
    return rows[0] if rows else None


def upgrade_schema(engine=None) -> str:
    bind = engine or db.engine
    rev = current_revision(bind)
    if rev not in SUPPORTED_REVISIONS:
        raise RuntimeError(f"Unsupported Blackjack schema revision: {rev!r}")

    db.metadata.create_all(bind=bind)
    _schema_metadata.create_all(bind=bind)

    inspector = inspect(bind)
    if inspector.has_table("blackjack_wallets"):
        wallet_cols = {col["name"] for col in inspector.get_columns("blackjack_wallets")}
        if "last_daily_claim_offset" not in wallet_cols:
            with bind.begin() as conn:
                conn.execute(
                    text("ALTER TABLE blackjack_wallets ADD COLUMN last_daily_claim_offset INTEGER")
                )

    with bind.begin() as conn:
        existing = conn.execute(select(_version_table.c.version_num)).scalars().all()
        if not existing:
            conn.execute(_version_table.insert().values(version_num=REVISION))
        elif existing[0] != REVISION:
            conn.execute(
                _version_table.update()
                .where(_version_table.c.version_num == existing[0])
                .values(version_num=REVISION)
            )
    return REVISION


def schema_ready(engine=None) -> bool:
    bind = engine or db.engine
    try:
        inspector = inspect(bind)
        if not inspector.has_table(SCHEMA_VERSION_TABLE):
            return False
        if current_revision(bind) != REVISION:
            return False
        for table_name, table in db.metadata.tables.items():
            if not inspector.has_table(table_name):
                return False
            actual_cols = {col["name"] for col in inspector.get_columns(table_name)}
            expected_cols = {col.name for col in table.columns}
            if not expected_cols.issubset(actual_cols):
                return False
        return True
    except Exception:
        return False


def main(argv=None):
    parser = argparse.ArgumentParser(description="Manage the Blackjack database schema.")
    parser.add_argument("action", choices=("upgrade", "check"))
    args = parser.parse_args(argv)

    from .application import create_app

    app, _ = create_app(
        {
            "BLACKJACK_AUTO_CREATE_SCHEMA": False,
            "BLACKJACK_START_WORKER": False,
            "BLACKJACK_RECOVER_ON_STARTUP": False,
            "BLACKJACK_REQUIRE_ACCOUNTS": False,
        }
    )
    with app.app_context():
        if args.action == "upgrade":
            rev = upgrade_schema()
            print(f"Blackjack schema upgraded to {rev}")
            return
        if schema_ready():
            print(f"Blackjack schema ready ({REVISION})")
            return
        print(
            f"Blackjack schema is not ready (current={current_revision()!r}, expected={REVISION!r})",
            file=sys.stderr,
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
