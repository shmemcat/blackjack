import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestMusicPlayback } from "./musicPlayback";

function installMusicLocks() {
  let held = false;
  const queue: (() => void)[] = [];
  const request = vi.fn(
    (
      name: string,
      options: LockOptions,
      callback: LockGrantedCallback<unknown>,
    ) =>
      new Promise<void>((resolve, reject) => {
        const abort = () => {
          const index = queue.indexOf(grant);
          if (index >= 0) queue.splice(index, 1);
          reject(new DOMException("Aborted", "AbortError"));
        };
        const grant = () => {
          options.signal?.removeEventListener("abort", abort);
          held = true;
          Promise.resolve(callback({ name, mode: "exclusive" } as Lock))
            .then(() => resolve(), reject)
            .finally(() => {
              held = false;
              queue.shift()?.();
            });
        };
        if (options.signal?.aborted) return abort();
        options.signal?.addEventListener("abort", abort, { once: true });
        if (held) queue.push(grant);
        else grant();
      }),
  );
  vi.stubGlobal(
    "navigator",
    Object.create(navigator, {
      locks: { value: { request } },
    }),
  );
  return request;
}

let cleanups: (() => void)[];
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const requestPlayback = (callback: (owner: boolean) => void) => {
  const cleanup = requestMusicPlayback(callback);
  cleanups.push(cleanup);
  return cleanup;
};

beforeEach(() => {
  cleanups = [];
  installMusicLocks();
});

afterEach(async () => {
  cleanups.forEach((cleanup) => cleanup());
  await flush();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Exclusive music playback", () => {
  it("serializes simultaneous tabs and silences each owner before handoff", async () => {
    let playing = 0;
    let peak = 0;
    const owners = Array.from({ length: 5 }, () =>
      vi.fn((active: boolean) => {
        playing += active ? 1 : -1;
        peak = Math.max(peak, playing);
      }),
    );
    const releases = owners.map((owner) => requestPlayback(owner));
    expect(playing).toBe(1);
    expect(owners[0]).toHaveBeenCalledWith(true);
    expect(owners[1]).not.toHaveBeenCalled();
    for (const release of releases) {
      release();
      await flush();
    }
    expect(owners.every((owner) => owner.mock.calls.length === 2)).toBe(true);
    expect(peak).toBe(1);
    expect(playing).toBe(0);
  });

  it("releases on pagehide and reacquires after a cached page is restored", async () => {
    const owner = vi.fn();
    requestPlayback(owner);
    window.dispatchEvent(new Event("pagehide"));
    expect(owner.mock.calls).toEqual([[true], [false]]);
    await flush();
    window.dispatchEvent(new Event("pageshow"));
    expect(owner.mock.calls).toEqual([[true], [false], [true]]);
  });

  it("keeps playing when hidden on desktop", () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const owner = vi.fn();
    requestPlayback(owner);
    expect(owner.mock.calls).toEqual([[true]]);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(owner.mock.calls).toEqual([[true]]);
  });

  it("pauses when hidden and resumes when visible on mobile devices", async () => {
    Object.defineProperty(navigator, "userAgentData", {
      value: { mobile: true },
      configurable: true,
    });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const owner = vi.fn();
    requestPlayback(owner);
    expect(owner.mock.calls).toEqual([[true]]);

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(owner.mock.calls).toEqual([[true], [false]]);
    await flush();

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(owner.mock.calls).toEqual([[true], [false], [true]]);
  });

  it("releases the shared lock while backgrounded on mobile and starts only when visible", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query === "(pointer: coarse)" || query === "(hover: none)",
      })),
    );
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const owner = vi.fn();
    requestPlayback(owner);
    expect(owner).not.toHaveBeenCalled();

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(owner.mock.calls).toEqual([[true]]);

    let lockAcquiredByOther = false;
    void navigator.locks.request("cards.background-music.v1", {}, () => {
      lockAcquiredByOther = true;
    });
    expect(lockAcquiredByOther).toBe(false);

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(owner.mock.calls).toEqual([[true], [false]]);
    expect(lockAcquiredByOther).toBe(true);
  });

  it("detects mobile devices via userAgent fallback", async () => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Linux; Android 14; Pixel 8)",
      configurable: true,
    });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const owner = vi.fn();
    requestPlayback(owner);
    expect(owner.mock.calls).toEqual([[true]]);

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(owner.mock.calls).toEqual([[true], [false]]);
    await flush();

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(owner.mock.calls).toEqual([[true], [false], [true]]);
  });
});
