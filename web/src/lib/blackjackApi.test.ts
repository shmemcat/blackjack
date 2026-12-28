import { beforeEach, describe, expect, it, vi } from "vitest";

const ioMock = vi.hoisted(() => vi.fn());
vi.mock("socket.io-client", () => ({
  io: ioMock,
}));

import {
  BlackjackApiError,
  bjGet,
  bjPost,
  claimDailyBonus,
  connectBlackjackSocket,
  fetchRoomState,
  fetchWallet,
  invalidateBlackjackSession,
  socketCredentials,
} from "./blackjackApi";

beforeEach(() => {
  invalidateBlackjackSession();
  ioMock.mockReset();
});

describe("blackjackApi", () => {
  it("fetches CSRF token, sends headers, and retries once on CSRF_INVALID", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ csrf_token: "tok-1", accounts_enabled: true }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          code: "CSRF_INVALID",
          error: "Session token expired.",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ csrf_token: "tok-2", accounts_enabled: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true }),
      });

    vi.stubGlobal("fetch", fetchMock);

    const result = await bjPost<{ ok: boolean }>("/solo", { bankroll: 1000 });
    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[1][1].headers["X-Blackjack-CSRF"]).toBe(
      "tok-1",
    );
    expect(fetchMock.mock.calls[3][1].headers["X-Blackjack-CSRF"]).toBe(
      "tok-2",
    );
  });

  it("preserves error code, status, reason, and state on BlackjackApiError", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({
        code: "NOT_SEATED",
        reason: "removed_by_host",
        error: "You were removed.",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchRoomState("ABCD12")).rejects.toMatchObject({
      code: "NOT_SEATED",
      status: 403,
      reason: "removed_by_host",
    } satisfies Partial<BlackjackApiError>);
  });

  it("refreshes Socket.IO auth CSRF token on connect_error", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ csrf_token: "sock-1", accounts_enabled: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ csrf_token: "sock-2", accounts_enabled: true }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const listeners = new Map<string, () => void>();
    const fakeSocket = {
      on: vi.fn((event: string, cb: () => void) => {
        listeners.set(event, cb);
      }),
    };
    ioMock.mockReturnValue(fakeSocket);

    connectBlackjackSocket();
    expect(ioMock).toHaveBeenCalledWith(
      "/blackjack",
      expect.objectContaining({
        path: "/blackjack/socket.io",
        withCredentials: true,
        auth: expect.any(Function),
      }),
    );

    const authCb = ioMock.mock.calls[0][1].auth as (
      done: (payload: Record<string, string>) => void,
    ) => void;

    const firstCreds = await new Promise<Record<string, string>>((resolve) =>
      authCb(resolve),
    );
    expect(firstCreds).toEqual({ csrf_token: "sock-1", csrf: "sock-1" });

    // Simulate connect_error invalidating cached token and forcing refresh
    listeners.get("connect_error")?.();
    const secondCreds = await new Promise<Record<string, string>>((resolve) =>
      authCb(resolve),
    );
    expect(secondCreds).toEqual({ csrf_token: "sock-2", csrf: "sock-2" });

    // Direct socketCredentials(false) reuses cached sock-2
    expect(await socketCredentials(false)).toEqual({
      csrf_token: "sock-2",
      csrf: "sock-2",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws BlackjackApiError on non-JSON or malformed 200 OK payloads", async () => {
    const fetchMock = vi
      .fn()
      // 1. bjGet receives non-JSON HTML body -> response.json() rejects -> null
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError("Unexpected token <");
        },
      })
      // 2. fetchWallet receives 200 OK JSON without valid wallet object
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ wallet: null }),
      })
      // 3. fetchRoomState receives 200 OK JSON without valid room object
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ room: { code: "NOSEATS" } }),
      })
      // 4. claimDailyBonus: session CSRF + non-JSON 200 OK body
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ csrf_token: "tok-html", accounts_enabled: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => null,
      });

    vi.stubGlobal("fetch", fetchMock);

    await expect(bjGet("/wallet")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      status: 200,
    } satisfies Partial<BlackjackApiError>);

    await expect(fetchWallet()).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      status: 200,
    } satisfies Partial<BlackjackApiError>);

    await expect(fetchRoomState("NOSEAT")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      status: 200,
    } satisfies Partial<BlackjackApiError>);

    await expect(claimDailyBonus()).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      status: 200,
    } satisfies Partial<BlackjackApiError>);
  });
});
