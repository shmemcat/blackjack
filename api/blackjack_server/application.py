"""Flask + Socket.IO application factory for the independent Blackjack game service."""

from __future__ import annotations

import json
import os
import re
import secrets
import threading
import time
from collections import deque
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from flask import Flask, current_app, jsonify, request, session
from flask_socketio import ConnectionRefusedError as SocketConnectionRefusedError, SocketIO, disconnect
from sqlalchemy.engine import make_url
from werkzeug.middleware.proxy_fix import ProxyFix
from wsproto.utilities import ProtocolError as WebSocketProtocolError

from .account_cleanup import delete_user_data
from .account_contracts import AccountsUnavailable
from .account_remote import RemoteAccounts
from .game_limits import LimitExceeded
from .models import DeletedAccount, db
from .runtime import BlackjackRuntime, NAMESPACE, Rejected, SOCKET_PATH
from .schema import schema_ready, upgrade_schema
from .statistics import (
    AccountDeletedError,
    LEADERBOARD_CATEGORIES,
    leaderboard_data,
    recent_results,
    record_practice_answer,
    unlock_client_achievement,
    user_profile_stats,
)

COMPONENT = "blackjack-game"
DEFAULT_DB_PATH = Path(__file__).resolve().parents[1] / ".local" / "blackjack.sqlite"
DEFAULT_SECRET_PATH = Path(__file__).resolve().parents[1] / ".local" / "session-secret"

HTTP_RATE_LIMIT = 240
HTTP_RATE_WINDOW = 60.0
HTTP_RATE_MAX_IPS = 2048
SOCKET_RATE_LIMIT = 100
SOCKET_RATE_WINDOW = 10.0
MAX_SOCKET_CONNECTIONS = int(os.environ.get("BLACKJACK_MAX_SOCKET_CONNECTIONS", "96"))
MAX_REQUEST_BYTES = 32768


def _normalize_db_url(raw: str) -> str:
    url = make_url(raw)
    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg2")
    return url.render_as_string(hide_password=False)


def _load_or_create_dev_secret() -> str:
    DEFAULT_SECRET_PATH.parent.mkdir(parents=True, exist_ok=True)
    if DEFAULT_SECRET_PATH.exists():
        stored = DEFAULT_SECRET_PATH.read_text(encoding="utf-8").strip()
        if len(stored) >= 32:
            return stored
    generated = secrets.token_hex(32)
    DEFAULT_SECRET_PATH.write_text(generated, encoding="utf-8")
    return generated


def _parse_game_tokens(raw: str | None) -> dict[str, str]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except ValueError as err:
        raise ValueError("CARDS_GAME_ACCOUNT_TOKENS must be valid JSON") from err
    if not isinstance(parsed, dict):
        raise ValueError("CARDS_GAME_ACCOUNT_TOKENS must be a JSON object")
    return {str(k): str(v) for k, v in parsed.items() if isinstance(v, str)}


def _allowed_origins(app: Flask) -> set[str]:
    origins: set[str] = set()
    public_url = app.config.get("CARDS_PUBLIC_URL", "http://localhost:3000")
    parsed = urlsplit(public_url)
    if parsed.scheme and parsed.netloc:
        origins.add(f"{parsed.scheme}://{parsed.netloc}")
    if parsed.hostname in {"localhost", "127.0.0.1"}:
        for host in ("localhost", "127.0.0.1"):
            for port in range(3000, 3020):
                origins.add(f"http://{host}:{port}")
    extra = os.environ.get("CORS_ORIGINS", "")
    for item in extra.split(","):
        cleaned = item.strip().rstrip("/")
        if cleaned:
            origins.add(cleaned)
    return origins


def _check_origin(app: Flask, *, allow_missing: bool = False) -> bool:
    origin = request.headers.get("Origin")
    if origin is None:
        return allow_missing
    return origin.rstrip("/") in _allowed_origins(app)


def _tokens_match(expected: str | None, supplied: str | None) -> bool:
    if (
        not isinstance(expected, str)
        or not expected
        or not isinstance(supplied, str)
        or not supplied
        or len(supplied) > 1024
    ):
        return False
    try:
        return secrets.compare_digest(
            expected.encode("utf-8"), supplied.encode("utf-8")
        )
    except UnicodeEncodeError:
        return False


def _validate_trusted_proxy_hops(raw) -> int:
    if type(raw) is bool:
        raise ValueError("TRUSTED_PROXY_HOPS must be an integer between 0 and 3.")
    if type(raw) is int:
        hops = raw
    elif isinstance(raw, str):
        stripped = raw.strip()
        if not re.fullmatch(r"-?[0-9]+", stripped):
            raise ValueError("TRUSTED_PROXY_HOPS must be an integer between 0 and 3.")
        hops = int(stripped)
    else:
        raise ValueError("TRUSTED_PROXY_HOPS must be an integer between 0 and 3.")
    if not 0 <= hops <= 3:
        raise ValueError("TRUSTED_PROXY_HOPS must be an integer between 0 and 3.")
    return hops


def _validate_max_socket_connections(raw) -> int:
    if type(raw) is bool:
        raise ValueError("BLACKJACK_MAX_SOCKET_CONNECTIONS must be a positive integer.")
    if type(raw) is int:
        value = raw
    elif isinstance(raw, str):
        stripped = raw.strip()
        if not re.fullmatch(r"[0-9]+", stripped):
            raise ValueError("BLACKJACK_MAX_SOCKET_CONNECTIONS must be a positive integer.")
        value = int(stripped)
    else:
        raise ValueError("BLACKJACK_MAX_SOCKET_CONNECTIONS must be a positive integer.")
    if value < 1:
        raise ValueError("BLACKJACK_MAX_SOCKET_CONNECTIONS must be a positive integer.")
    return value


def _json_object(*, allow_empty: bool = True) -> dict:
    raw = request.get_data(as_text=True)
    if not raw or not raw.strip():
        if allow_empty:
            return {}
        raise Rejected("Request body must be a JSON object.", code="INVALID_PAYLOAD", status=400)
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise Rejected("Request body must be a JSON object.", code="INVALID_PAYLOAD", status=400)
    return body


def _ensure_game_session() -> tuple[str, str]:
    guest_key = session.get("guest")
    if not isinstance(guest_key, str) or not guest_key.startswith("guest:"):
        guest_key = f"guest:{secrets.token_hex(16)}"
        session["guest"] = guest_key
        session.permanent = True
    csrf = session.get("csrf")
    if not isinstance(csrf, str) or len(csrf) < 16:
        csrf = secrets.token_hex(24)
        session["csrf"] = csrf
        session.permanent = True
    return guest_key, csrf


def _parse_utc_offset() -> int:
    raw = request.headers.get("X-Blackjack-UTC-Offset", "0")
    try:
        val = int(raw)
    except (TypeError, ValueError):
        raise Rejected("Use a valid local time offset.", code="INVALID_OFFSET", status=400)
    if not -840 <= val <= 720:
        raise Rejected("Use a valid local time offset.", code="INVALID_OFFSET", status=400)
    return val


def _parse_time_zone(body: dict | None = None) -> str | None:
    raw = request.headers.get("X-Blackjack-Timezone")
    if not raw and isinstance(body, dict) and isinstance(body.get("timeZone"), str):
        raw = body.get("timeZone")
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    if len(cleaned) > 64:
        raise Rejected("Use a valid timezone identifier.", code="INVALID_TIMEZONE", status=400)
    return cleaned


def create_app(config_override: dict | None = None, accounts_provider=None):
    app = Flask(__name__)
    override = dict(config_override or {})

    public_url = override.pop(
        "CARDS_PUBLIC_URL", os.environ.get("CARDS_PUBLIC_URL", "http://localhost:3000")
    )
    secure_cookie_env = os.environ.get("BLACKJACK_SECURE_COOKIE")
    if "BLACKJACK_SECURE_COOKIE" in override:
        secure_cookie = bool(override.pop("BLACKJACK_SECURE_COOKIE"))
    elif secure_cookie_env is not None:
        secure_cookie = secure_cookie_env == "1"
    else:
        secure_cookie = urlsplit(public_url).scheme == "https"

    db_url = override.pop("SQLALCHEMY_DATABASE_URI", None) or override.pop(
        "BLACKJACK_DATABASE_URL", None
    ) or os.environ.get("BLACKJACK_DATABASE_URL")
    if not db_url:
        DEFAULT_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        db_url = f"sqlite:///{DEFAULT_DB_PATH.as_posix()}"
    else:
        db_url = _normalize_db_url(db_url)

    secret_key = (
        override.pop("SECRET_KEY", None)
        or override.pop("BLACKJACK_SECRET_KEY", None)
        or os.environ.get("BLACKJACK_SECRET_KEY")
        or _load_or_create_dev_secret()
    )

    auto_create = override.pop(
        "BLACKJACK_AUTO_CREATE_SCHEMA",
        os.environ.get("BLACKJACK_AUTO_CREATE_SCHEMA", "1") == "1",
    )
    require_accounts = override.pop(
        "BLACKJACK_REQUIRE_ACCOUNTS",
        os.environ.get("BLACKJACK_REQUIRE_ACCOUNTS", "0") == "1",
    )
    start_worker = bool(
        override.pop(
            "BLACKJACK_START_WORKER",
            os.environ.get("BLACKJACK_START_WORKER", "1") == "1",
        )
    )
    if "BLACKJACK_RECOVER_ON_STARTUP" in override:
        recover_on_startup = bool(override.pop("BLACKJACK_RECOVER_ON_STARTUP"))
    elif "RECOVER_ON_STARTUP" in override:
        recover_on_startup = bool(override.pop("RECOVER_ON_STARTUP"))
    elif os.environ.get("BLACKJACK_RECOVER_ON_STARTUP") is not None:
        recover_on_startup = os.environ.get("BLACKJACK_RECOVER_ON_STARTUP") == "1"
    else:
        recover_on_startup = start_worker

    game_tokens = override.pop("CARDS_GAME_ACCOUNT_TOKENS", None)
    if game_tokens is None:
        game_tokens = _parse_game_tokens(os.environ.get("CARDS_GAME_ACCOUNT_TOKENS"))

    raw_proxy_hops = (
        override.pop("TRUSTED_PROXY_HOPS")
        if "TRUSTED_PROXY_HOPS" in override
        else os.environ.get("TRUSTED_PROXY_HOPS", "0")
    )
    proxy_hops = _validate_trusted_proxy_hops(raw_proxy_hops)

    raw_max_sockets = (
        override.pop("BLACKJACK_MAX_SOCKET_CONNECTIONS")
        if "BLACKJACK_MAX_SOCKET_CONNECTIONS" in override
        else os.environ.get("BLACKJACK_MAX_SOCKET_CONNECTIONS", str(MAX_SOCKET_CONNECTIONS))
    )
    max_socket_connections = _validate_max_socket_connections(raw_max_sockets)

    app.config.update(
        SECRET_KEY=secret_key,
        SQLALCHEMY_DATABASE_URI=db_url,
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        SESSION_COOKIE_NAME="blackjack_session",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=secure_cookie,
        MAX_CONTENT_LENGTH=MAX_REQUEST_BYTES,
        TRUSTED_PROXY_HOPS=proxy_hops,
        BLACKJACK_MAX_SOCKET_CONNECTIONS=max_socket_connections,
        CARDS_PUBLIC_URL=public_url,
        CARDS_COOKIE_SECURE=urlsplit(public_url).scheme == "https",
        CARDS_COOKIE_NAME=os.environ.get("CARDS_COOKIE_NAME"),
        BLACKJACK_REQUIRE_ACCOUNTS=bool(require_accounts),
        BLACKJACK_RECOVER_ON_STARTUP=recover_on_startup,
        BLACKJACK_GAME_ACCOUNT_TOKENS=game_tokens,
        BLACKJACK_VERSION=os.environ.get("BLACKJACK_SERVER_VERSION", "development"),
        BLACKJACK_REVISION=os.environ.get("BLACKJACK_SOURCE_REVISION", "unknown"),
        BLACKJACK_TIMINGS=override.pop("BLACKJACK_TIMINGS", None) or {},
    )
    app.config.update(override)

    if proxy_hops > 0:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=proxy_hops, x_proto=proxy_hops, x_host=proxy_hops)

    db.init_app(app)

    # Configure shared Cards accounts provider (optional in standalone local dev)
    accounts = accounts_provider
    if accounts is None:
        accounts_url = os.environ.get("CARDS_ACCOUNTS_URL")
        service_id = os.environ.get("CARDS_SERVICE_ID", "blackjack-game")
        service_token = os.environ.get("CARDS_SERVICE_TOKEN", "")
        if accounts_url:
            accounts = RemoteAccounts(accounts_url, service_id, service_token)
    app.extensions["accounts"] = accounts

    socketio = SocketIO(
        app,
        path=SOCKET_PATH,
        async_mode="threading",
        cors_allowed_origins=list(_allowed_origins(app)),
        manage_session=False,
        max_http_buffer_size=MAX_REQUEST_BYTES,
    )
    runtime = BlackjackRuntime(app, socketio)
    app.extensions["blackjack_runtime"] = runtime
    app.extensions["blackjack_socketio"] = socketio

    # Per-IP HTTP mutation rate limiter, per-SID socket rate limiter, active cap & socket actor map
    rate_lock = threading.Lock()
    http_hits: dict[str, deque[float]] = {}
    socket_hits: dict[str, deque[float]] = {}
    socket_actors: dict[str, str] = {}
    active_sockets: set[str] = set()
    pending_eio_connects = 0
    pending_eio_env_key = "_blackjack_pending_eio_slot"
    pending_connect_local = threading.local()
    app.extensions["blackjack_http_hits"] = http_hits
    app.extensions["blackjack_active_sockets"] = active_sockets

    def _eio_has_connected_namespace(eio_sid: str) -> bool:
        manager = socketio.server.manager
        for ns in list(manager.get_namespaces()):
            ns_sid = manager.sid_from_eio_sid(eio_sid, ns)
            if ns_sid is not None and manager.is_connected(ns_sid, ns):
                return True
        return False

    def _close_eio_session(eio_sid: str) -> None:
        eio = socketio.server.eio
        sock = eio.sockets.get(eio_sid)
        if sock is not None:
            try:
                sock.close(wait=False, reason=eio.reason.SERVER_DISCONNECT)
            except Exception:
                pass
        eio.sockets.pop(eio_sid, None)
        socketio.server.environ.pop(eio_sid, None)

    eio_server = socketio.server.eio
    orig_eio_handle_request = eio_server.handle_request
    orig_eio_handle_connect = eio_server._handle_connect
    orig_sio_handle_eio_connect = socketio.server._handle_eio_connect
    orig_sio_handle_connect = socketio.server._handle_connect

    def _bad_websocket_request(message: str = "Invalid websocket upgrade"):
        bad = eio_server._bad_request(message)
        bad["headers"] = [
            *bad["headers"],
            ("Cache-Control", "no-store"),
            ("X-Content-Type-Options", "nosniff"),
        ]
        return bad

    def _send_bad_websocket_request(
        environ: dict, start_response, message: str = "Invalid websocket upgrade"
    ):
        bad = _bad_websocket_request(message)
        cors_headers = []
        if eio_server.cors_allowed_origins != []:
            origin = environ.get("HTTP_ORIGIN")
            allowed_origins = (
                eio_server._cors_allowed_origins(environ) if origin else None
            )
            if not origin or allowed_origins is None or origin in allowed_origins:
                cors_headers = eio_server._cors_headers(environ)
        start_response(bad["status"], bad["headers"] + cors_headers)
        return [bad["response"]]

    def _has_websocket_upgrade_headers(environ: dict) -> bool:
        upgrade = (environ.get("HTTP_UPGRADE") or "").strip().lower()
        connections = [
            part.strip().lower()
            for part in (environ.get("HTTP_CONNECTION") or "").split(",")
        ]
        return upgrade == "websocket" and "upgrade" in connections

    def _has_valid_websocket_upgrade_headers(environ: dict) -> bool:
        if not _has_websocket_upgrade_headers(environ):
            return False
        version = (environ.get("HTTP_SEC_WEBSOCKET_VERSION") or "").strip()
        key = (environ.get("HTTP_SEC_WEBSOCKET_KEY") or "").strip()
        return version == "13" and bool(key)

    def _guarded_eio_handle_request(environ, start_response):
        sid = None
        if environ.get("REQUEST_METHOD") == "GET":
            query = parse_qs(environ.get("QUERY_STRING", ""))
            sid = query["sid"][0] if "sid" in query else None
            transport = query.get("transport", ["polling"])[0]
            if sid is not None:
                upgrade_header = (environ.get("HTTP_UPGRADE") or "").strip().lower()
                has_upgrade = _has_websocket_upgrade_headers(environ)
                if transport == "websocket" and not _has_valid_websocket_upgrade_headers(
                    environ
                ):
                    return _send_bad_websocket_request(environ, start_response)
                if has_upgrade and not _has_valid_websocket_upgrade_headers(environ):
                    return _send_bad_websocket_request(environ, start_response)
                if has_upgrade or upgrade_header == "websocket":
                    with rate_lock:
                        sock = eio_server.sockets.get(sid)
                    if sock is not None and (
                        getattr(sock, "upgraded", False)
                        or getattr(sock, "upgrading", False)
                    ):
                        return _send_bad_websocket_request(environ, start_response)

        response_started = False

        def tracking_start_response(*args, **kwargs):
            nonlocal response_started
            response_started = True
            return start_response(*args, **kwargs)

        try:
            return orig_eio_handle_request(environ, tracking_start_response)
        except WebSocketProtocolError:
            if sid is not None:
                sock = eio_server.sockets.get(sid)
                if (
                    sock is not None
                    and getattr(sock, "upgrading", False)
                    and not getattr(sock, "upgraded", False)
                ):
                    sock.upgrading = False
            if response_started:
                raise
            return _send_bad_websocket_request(environ, start_response)

    def _release_pending_eio_slot(environ: dict) -> None:
        nonlocal pending_eio_connects
        token = environ.pop(pending_eio_env_key, None)
        if token is not None:
            with rate_lock:
                if token[0]:
                    token[0] = False
                    pending_eio_connects = max(0, pending_eio_connects - 1)

    def _capped_eio_handle_connect(environ, start_response, transport, jsonp_index=None):
        nonlocal pending_eio_connects
        if transport == "websocket" and not _has_websocket_upgrade_headers(environ):
            return _bad_websocket_request()
        max_conns = app.config["BLACKJACK_MAX_SOCKET_CONNECTIONS"]
        with rate_lock:
            open_eio = sum(
                1
                for sock in list(eio_server.sockets.values())
                if not getattr(sock, "closed", False)
            )
            if open_eio + pending_eio_connects >= max_conns:
                return {
                    "status": "503 SERVICE UNAVAILABLE",
                    "headers": [("Content-Type", "application/json")],
                    "response": json.dumps(
                        {
                            "code": "SOCKET_LIMIT_REACHED",
                            "message": "The table server is busy. Please try again.",
                        }
                    ).encode("utf-8"),
                }
            pending_eio_connects += 1
        token = [True]
        environ[pending_eio_env_key] = token
        pending_connect_local.eio_sid = None
        failed = False
        try:
            if transport == "websocket" and not _has_valid_websocket_upgrade_headers(
                environ
            ):
                failed = True
                return _bad_websocket_request()
            return orig_eio_handle_connect(
                environ, start_response, transport, jsonp_index=jsonp_index
            )
        except WebSocketProtocolError:
            failed = True
            if transport == "websocket":
                return _bad_websocket_request()
            raise
        except BaseException:
            failed = True
            raise
        finally:
            eio_sid = getattr(pending_connect_local, "eio_sid", None)
            pending_connect_local.eio_sid = None
            _release_pending_eio_slot(environ)
            if eio_sid is not None and (transport == "websocket" or failed):
                if eio_sid in eio_server.sockets or eio_sid in socketio.server.environ:
                    _close_eio_session(eio_sid)

    def _wrapped_sio_handle_eio_connect(eio_sid, environ):
        pending_connect_local.eio_sid = eio_sid
        _release_pending_eio_slot(environ)
        return orig_sio_handle_eio_connect(eio_sid, environ)

    def _wrapped_sio_handle_connect(eio_sid, namespace, data):
        if eio_sid not in socketio.server.environ:
            return None
        result = orig_sio_handle_connect(eio_sid, namespace, data)
        if not _eio_has_connected_namespace(eio_sid):
            _close_eio_session(eio_sid)
        return result

    eio_server.handle_request = _guarded_eio_handle_request
    eio_server._handle_connect = _capped_eio_handle_connect
    eio_server.on("connect", _wrapped_sio_handle_eio_connect)
    socketio.server._handle_eio_connect = _wrapped_sio_handle_eio_connect
    socketio.server._handle_connect = _wrapped_sio_handle_connect

    def _check_http_rate() -> None:
        if not app.config.get("RATE_LIMIT_ENABLED", not app.config.get("TESTING")):
            return
        ip = request.remote_addr or "local"
        now = time.monotonic()
        cutoff = now - HTTP_RATE_WINDOW
        limit = int(app.config.get("HTTP_RATE_LIMIT", HTTP_RATE_LIMIT))
        with rate_lock:
            if len(http_hits) > HTTP_RATE_MAX_IPS:
                for addr in list(http_hits):
                    q = http_hits[addr]
                    while q and q[0] < cutoff:
                        q.popleft()
                    if not q:
                        del http_hits[addr]
                max_before_insert = (
                    HTTP_RATE_MAX_IPS if ip in http_hits else HTTP_RATE_MAX_IPS - 1
                )
                for addr in list(http_hits):
                    if len(http_hits) <= max_before_insert:
                        break
                    if addr != ip:
                        http_hits.pop(addr, None)
            bucket = http_hits.setdefault(ip, deque())
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= limit:
                raise LimitExceeded("Too many requests. Please slow down.", status=429)
            bucket.append(now)

    def _check_socket_rate(sid: str) -> bool:
        if app.config.get("TESTING"):
            return True
        now = time.monotonic()
        cutoff = now - SOCKET_RATE_WINDOW
        with rate_lock:
            bucket = socket_hits.setdefault(sid, deque())
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= SOCKET_RATE_LIMIT:
                return False
            bucket.append(now)
            return True

    def resolve_actor() -> dict:
        guest_key, _ = _ensure_game_session()
        provider = current_app.extensions.get("accounts")
        user = provider.cookie_user() if provider is not None else None
        if user is not None and db.session.get(DeletedAccount, user.id) is not None:
            raise Rejected(
                "This account is no longer available.",
                code="ACCOUNT_DELETED",
                status=401,
            )
        return {
            "key": f"account:{user.id}" if user is not None else guest_key,
            "guest_key": guest_key,
            "user": user,
        }

    def require_csrf_and_origin() -> None:
        _check_http_rate()
        if not _check_origin(app, allow_missing=bool(app.config.get("TESTING"))):
            raise Rejected("Invalid request origin.", code="INVALID_ORIGIN", status=403)
        _, expected_csrf = _ensure_game_session()
        provided = request.headers.get("X-Blackjack-CSRF", "")
        if not _tokens_match(expected_csrf, provided):
            raise Rejected("Session token expired. Please retry.", code="CSRF_INVALID", status=403)

    def require_signed_in() -> dict:
        actor = resolve_actor()
        if actor["user"] is None:
            raise Rejected("Sign in to access your account statistics.", code="SIGNED_OUT", status=401)
        return actor

    # --- Security headers & error handlers ---

    @app.after_request
    def _security_headers(response):
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        origin = request.headers.get("Origin")
        if origin and origin.rstrip("/") in _allowed_origins(app):
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
            response.headers["Access-Control-Allow-Headers"] = (
                "Content-Type, X-Blackjack-CSRF, X-Blackjack-UTC-Offset, X-Blackjack-Timezone"
            )
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            response.headers["Vary"] = "Origin"
        return response

    @app.errorhandler(AccountsUnavailable)
    def _handle_accounts_unavailable(_err):
        return (
            jsonify(
                {
                    "code": "ACCOUNTS_UNAVAILABLE",
                    "error": "Shared account service is temporarily unavailable. Please try again.",
                }
            ),
            503,
        )

    @app.errorhandler(Rejected)
    def _handle_rejected(err: Rejected):
        body = {"code": err.code, "error": str(err)}
        if err.reason:
            body["reason"] = err.reason
        if err.state is not None:
            body["state"] = err.state
        return jsonify(body), err.status

    @app.errorhandler(AccountDeletedError)
    def _handle_account_deleted(_err: AccountDeletedError):
        return (
            jsonify(
                {
                    "code": "ACCOUNT_DELETED",
                    "error": "This account is no longer available.",
                }
            ),
            401,
        )

    @app.errorhandler(LimitExceeded)
    def _handle_limit(err: LimitExceeded):
        response = jsonify({"code": err.code, "error": str(err)})
        if err.status == 429:
            response.headers["Retry-After"] = "60"
        return response, err.status

    @app.errorhandler(413)
    def _handle_payload_too_large(_err):
        return (
            jsonify(
                {
                    "code": "PAYLOAD_TOO_LARGE",
                    "error": "Request payload is too large.",
                }
            ),
            413,
        )

    # --- Health & readiness ---

    @app.route("/health")
    @app.route("/api/blackjack/health")
    def health():
        return jsonify(
            {
                "status": "ok",
                "component": COMPONENT,
                "version": app.config["BLACKJACK_VERSION"],
                "revision": app.config["BLACKJACK_REVISION"],
            }
        )

    @app.route("/ready")
    @app.route("/api/blackjack/ready")
    def ready():
        if not schema_ready():
            return jsonify({"status": "not_ready", "reason": "schema"}), 503
        if app.config["BLACKJACK_REQUIRE_ACCOUNTS"]:
            provider = app.extensions.get("accounts")
            token = (app.config.get("BLACKJACK_GAME_ACCOUNT_TOKENS") or {}).get("blackjack", "")
            if provider is None or len(token) < 32:
                return jsonify({"status": "not_ready", "reason": "accounts"}), 503
        return jsonify({"status": "ready", "component": COMPONENT})

    # --- Public & Authenticated Game API (/api/blackjack/*) ---

    @app.route("/api/blackjack/session", methods=["GET"])
    def get_session():
        _, csrf = _ensure_game_session()
        actor = resolve_actor()
        utc_offset = _parse_utc_offset()
        time_zone = _parse_time_zone()
        wallet = runtime.get_wallet_view(actor, utc_offset=utc_offset, time_zone=time_zone)
        user = actor["user"]
        return jsonify(
            {
                "csrf_token": csrf,
                "accounts_enabled": app.extensions.get("accounts") is not None,
                "wallet": wallet,
                "user": (
                    {
                        "id": str(user.id),
                        "username": user.username,
                        "profile_icon": user.profile_icon,
                        "email_verified": user.email_verified,
                        "blackjack_card_back": user.blackjack_card_back,
                    }
                    if user is not None
                    else None
                ),
            }
        )

    @app.route("/api/blackjack/wallet", methods=["GET"])
    def get_wallet():
        actor = resolve_actor()
        utc_offset = _parse_utc_offset()
        time_zone = _parse_time_zone()
        return jsonify(
            {"wallet": runtime.get_wallet_view(actor, utc_offset=utc_offset, time_zone=time_zone)}
        )

    @app.route("/api/blackjack/wallet/daily", methods=["POST"])
    def post_claim_daily():
        require_csrf_and_origin()
        actor = resolve_actor()
        body = _json_object()
        utc_offset = _parse_utc_offset()
        time_zone = _parse_time_zone(body)
        room_code = body.get("roomCode") if isinstance(body.get("roomCode"), str) else None
        wallet, room_view = runtime.claim_daily(
            actor, utc_offset=utc_offset, time_zone=time_zone, room_code=room_code
        )
        resp: dict = {"wallet": wallet}
        if room_view is not None:
            resp["room"] = room_view
        return jsonify(resp)

    @app.route("/api/blackjack/active", methods=["GET"])
    def get_active():
        actor = resolve_actor()
        return jsonify({"rooms": runtime.active_rooms(actor)})

    @app.route("/api/blackjack/solo", methods=["POST"])
    def create_solo():
        require_csrf_and_origin()
        actor = resolve_actor()
        body = _json_object()
        utc_offset = _parse_utc_offset()
        view = runtime.create_solo(
            actor,
            bot_count=body.get("botCount", 0),
            utc_offset=utc_offset,
            request_id=body.get("requestId"),
        )
        return jsonify({"room": view}), 201

    @app.route("/api/blackjack/lobbies", methods=["POST"])
    def create_lobby():
        require_csrf_and_origin()
        actor = resolve_actor()
        body = _json_object()
        utc_offset = _parse_utc_offset()
        view = runtime.create_lobby(
            actor,
            guest_name=body.get("guestName"),
            utc_offset=utc_offset,
            request_id=body.get("requestId"),
        )
        return jsonify({"room": view}), 201

    @app.route("/api/blackjack/lobbies/join", methods=["POST"])
    def join_lobby():
        require_csrf_and_origin()
        actor = resolve_actor()
        body = _json_object()
        code = body.get("code", "")
        if not isinstance(code, str):
            raise Rejected("Invalid room code.", code="INVALID_PAYLOAD", status=400)
        utc_offset = _parse_utc_offset()
        view = runtime.join_lobby(
            actor,
            code,
            guest_name=body.get("guestName"),
            utc_offset=utc_offset,
        )
        return jsonify({"room": view})

    @app.route("/api/blackjack/rooms/<code>", methods=["GET"])
    def get_room(code: str):
        actor = resolve_actor()
        utc_offset = _parse_utc_offset() if "X-Blackjack-UTC-Offset" in request.headers else None
        return jsonify({"room": runtime.state(actor, code, utc_offset=utc_offset)})

    @app.route("/api/blackjack/rooms/<code>/command", methods=["POST"])
    def post_command(code: str):
        require_csrf_and_origin()
        actor = resolve_actor()
        body = _json_object()
        utc_offset = _parse_utc_offset() if "X-Blackjack-UTC-Offset" in request.headers else None
        view = runtime.command(actor, code, body, utc_offset=utc_offset)
        return jsonify({"room": view})

    @app.route("/api/blackjack/leaderboard", methods=["GET"])
    def get_leaderboard():
        category = request.args.get("category", "bankroll").strip().lower()
        if category not in LEADERBOARD_CATEGORIES:
            category = "bankroll"
        # Called strictly outside runtime.lock so remote profile lookup never holds the room lock
        provider = app.extensions.get("accounts")
        return jsonify(leaderboard_data(category, provider))

    @app.route("/api/blackjack/stats", methods=["GET"])
    def get_stats():
        actor = require_signed_in()
        return jsonify({"statistics": user_profile_stats(actor["user"].id)})

    @app.route("/api/blackjack/results", methods=["GET"])
    def get_results():
        actor = require_signed_in()
        raw_offset = request.args.get("offset", "0")
        try:
            offset = int(raw_offset)
        except ValueError:
            raise Rejected("Invalid offset parameter.", code="INVALID_OFFSET", status=400)
        if not 0 <= offset < 2**63:
            raise Rejected("Invalid offset parameter.", code="INVALID_OFFSET", status=400)
        return jsonify(recent_results(actor["user"].id, offset=offset, limit=25))

    @app.route("/api/blackjack/practice/answer", methods=["POST"])
    def post_practice_answer():
        require_csrf_and_origin()
        actor = require_signed_in()
        body = _json_object(allow_empty=False)
        category = body.get("category")
        correct = body.get("correct")
        if category not in ("hard", "soft", "pairs") or type(correct) is not bool:
            raise Rejected("Invalid practice answer payload.", code="INVALID_PAYLOAD", status=400)
        try:
            stats_data, newly_unlocked = record_practice_answer(
                actor["user"].id,
                category,
                correct,
                email_verified=bool(actor["user"].email_verified),
            )
        except AccountDeletedError as err:
            raise Rejected(
                "This account is no longer available.",
                code="ACCOUNT_DELETED",
                status=401,
            ) from err
        return jsonify({"practice": stats_data, "newly_unlocked": newly_unlocked})

    @app.route("/api/blackjack/achievements", methods=["POST"])
    def post_achievement():
        require_csrf_and_origin()
        actor = require_signed_in()
        body = _json_object(allow_empty=False)
        ach_id = body.get("id")
        expected_uid = body.get("userId")
        if expected_uid is not None and str(expected_uid) != str(actor["user"].id):
            raise Rejected("Session user changed.", code="USER_MISMATCH", status=409)
        if not isinstance(ach_id, str):
            raise Rejected("Invalid achievement ID.", code="INVALID_PAYLOAD", status=400)
        try:
            unlocks = unlock_client_achievement(actor["user"].id, ach_id)
        except AccountDeletedError as err:
            raise Rejected(
                "This account is no longer available.",
                code="ACCOUNT_DELETED",
                status=401,
            ) from err
        except ValueError as err:
            raise Rejected(str(err), code="INVALID_ACHIEVEMENT", status=400) from err
        return jsonify({"unlocks": unlocks})

    # --- Private Cards Internal Deletion Callback ---

    @app.route("/_internal/games/v1/blackjack/delete-user", methods=["POST"])
    def internal_delete_user():
        service = request.headers.get("X-Cards-Service", "")
        auth = request.headers.get("Authorization", "")
        expected_token = (app.config.get("BLACKJACK_GAME_ACCOUNT_TOKENS") or {}).get(
            "blackjack", ""
        )
        if (
            service != "accounts"
            or not isinstance(expected_token, str)
            or len(expected_token) < 32
            or not isinstance(auth, str)
            or not auth.startswith("Bearer ")
            or not _tokens_match(expected_token, auth[7:])
        ):
            return jsonify({"error": "Unauthorized"}), 401

        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "Invalid payload"}), 400
        user_id = body.get("user_id")
        request_id = body.get("request_id")
        if (
            type(user_id) is not int
            or not 0 < user_id < 2**63
            or not isinstance(request_id, str)
            or not 1 <= len(request_id) <= 64
        ):
            return jsonify({"error": "Invalid deletion arguments"}), 400

        try:
            result = delete_user_data(user_id, request_id, runtime)
            return jsonify(result), 200
        except Exception:
            db.session.rollback()
            return jsonify({"error": "Deletion failed; retry"}), 503

    # --- Socket.IO Events (/blackjack namespace; reject default / namespace) ---

    def _drop_current_socket() -> None:
        sid = request.sid
        eio_sid = socketio.server.manager.eio_sid_from_sid(sid, NAMESPACE)
        with rate_lock:
            active_sockets.discard(sid)
            socket_hits.pop(sid, None)
            socket_actors.pop(sid, None)
        runtime.unsubscribe(sid)
        try:
            disconnect(sid=sid, namespace=NAMESPACE)
        except Exception:
            pass
        if eio_sid and not _eio_has_connected_namespace(eio_sid):
            _close_eio_session(eio_sid)

    @socketio.on("connect", namespace="/")
    def on_default_connect(_auth=None):
        return False

    def _resolve_socket_actor() -> dict:
        provider = current_app.extensions.get("accounts")
        if provider is not None:
            provider.refresh()
        actor = resolve_actor()
        with rate_lock:
            expected_key = socket_actors.get(request.sid)
        if expected_key is not None and actor["key"] != expected_key:
            raise Rejected(
                "Session changed. Please reconnect.",
                code="AUTH_CHANGED",
                status=401,
            )
        return actor

    @socketio.on("connect", namespace=NAMESPACE)
    def on_connect(auth=None):
        sid = request.sid
        with rate_lock:
            if (
                sid not in active_sockets
                and len(active_sockets) >= app.config["BLACKJACK_MAX_SOCKET_CONNECTIONS"]
            ):
                raise SocketConnectionRefusedError("The table server is busy. Please try again.")
            active_sockets.add(sid)
        try:
            if not _check_origin(app, allow_missing=True):
                with rate_lock:
                    active_sockets.discard(sid)
                return False
            expected_csrf = session.get("csrf")
            supplied_csrf = None
            if isinstance(auth, dict):
                supplied_csrf = auth.get("csrf_token")
                if supplied_csrf is None:
                    supplied_csrf = auth.get("csrf")
            if not app.config.get("TESTING") or supplied_csrf is not None:
                if not _tokens_match(expected_csrf, supplied_csrf):
                    with rate_lock:
                        active_sockets.discard(sid)
                    return False
            provider = current_app.extensions.get("accounts")
            if provider is not None:
                provider.refresh()
            actor = resolve_actor()
        except (AccountsUnavailable, Rejected):
            with rate_lock:
                active_sockets.discard(sid)
            return False
        except BaseException:
            with rate_lock:
                active_sockets.discard(sid)
            raise
        with rate_lock:
            socket_actors[sid] = actor["key"]
        return True

    @socketio.on("disconnect", namespace=NAMESPACE)
    def on_disconnect():
        with rate_lock:
            active_sockets.discard(request.sid)
            socket_hits.pop(request.sid, None)
            socket_actors.pop(request.sid, None)
        runtime.unsubscribe(request.sid)

    @socketio.on("blackjack:join", namespace=NAMESPACE)
    def on_socket_join(payload):
        if not _check_socket_rate(request.sid):
            return {"error": "Rate limited", "code": "RATE_LIMITED"}
        try:
            actor = _resolve_socket_actor()
        except AccountsUnavailable:
            _drop_current_socket()
            return {"error": "Account service unavailable", "code": "ACCOUNTS_UNAVAILABLE"}
        except Rejected as err:
            if err.code in ("ACCOUNT_DELETED", "AUTH_CHANGED", "SIGNED_OUT"):
                _drop_current_socket()
            return {"ok": False, "error": str(err), "code": err.code, "reason": err.reason}
        if not isinstance(payload, dict) or not payload.get("code"):
            return {"ok": False, "error": "Missing room code", "code": "INVALID_PAYLOAD"}
        try:
            view = runtime.subscribe(request.sid, str(payload["code"]), actor)
            return {"room": view}
        except AccountsUnavailable:
            _drop_current_socket()
            return {"ok": False, "error": "Account service unavailable", "code": "ACCOUNTS_UNAVAILABLE"}
        except Rejected as err:
            if err.code in ("ACCOUNT_DELETED", "AUTH_CHANGED", "SIGNED_OUT"):
                _drop_current_socket()
            return {"ok": False, "error": str(err), "code": err.code, "reason": err.reason}

    @socketio.on("blackjack:leave", namespace=NAMESPACE)
    def on_socket_leave(_payload=None):
        try:
            _resolve_socket_actor()
        except AccountsUnavailable:
            _drop_current_socket()
            return {"ok": False, "error": "Account service unavailable", "code": "ACCOUNTS_UNAVAILABLE"}
        except Rejected as err:
            _drop_current_socket()
            return {"ok": False, "error": str(err), "code": err.code, "reason": err.reason}
        runtime.unsubscribe(request.sid)
        return {"ok": True}

    with app.app_context():
        if auto_create:
            upgrade_schema()
        if recover_on_startup and schema_ready():
            runtime.recover_on_startup()

    if start_worker:
        runtime.start_worker()

    return app, socketio
