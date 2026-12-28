import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { startContainerStack } from "../../cards/scripts/container-stack.mjs";
import { verifySplitStack } from "../../cards/scripts/verify-split-stack.mjs";

const requireFromWeb = createRequire(
  new URL("../web/package.json", import.meta.url),
);
const { io } = requireFromWeb("socket.io-client");

const [statusPath, ...recordPaths] = process.argv.slice(2);
if (!statusPath) {
  throw new Error("Use status.json [published-component.json ...]");
}
const read = async (path) => JSON.parse(await readFile(resolve(path), "utf8"));
const images = { ...(await read(statusPath)).images };
const roles = {
  "cards-accounts": "accounts",
  "cards-gateway": "gateway",
  "blackjack-game": "blackjack",
  "blackjack-web": "blackjack-web",
};
for (const path of recordPaths) {
  const record = await read(path);
  assert(roles[record.component], "Unsupported rehearsal component");
  images[roles[record.component]] = record.image;
}

let stack;
try {
  stack = await startContainerStack({
    pins: Object.fromEntries(
      ["accounts", "hearts", "euchre", "gateway"].map((key) => [
        key,
        images[key],
      ]),
    ),
    golf: { game: images.golf, web: images["golf-web"] },
    handandfoot: { game: images.handandfoot, web: images["handandfoot-web"] },
    blackjack: { game: images.blackjack, web: images["blackjack-web"] },
    echo: true,
  });
  const base = stack.base("gateway");

  for (const route of [
    "/blackjack/",
    "/blackjack/play",
    "/blackjack/rules",
    "/blackjack/leaderboard",
    "/blackjack/user",
    "/blackjack/profile",
  ]) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200, route);
    assert((await response.text()).includes("/blackjack/assets/"));
  }
  assert.equal(
    (await fetch(base + "/blackjack/assets/missing.js")).status,
    404,
  );
  assert.equal(
    (await fetch(base + "/blackjack", { redirect: "manual" })).status,
    308,
  );
  for (const path of [
    "/_internal/accounts/v1/session",
    "/api/account/_internal/accounts/v1/session",
    "/api/blackjack/_internal/accounts/v1/session",
  ]) {
    assert.equal((await fetch(base + path, { method: "POST" })).status, 404);
  }

  const health = Object.fromEntries(
    await Promise.all(
      ["accounts", "hearts", "euchre", "golf", "handandfoot", "blackjack"].map(
        async (role) => [role, await stack.health(role)],
      ),
    ),
  );
  await verifySplitStack(stack);

  const cookies = new Map();
  const cookieHeader = () =>
    [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  const origin = base.replace("127.0.0.1", "localhost");
  async function call(path, body, headers = {}, expected = 200) {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Cookie: cookieHeader(),
        Origin: origin,
        "Content-Type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      const split = pair.indexOf("=");
      cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    const data = await response.json();
    assert.equal(response.status, expected, path + ": " + (data.error || ""));
    return data;
  }
  async function account(path, body, expected) {
    const fresh = await call("/api/account/session");
    return call(
      "/api/account/" + path,
      body,
      { "X-CSRF-Token": fresh.csrf_token },
      expected,
    );
  }

  const username = "bj_" + randomBytes(5).toString("hex");
  const email = username + "@example.test";
  const password = "rehearsal-password-123";
  await account("register", { username, email, password }, 201);
  let mail;
  for (let n = 0; n < 40 && !mail; n++) {
    mail = (await stack.mail()).find((item) => item.to === email);
    if (!mail) await new Promise((done) => setTimeout(done, 100));
  }
  assert(mail, "Verification email must stay in the disposable inbox");
  await account("verify-email", {
    token: new URL(mail.url).searchParams.get("token"),
  });
  const signed = await account("login", { username: email, password });
  await account("profile", { profile_icon: "cat" });
  const appearance = await account("profile", {
    card_back: {
      game: "blackjack",
      design: "velvet-martini",
      display: "players",
    },
  });
  assert.equal(appearance.user.card_backs.blackjack, "velvet-martini");
  assert.equal(appearance.user.card_back_display.blackjack, "players");
  assert.equal(appearance.user.card_backs.golf, "argyle");

  const session = await call("/api/blackjack/session");
  assert.equal(String(session.user.id), String(signed.user.id));
  assert.equal(session.wallet.balance, 5000);
  assert.equal(session.wallet.isGuest, false);
  assert.equal(session.wallet.dailyAvailable, true);
  assert.equal((await call("/api/golf/session")).user.id, signed.user.id);

  const initialWallet = (await call("/api/blackjack/wallet")).wallet;
  assert.equal(initialWallet.balance, 5000);
  assert.equal(initialWallet.dailyAvailable, true);

  const claimedWallet = (
    await call(
      "/api/blackjack/wallet/daily",
      {},
      { "X-Blackjack-CSRF": session.csrf_token },
    )
  ).wallet;
  assert.equal(claimedWallet.balance, 6000);
  assert.equal(claimedWallet.dailyAvailable, false);

  const created = await call(
    "/api/blackjack/solo",
    { requestId: randomUUID() },
    { "X-Blackjack-CSRF": session.csrf_token },
    201,
  );
  const room = created.room;
  assert.equal(room.seats[0].displayName, username);
  assert.equal(room.seats[0].cardBack, "velvet-martini");
  assert.equal(room.seats[0].bankroll, 6000);

  for (const transport of ["polling", "websocket"]) {
    const socket = io(base + "/blackjack", {
      path: "/blackjack/socket.io",
      transports: [transport],
      reconnection: false,
      timeout: 8000,
      extraHeaders: { Cookie: cookieHeader(), Origin: origin },
      auth: { csrf: session.csrf_token },
    });
    try {
      await once(socket, "connect", { signal: AbortSignal.timeout(10000) });
      const ack = await socket
        .timeout(8000)
        .emitWithAck("blackjack:join", { code: room.code });
      assert.equal(ack.room.code, room.code);
      const updated = once(socket, "blackjack:state", {
        signal: AbortSignal.timeout(10000),
      });
      const fresh = (await call(`/api/blackjack/rooms/${room.code}`)).room;
      const action = transport === "polling" ? "add_chip" : "clear_bet";
      await call(
        `/api/blackjack/rooms/${room.code}/command`,
        {
          action,
          ...(action === "add_chip" ? { amount: 25 } : {}),
          actionId: randomUUID(),
          revision: fresh.revision,
          actionToken: fresh.actionTokens[action],
        },
        { "X-Blackjack-CSRF": session.csrf_token },
      );
      assert.equal((await updated)[0].code, room.code);
    } finally {
      socket.disconnect();
    }
  }

  await stack.restart("blackjack");
  // Pre-restart open tables close cleanly on startup while the permanent wallet survives.
  await call(`/api/blackjack/rooms/${room.code}`, undefined, {}, 409);
  const afterRestartWallet = (await call("/api/blackjack/wallet")).wallet;
  assert.equal(afterRestartWallet.balance, 6000);
  assert.equal(afterRestartWallet.dailyAvailable, false);

  const sessionAfter = await call("/api/blackjack/session");
  const roomAfter = (
    await call(
      "/api/blackjack/solo",
      { requestId: randomUUID() },
      { "X-Blackjack-CSRF": sessionAfter.csrf_token },
      201,
    )
  ).room;
  assert.equal(roomAfter.seats[0].cardBack, "velvet-martini");
  assert.equal(roomAfter.seats[0].bankroll, 6000);

  await account("logout", {});
  await call(`/api/blackjack/rooms/${roomAfter.code}`, undefined, {}, 403);
  await account("login", { username, password });
  assert.equal(
    (await call(`/api/blackjack/rooms/${roomAfter.code}`)).room.mySeatId,
    roomAfter.mySeatId,
  );

  await account("delete", { password });
  await call(`/api/blackjack/rooms/${roomAfter.code}`, undefined, {}, 403);

  const deletedUserId = Number(signed.user.id);
  assert(Number.isInteger(deletedUserId) && deletedUserId > 0);
  await stack.command([
    "exec",
    "-T",
    "-e",
    "BLACKJACK_START_WORKER=0",
    "-e",
    "BLACKJACK_RECOVER_ON_STARTUP=0",
    "blackjack",
    "python",
    "-c",
    `from blackjack_server.application import create_app; from blackjack_server.models import Wallet, db; from sqlalchemy import text; from sqlalchemy.exc import ProgrammingError\napp, _ = create_app({"BLACKJACK_START_WORKER": False, "BLACKJACK_RECOVER_ON_STARTUP": False})\nwith app.app_context():\n assert Wallet.query.filter_by(user_id=${deletedUserId}).count() == 0\n try: db.session.execute(text('SELECT * FROM users LIMIT 0'))\n except ProgrammingError as error: assert error.orig.pgcode=='42501'\n else: raise AssertionError('Blackjack can read account tables')`,
  ]);

  const report = {
    healthy: true,
    images,
    health,
    sharedAccounts: true,
    cardBackProfile: true,
    transports: ["polling", "websocket"],
    restartRecovery: true,
    walletPersistence: true,
    deletion: true,
    privateDatabaseRole: true,
  };
  const reportPath = resolve(stack.directory, "blackjack-report.json");
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ...report, reportPath }));
} finally {
  await stack?.close();
}
