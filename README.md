# Blackjack

A full-stack, real-time Blackjack table for solo play and 2–6 player online rooms, built with React/TypeScript/Vite on port **3005** and an independent Python/Flask/Socket.IO service on port **5105**.

Part of [Cards](https://cards.shmem.dev/), alongside Hearts, Euchre, Golf, and Hand & Foot, with shared accounts and an independent [Blackjack game server](api/README.md).

## Features

- **Solo shoe & online tables** — six-deck shoe (312 cards, ~75% cut-card penetration), dealer hits soft 17 (H17), 3:2 natural Blackjack payouts, 2:1 insurance, double down on any two cards (including after split), and pair splitting up to four hands.
- **Private online lobbies** — share a six-character code or link for 2–6 seats, optionally fill open seats with Hi-Lo bots, kick seats before the deal, and watch active tables as a spectator.
- **Strategy practice** — interactive basic-strategy trainer covering Hard totals, Soft totals, and Pairs with server-persisted streaks and accuracy for signed-in accounts.
- **Statistics & achievements** — Solo and Online breakdowns plus 44 achievements (tiered milestones, strategy streaks, holiday badges using local time, and client unlocks).
- **Global leaderboards** — Solo Classic (peak bankroll), High Roller (best single-shoe net), Strategy Streak, Multiplayer wins, and tiered Achievements, with Monthly (UTC) and All-Time top tens for verified accounts.
- **Shared Cards accounts** — unified sign-in, profile icons, Blackjack card backs, turn-indicator sounds, cross-device table recovery, and coordinated account deletion.
- **Local assets** — inline SVG icons (no Font Awesome package token required), local fonts, custom card backs, sound effects, and shuffled jazz playlist.

## Local development

Prerequisites: **Node.js 22.12+**, **Python 3.11+**, and **[uv](https://docs.astral.sh/uv/)**. Keep `cards`, `hearts`, `euchre`, `golf`, `handandfoot`, and `blackjack` as sibling checkouts.

```powershell
npm run web:install
npm run api:install
npm run dev
```

Open **http://localhost:3005/** (or the shared hub at **http://localhost:3000/**). The shared runner starts the Cards account service on **5100**, the gateway on **3000**, and Blackjack's API on **5105**. Use `localhost` consistently so shared session cookies work across ports; numeric loopback requests to `127.0.0.1:3005` redirect to `localhost:3005`. Local SQLite databases, secrets, and the file-backed mail inbox (`http://localhost:3000/__dev/mail/`) live under `../cards/.local/split-dev/`. Stop the stack with **Ctrl+C**.

For standalone guest play without Cards:

```powershell
npm run dev:game
```

This starts only Blackjack's API (`5105`, using `api/.local/blackjack.sqlite`) and frontend (`3005`). Use `npm run dev:web` or `npm run dev:api` to run one half independently.

## Verification

Run from the repository root:

```powershell
npm run typecheck     # TypeScript checks for web/
npm run build         # TypeScript checks and production bundle
npm test              # Frontend engine rules suite
npm run test:web      # Vitest UI and client test suite
npm run test:api      # Python API, rules, hardening, and stats suite
npm run test:release  # Component tag and release record contracts
npm run test:accounts # Shared login, card backs, recovery, and deletion across Cards
```

## Optional local containers

```powershell
docker compose up --build
```

Serves the production frontend at **http://127.0.0.1:3005/blackjack/** with a single-worker API and a persistent SQLite volume. Stop any native dev servers first so ports `3005` and `5105` are free.

## Releases and hosting

- **`game-vMAJOR.MINOR.PATCH`** publishes `ghcr.io/shmemcat/blackjack-game-api` (`blackjack-game`, schema revision `blackjack_001`).
- **`web-vMAJOR.MINOR.PATCH`** publishes `ghcr.io/shmemcat/blackjack-web` (`blackjack-web`).

Production serves the frontend at `/blackjack/`, forwards `/api/blackjack/` and `/blackjack/socket.io` (namespace `/blackjack`) to the Blackjack service, and routes `/api/account/` to Cards. Public gateways block all `/_internal/*` paths. Schema migrations run explicitly via `python -m blackjack_server.schema upgrade` with the migration credential; runtime containers set `BLACKJACK_AUTO_CREATE_SCHEMA=0` and `BLACKJACK_REQUIRE_ACCOUNTS=1`.

Use `node scripts/rehearse-release.mjs status.json [component-record.json ...]` to verify pinned images against a disposable PostgreSQL stack before production activation. See [api/README.md](api/README.md) for service configuration and database isolation details.
