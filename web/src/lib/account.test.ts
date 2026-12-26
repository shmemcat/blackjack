import { describe, expect, it, vi } from "vitest";
import { createAccountClient } from "./account";

const sessionPayload = {
  user: {
    id: "42",
    name: "Emily",
    profile_icon: "crown",
    card_backs: { blackjack: "velvet-martini" },
    card_back_display: { blackjack: "players" },
    turn_sound: { blackjack: true },
    turn_sound_options: { blackjack: { sound: "chime", volume: 0.4 } },
  },
  csrf_token: "csrf-token-123",
};

describe("createAccountClient", () => {
  it("uses cookie credentials and CSRF header on session, login, and logout", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => sessionPayload,
    });
    const client = createAccountClient("/api/account/", fetcher);

    expect(await client.session()).toEqual(sessionPayload);
    await client.login("Emily", "secret", "csrf-token-123");
    await client.logout("csrf-token-123");

    expect(fetcher.mock.calls[0][0]).toBe("/api/account/session");
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      credentials: "include",
      method: "POST",
      headers: { "X-CSRF-Token": "csrf-token-123" },
    });
    expect(fetcher.mock.calls[2][1]).toMatchObject({
      credentials: "include",
      method: "POST",
      headers: { "X-CSRF-Token": "csrf-token-123" },
    });
  });

  it("sends card_back and turn_sound preferences to /profile and password to /delete", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => sessionPayload,
    });
    const client = createAccountClient("/api/account", fetcher);

    await client.updateProfile(
      {
        card_back: {
          game: "blackjack",
          design: "velvet-martini",
          display: "players",
        },
        turn_sound: {
          game: "blackjack",
          enabled: true,
          sound: "chime",
          volume: 0.5,
        },
      },
      "csrf-xyz",
    );
    await client.deleteAccount("my-password", "csrf-xyz");

    expect(fetcher.mock.calls[0]).toEqual([
      "/api/account/profile",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        headers: expect.objectContaining({ "X-CSRF-Token": "csrf-xyz" }),
        body: JSON.stringify({
          card_back: {
            game: "blackjack",
            design: "velvet-martini",
            display: "players",
          },
          turn_sound: {
            game: "blackjack",
            enabled: true,
            sound: "chime",
            volume: 0.5,
          },
        }),
      }),
    ]);

    expect(fetcher.mock.calls[1]).toEqual([
      "/api/account/delete",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        headers: expect.objectContaining({ "X-CSRF-Token": "csrf-xyz" }),
        body: JSON.stringify({ password: "my-password" }),
      }),
    ]);
  });

  it("rejects malformed identity payloads and surfaces server errors", async () => {
    const badClient = createAccountClient(
      "/api/account",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ user: { name: "missing-id" } }),
      }),
    );
    await expect(badClient.session()).rejects.toThrow("unexpected response");

    const authErrClient = createAccountClient(
      "/api/account",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({}),
      }),
    );
    await expect(authErrClient.login("a", "b", "csrf")).rejects.toThrow(
      "username and password",
    );
  });
});
