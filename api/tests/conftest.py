"""Shared fixtures and fake Cards account provider for Blackjack API tests."""

from __future__ import annotations

from flask import request
import pytest

from blackjack_server.account_contracts import AccountIdentity, AccountsUnavailable
from blackjack_server.application import create_app


class FakeAccounts:
    """In-memory Cards Private v1 account double controlled by `X-Test-User` header."""

    def __init__(self):
        self.users: dict[int, AccountIdentity] = {
            1: AccountIdentity(1, "Alice", "crown", True, "midnight-espresso"),
            2: AccountIdentity(2, "Bob", "cat", True, "velvet-martini"),
            3: AccountIdentity(3, "Charlie", "owl", True, "crown-crest"),
            4: AccountIdentity(4, "Dana", "gem", True, "house-chip"),
        }
        self.unavailable = False

    def add_user(
        self,
        user_id: int,
        username: str,
        icon: str = "user",
        *,
        email_verified: bool = True,
    ) -> AccountIdentity:
        ident = AccountIdentity(
            user_id, username, icon, email_verified, "midnight-espresso"
        )
        self.users[user_id] = ident
        return ident

    def cookie_user(self):
        raw = request.headers.get("X-Test-User")
        if not raw:
            return None
        if self.unavailable:
            raise AccountsUnavailable("Simulated Cards outage")
        uid = int(raw)
        return self.users.get(uid)

    def session(self):
        return None

    def legacy_user(self, token: str):
        return None

    def public_profiles(self, user_ids):
        if self.unavailable:
            raise AccountsUnavailable("Simulated Cards outage")
        return {uid: self.users[uid] for uid in user_ids if uid in self.users}

    def valid_origin(self) -> bool:
        return True

    def valid_csrf(self) -> bool:
        return True

    def refresh(self) -> None:
        pass


DELETE_TOKEN = "a" * 40


@pytest.fixture()
def accounts():
    return FakeAccounts()


@pytest.fixture()
def app_ctx(tmp_path, accounts):
    db_file = tmp_path / "test_blackjack.sqlite"
    app, socketio = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_file.as_posix()}",
            "SECRET_KEY": "s" * 40,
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
        },
        accounts_provider=accounts,
    )
    runtime = app.extensions["blackjack_runtime"]
    with app.app_context():
        yield app, socketio, runtime


def make_client(app, user_id: int | None = None):
    client = app.test_client()
    headers = {"Origin": "http://localhost:3005"}
    if user_id is not None:
        headers["X-Test-User"] = str(user_id)
    resp = client.get("/api/blackjack/session", headers=headers)
    assert resp.status_code == 200
    csrf = resp.get_json()["csrf_token"]
    headers["X-Blackjack-CSRF"] = csrf
    return client, headers
