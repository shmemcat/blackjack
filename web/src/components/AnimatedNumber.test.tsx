import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnimatedCurrency } from "./AnimatedNumber";

describe("AnimatedCurrency", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps cents stable across every animation frame without dropping .00 mid-count", () => {
    let now = 0;
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;

    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      callbacks.delete(id);
    });

    const flushFrame = (timestamp: number) => {
      now = timestamp;
      const pending = Array.from(callbacks.values());
      callbacks.clear();
      for (const cb of pending) cb(timestamp);
    };

    const { container, rerender } = render(<AnimatedCurrency value={5127.5} />);
    const visibleText = () =>
      container.querySelector("[aria-hidden='true']")?.textContent ?? "";
    expect(visibleText()).toBe("$5,127.50");

    // Whole-dollar deduction from a .50 bankroll (e.g. doubling a $25 bet)
    rerender(<AnimatedCurrency value={5102.5} />);

    const frames: string[] = [];
    for (let t = 30; t <= 480; t += 30) {
      act(() => flushFrame(t));
      frames.push(visibleText());
    }

    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(frame).toMatch(/^\$5,1\d{2}\.50$/);
    }
    expect(visibleText()).toBe("$5,102.50");

    // Fractional change from .50 to whole dollars keeps 2 decimal places during animation, then settles cleanly
    now = 0;
    rerender(<AnimatedCurrency value={5140} />);

    act(() => flushFrame(100));
    expect(visibleText()).toMatch(/^\$5,1\d{2}\.(00|50)$/);

    act(() => flushFrame(500));
    expect(visibleText()).toBe("$5,140");
  });

  it("clamps progress to 0 when the first rAF timestamp precedes performance.now()", () => {
    let now = 100;
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;

    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      callbacks.delete(id);
    });

    const flushFrame = (timestamp: number) => {
      const pending = Array.from(callbacks.values());
      callbacks.clear();
      for (const cb of pending) cb(timestamp);
    };

    const { container, rerender } = render(<AnimatedCurrency value={0} />);
    const visibleText = () =>
      container.querySelector("[aria-hidden='true']")?.textContent ?? "";
    expect(visibleText()).toBe("$0");

    // Trigger $0 -> $1,000 transition with start = 100, then deliver frame at now = 90 (< start)
    rerender(<AnimatedCurrency value={1000} />);
    act(() => flushFrame(90));
    expect(visibleText()).toBe("$0");
    expect(visibleText()).not.toContain("−");

    act(() => flushFrame(600));
    expect(visibleText()).toBe("$1,000");
  });
});
