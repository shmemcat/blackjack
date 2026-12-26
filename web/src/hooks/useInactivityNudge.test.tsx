import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInactivityNudge } from "./useInactivityNudge";

const playTableSound = vi.hoisted(() => vi.fn());

vi.mock("../context/AppContext", () => ({
  useApp: () => ({ sfxVolume: 0.7, sfxMuted: false }),
}));

vi.mock("../lib/soundEffects", () => ({
  playTableSound,
}));

afterEach(() => {
  vi.useRealTimers();
  playTableSound.mockClear();
});

describe("useInactivityNudge", () => {
  it("plays notification SFX after 15s idle and keeps nudgeActive true for 2s", () => {
    vi.useFakeTimers();
    const view = renderHook(
      ({ active }) => useInactivityNudge(active, "turn-1"),
      { initialProps: { active: false } },
    );

    act(() => vi.advanceTimersByTime(60_000));
    expect(playTableSound).not.toHaveBeenCalled();
    expect(view.result.current.nudgeActive).toBe(false);

    view.rerender({ active: true });
    act(() => vi.advanceTimersByTime(14_999));
    expect(playTableSound).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(playTableSound).toHaveBeenCalledTimes(1);
    expect(playTableSound).toHaveBeenCalledWith("notification", 0.7, false);
    expect(view.result.current.nudgeActive).toBe(true);

    act(() => vi.advanceTimersByTime(2_000));
    expect(view.result.current.nudgeActive).toBe(false);

    // Does not repeat for the same decision
    act(() => vi.advanceTimersByTime(60_000));
    expect(playTableSound).toHaveBeenCalledTimes(1);
  });

  it("resets on user interaction or decision change and cancels when inactive", () => {
    vi.useFakeTimers();
    const view = renderHook(
      ({ active, decision }) => useInactivityNudge(active, decision),
      { initialProps: { active: true, decision: "turn-1" } },
    );

    act(() => vi.advanceTimersByTime(14_000));
    act(() => view.result.current.reset());
    act(() => vi.advanceTimersByTime(14_000));
    expect(playTableSound).not.toHaveBeenCalled();

    view.rerender({ active: true, decision: "turn-2" });
    act(() => vi.advanceTimersByTime(14_000));
    view.rerender({ active: false, decision: "turn-2" });
    act(() => vi.advanceTimersByTime(60_000));
    expect(playTableSound).not.toHaveBeenCalled();

    view.rerender({ active: true, decision: "turn-3" });
    act(() => vi.advanceTimersByTime(15_000));
    expect(playTableSound).toHaveBeenCalledTimes(1);
    expect(view.result.current.nudgeActive).toBe(true);

    view.rerender({ active: false, decision: "turn-3" });
    expect(view.result.current.nudgeActive).toBe(false);
  });
});
