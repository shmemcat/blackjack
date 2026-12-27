# Blackjack game service

Blackjack owns its shoe RNG, server-authoritative solo and online tables, move clock, idempotent action receipts, settled round results, Strategy Practice statistics, achievements, and global leaderboards. It has no dependency on the Hearts, Euchre, Golf, or Hand & Foot servers.

The public API prefix is `/api/blackjack/*`. Socket.IO uses **`/blackjack/socket.io`** with namespace **`/blackjack`**, handling `blackjack:join`, `blackjack:leave`, `blackjack:state`, `blackjack:removed`, and `blackjack:achievements`. Both polling and WebSocket upgrades must preserve that path without stripping.

## Development

```powershell
uv sync --locked --group dev
uv run --locked --group dev pytest -q
```

Run `npm run dev` from the repository root to start the shared Cards stack with Blackjack on port `5105` (storing its local database at `cards/.local/split-dev/blackjack.sqlite`), or `npm run dev:game` for standalone guest mode using `api/.local/blackjack.sqlite`.

## Service configuration

Required environment for production:

- `BLACKJACK_SECRET_KEY`: independent random secret of at least 32 characters.
- `BLACKJACK_DATABASE_URL`: PostgreSQL URL scoped to Blackjack's tables (or SQLite path in local dev).
- `BLACKJACK_AUTO_CREATE_SCHEMA=0`: disables startup DDL in production containers.
- `BLACKJACK_REQUIRE_ACCOUNTS=1`: requires Cards account integration and fails `/ready` if misconfigured.
- `BLACKJACK_SECURE_COOKIE=1`: marks the Blackjack session cookie `Secure` behind HTTPS.
- `CARDS_PUBLIC_URL`: public HTTPS origin (`https://cards.shmem.dev` in production).
- `CORS_ORIGINS`: comma-separated exact allowed browser origins.
- `CARDS_ACCOUNTS_URL`: private Cards account service HTTP(S) origin.
- `CARDS_SERVICE_ID`: defaults to `blackjack-game`.
- `CARDS_SERVICE_TOKEN`: dedicated private token with `sessions.validate` and `profiles.read` scopes registered in Cards `INTERNAL_CLIENTS`.
- `CARDS_GAME_ACCOUNT_TOKENS`: JSON object containing an independent `blackjack` callback token matching Cards `GAME_SERVICES.blackjack`.
- `TRUSTED_PROXY_HOPS`: optional integer `0..3` for `ProxyFix` behind trusted reverse proxies.
- `BLACKJACK_MAX_SOCKET_CONNECTIONS`: optional positive integer cap for concurrent Socket.IO connections (defaults to `96`, reserving at least 32 Gunicorn threads for HTTP APIs, `/ready`, and internal callbacks).

Initialize or verify tables explicitly with:

```powershell
python -m blackjack_server.schema upgrade
python -m blackjack_server.schema check
```

Serve with **one worker and one replica** so the in-process room lock and move clock stay consistent:

```powershell
gunicorn --workers 1 --threads 128 --worker-class gthread --bind 0.0.0.0:5105 blackjack_server.wsgi:app
```

`/health` reports `component: "blackjack-game"`, `version`, and `revision`. `/ready` verifies schema revision `blackjack_001` (all seven tables) and required account configuration. Private `/_internal/*` routes (including `/_internal/games/v1/blackjack/delete-user`) must remain blocked at every public proxy.

## Database isolation and retention

Production runs under the least-privilege `blackjack_runtime` role (`deploy/roles.sql`, `deploy/grants.sql`) with DML access strictly on:

- `blackjack_rooms`
- `blackjack_receipts`
- `blackjack_hand_results` (and sequence `blackjack_hand_results_id_seq`)
- `blackjack_practice_stats`
- `blackjack_achievement_unlocks`
- `blackjack_deleted_accounts`

and read-only `SELECT` on `blackjack_schema_version`. It cannot run DDL or read Cards account tables (`users`, etc.) or other game tables.

The background worker compacts closed rooms older than 24 hours (in batches of 200) at startup and hourly, removing dealt cards and command receipts while retaining durable round results, statistics, leaderboards, and achievement unlocks. Abandoned waiting lobbies close after the 120-second reconnect grace period, and stale waiting lobbies left over from a prior process exit are closed during startup recovery.

## Security and gameplay guarantees

- Hidden dealer hole cards and remaining shoe order never leave the server; clients receive per-viewer projected snapshots and submit actions (`add_chip`, `lock_bet`, `hit`, `stand`, `double`, `split`, `insurance_take`, `insurance_decline`, `next_round`, `rebuy`, `start`, `remove_player`, `leave`, `close`).
- Mutations enforce `X-Blackjack-CSRF`, exact `Origin` validation, 32 KB request/socket payload limits, per-IP and per-socket rate limits (`Retry-After: 60` on 429), open-table capacity limits (20 open tables, 5 creations per minute), and idempotent `blackjack_receipts` plus revision/`actionToken` checks.
- Socket.IO validates CSRF on connect and refreshes Cards account identity on every event so logout or account deletion disconnects affected sockets immediately.
- Leaderboards exclude unverified accounts, guests, and deleted accounts, querying Cards `public_profiles` outside the room lock.
- Account deletion (`POST /_internal/games/v1/blackjack/delete-user`) is authenticated, idempotent via `blackjack_deleted_accounts`, removes personal results/practice stats/unlocks, and converts active multiplayer seats or closes solo rooms cleanly.
