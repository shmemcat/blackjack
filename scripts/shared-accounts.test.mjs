import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  startNativeStack,
  root,
  freePort,
} from "../../cards/scripts/split-stack.mjs";

test(
  "Blackjack shares verified login, identity, logout, room recovery and deletion with the collection",
  { timeout: 180000 },
  async () => {
    await mkdir(resolve(root, ".local"), { recursive: true });
    const directory = await mkdtemp(
      resolve(root, ".local/split-blackjack-accounts-"),
    );
    const roles = ["hearts", "euchre", "golf", "handandfoot", "blackjack"];
    const webPorts = Object.fromEntries(
      await Promise.all(roles.map(async (role) => [role, await freePort()])),
    );
    let stack;
    const cookies = new Map();
    let csrf = "";
    async function call(base, path, data, headers = {}, expected = 200) {
      const response = await fetch(base + path, {
        method: data === undefined ? "GET" : "POST",
        headers: {
          Cookie: [...cookies]
            .map(([name, value]) => `${name}=${value}`)
            .join("; "),
          Origin: base.replace("127.0.0.1", "localhost"),
          "Content-Type": "application/json",
          ...headers,
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      for (const cookie of response.headers.getSetCookie()) {
        const pair = cookie.split(";")[0];
        const split = pair.indexOf("=");
        cookies.set(pair.slice(0, split), pair.slice(split + 1));
      }
      const result = await response.json();
      assert.equal(
        response.status,
        expected,
        path + ": " + (result.error || ""),
      );
      return result;
    }
    async function account(base, path, body, expected) {
      const state = await call(
        base,
        "/api/account/" + path,
        body,
        { "X-CSRF-Token": csrf },
        expected,
      );
      if (state.csrf_token) csrf = state.csrf_token;
      return state;
    }
    try {
      stack = await startNativeStack({
        directory,
        golf: true,
        handandfoot: true,
        blackjack: true,
        web: true,
        webPorts,
      });
      const gateway = stack.base("gateway");
      const bj = stack.webBase("blackjack");
      const guestSession = await call(bj, "/api/blackjack/session");
      assert.equal(guestSession.user, null);
      assert.equal(guestSession.wallet.balance, 1000);
      assert.equal(guestSession.wallet.isGuest, true);
      assert.equal(guestSession.wallet.dailyAvailable, false);
      const gameCookieName = [...cookies.keys()].find(
        (name) =>
          name === "blackjack_session" || name.startsWith("blackjack_session_"),
      );
      assert.ok(gameCookieName, "Each local preview has its own game cookie");
      if (gameCookieName !== "blackjack_session") {
        cookies.set("blackjack_session", "a-cookie-from-another-local-preview");
      }
      const guestLobbyResp = await call(
        bj,
        "/api/blackjack/lobbies",
        {
          guestName: "Guest host",
          requestId: randomUUID(),
        },
        { "X-Blackjack-CSRF": guestSession.csrf_token },
        201,
      );
      const guestLobby = guestLobbyResp.room;
      assert.equal(guestLobby.seats[0].bankroll, 1000);
      const username = "bj_" + randomBytes(5).toString("hex");
      const password = "isolated-blackjack-password-123";
      const email = username + "@example.test";
      await account(gateway, "session");
      await account(gateway, "register", { username, password, email }, 201);
      let mail;
      for (let n = 0; n < 40 && !mail; n++) {
        mail = (await stack.mail()).find((item) => item.to === email);
        if (!mail) await delay(50);
      }
      assert(mail, "Verification mail stays in the disposable local inbox");
      await account(gateway, "verify-email", {
        token: new URL(mail.url).searchParams.get("token"),
      });
      const login = await account(bj, "login", { username, password });
      assert.ok(
        [...cookies.keys()].some((name) => name.startsWith("cards_session_")),
        "The stack shares its own scoped account cookie",
      );
      cookies.set("cards_session", "another-preview-account-cookie");
      await account(bj, "profile", { profile_icon: "cat" });
      await account(bj, "profile", {
        card_back: {
          game: "blackjack",
          design: "velvet-martini",
          display: "players",
        },
      });
      for (const base of [
        gateway,
        ...roles.map((role) => stack.webBase(role)),
      ]) {
        const state = await account(base, "session");
        assert.equal(state.user.id, login.user.id);
        assert.equal(state.user.name, username);
        assert.equal(state.user.profile_icon, "cat");
        assert.equal(state.user.card_backs.blackjack, "velvet-martini");
        assert.equal(state.user.card_back_display.blackjack, "players");
        assert.equal(state.user.card_backs.golf, "argyle");
      }
      assert.equal(
        (await call(gateway, "/api/golf/session")).user.id,
        login.user.id,
      );
      assert.ok((await call(gateway, "/api/stats")).stats);
      await call(gateway, "/api/account/euchre/multiplayer-results");

      // Guest seats & temporary stacks remain strictly isolated from signed-in accounts.
      const session = await call(bj, "/api/blackjack/session");
      assert.equal(String(session.user.id), String(login.user.id));
      assert.equal(session.wallet.balance, 5000);
      assert.equal(session.wallet.isGuest, false);
      assert.equal(session.wallet.dailyAvailable, true);
      const gameHeaders = { "X-Blackjack-CSRF": session.csrf_token };
      const guestTableView = (
        await call(bj, `/api/blackjack/rooms/${guestLobby.code}`)
      ).room;
      assert.equal(guestTableView.seats.length, 1);
      assert.equal(guestTableView.seats[0].displayName, "Guest host");
      assert.equal(guestTableView.seats[0].bankroll, 1000);
      assert.equal(guestTableView.isHost, false);
      assert.equal(guestTableView.spectating, true);

      // Daily $1,000 credits the signed-in wallet without touching the guest seat.
      const dailyResp = await call(
        bj,
        "/api/blackjack/wallet/daily",
        {},
        gameHeaders,
      );
      assert.equal(dailyResp.wallet.balance, 6000);
      assert.equal(dailyResp.wallet.dailyAvailable, false);

      // Solo table belongs strictly to the account and survives losing the game cookie.
      const solo = (
        await call(
          bj,
          "/api/blackjack/solo",
          { requestId: randomUUID() },
          gameHeaders,
          201,
        )
      ).room;
      assert.equal(solo.seats[0].displayName, username);
      assert.equal(solo.seats[0].cardBack, "velvet-martini");
      assert.equal(solo.seats[0].bankroll, 6000);

      const originalGameCookie = cookies.get(gameCookieName);
      cookies.delete(gameCookieName);
      assert.equal(
        (await call(bj, `/api/blackjack/rooms/${solo.code}`)).room.mySeatId,
        solo.mySeatId,
      );
      cookies.set(gameCookieName, originalGameCookie);

      await account(stack.webBase("euchre"), "logout", {});
      for (const base of [
        gateway,
        ...roles.map((role) => stack.webBase(role)),
      ]) {
        assert.equal((await account(base, "session")).user, null);
      }
      await call(bj, `/api/blackjack/rooms/${solo.code}`, undefined, {}, 403);

      await account(bj, "session");
      await account(bj, "login", { username, password });
      assert.equal(
        (await account(bj, "session")).user.card_backs.blackjack,
        "velvet-martini",
      );
      assert.equal(
        (await call(bj, `/api/blackjack/rooms/${solo.code}`)).room.mySeatId,
        solo.mySeatId,
      );

      // The Blackjack callback participates in the shared deletion job.
      await account(bj, "session");
      await account(bj, "delete", { password });
      await call(bj, `/api/blackjack/rooms/${solo.code}`, undefined, {}, 403);

      for (const path of [
        "/api/account/_internal/accounts/v1/session",
        "/api/account/%255finternal/accounts/v1/session",
      ]) {
        assert.equal(
          (await fetch(bj + path, { method: "POST" })).status,
          404,
        );
      }
    } finally {
      await stack?.close();
    }
  },
);
