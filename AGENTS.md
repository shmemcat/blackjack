# Blackjack agent runbook

## Working in this repository

- Start with `git status --short --branch`. Preserve existing changes and stage only files related to the task.
- Use the configured Git identity. Omit AI attribution from commits, pull requests, tags, and release notes.

## Local development

- Use Node.js 22.12+, Python 3.11+, and `uv`. Keep `cards`, `hearts`, `euchre`, `golf`, `handandfoot`, and `blackjack` as sibling checkouts. See [Cards' setup](../cards/README.md#run-locally) for shared dependencies.
- From this root, run `npm run web:install` and `npm run api:install`. Blackjack uses local SVG icons and does not require a Font Awesome package token.
- Run `npm run dev` once across the sibling checkouts. Open `http://localhost:3005/` for Blackjack. The Cards accounts API listens on port `5100` and Blackjack's API listens on `5105`. Use `localhost` consistently so shared session cookies work across ports.
- Run `npm run dev:game` for standalone guest play without Cards (uses `api/.local/blackjack.sqlite`). Use `npm run dev:web` or `npm run dev:api` to run one half alone.
- The shared runner stores local state under `../cards/.local/split-dev/` and verification/recovery mail at `http://localhost:3000/__dev/mail/`.

## Where to make changes

- `web/src/pages/` and `web/src/components/` hold the React UI. `web/src/hooks/` handles table state, animations, and inactivity nudges. `web/src/lib/blackjackApi.ts` owns REST and Socket.IO calls, and `web/src/lib/account.ts` owns Cards account calls.
- `api/blackjack_server/engine.py`, `bots.py`, and `strategy.py` own rules, Hi-Lo bots, and basic-strategy evaluation. Keep `web/src/game/` aligned when touching shared client/server rule helpers or practice drills.
- `api/blackjack_server/application.py` and `runtime.py` own HTTP routes, CSRF/origin/rate checks, Socket.IO presence, and the single-worker move clock. Keep hidden hole cards and undealt shoe order server-side. Preserve action receipts, revision/actionToken checks, and socket re-authentication on every event.
- `api/blackjack_server/statistics.py` and `achievements.py` own settled-round recording, practice stats, tiered achievement scoring, and verified-account leaderboards.
- Cards owns accounts and sessions. Blackjack owns tables, results, practice stats, and achievements. Production serves Blackjack at `/blackjack/`, HTTP API at `/api/blackjack/`, and Socket.IO at `/blackjack/socket.io` with namespace `/blackjack`.
- For schema changes, inspect `api/blackjack_server/models.py`, `api/blackjack_server/schema.py`, `deploy/roles.sql`, and `deploy/grants.sql`. Schema upgrades run explicitly (`python -m blackjack_server.schema upgrade`). The service runs one worker and one replica for its in-process room lock and clock.

## Verification

Run the checks that cover the change from the repository root:

- `npm run typecheck` checks TypeScript in `web/`.
- `npm run build` checks TypeScript and builds `web/dist/`.
- `npm test` runs the frontend engine tests (`web/tests/engine.test.ts`).
- `npm run test:web` runs the Vitest frontend suite (`npm --prefix web run test:run`).
- `npm run test:api` runs pytest in `api/` (`uv run --directory api pytest -q`).
- `npm run test:release` checks component tags, image records, and release contracts.
- `npm run test:accounts` exercises shared sign-in, card backs, room recovery, and account deletion against disposable sibling services.
- Review `git diff --check` before staging and `git diff --cached` before committing.

## Releases

- The game API (`game-v*`) and web frontend (`web-v*`) publish independently through `.github/workflows/`. Publishing a tag produces an immutable image and release record without activating production. Follow `../infra/docs/blackjack-deployment.md` and `scripts/rehearse-release.mjs` for rehearsed activation and schema upgrades.
