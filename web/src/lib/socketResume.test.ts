import { describe, expect, it, vi } from "vitest";
import { resumeOnWake } from "./socketResume";

function setVisibilityState(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
}

describe("resumeOnWake", () => {
  it("triggers reconnect on visibilitychange (visible), online, and persisted pageshow", () => {
    const reconnect = vi.fn();
    const refresh = vi.fn();
    setVisibilityState("visible");

    const stop = resumeOnWake(reconnect, refresh);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));

    const persistedEvent = new Event("pageshow") as PageTransitionEvent;
    Object.defineProperty(persistedEvent, "persisted", { value: true });
    window.dispatchEvent(persistedEvent);

    expect(reconnect).toHaveBeenCalledTimes(3);
    expect(refresh).not.toHaveBeenCalled();

    stop();
  });

  it("triggers refresh on focus and non-persisted pageshow while visible", () => {
    const reconnect = vi.fn();
    const refresh = vi.fn();
    setVisibilityState("visible");

    const stop = resumeOnWake(reconnect, refresh);
    window.dispatchEvent(new Event("focus"));

    const normalShow = new Event("pageshow") as PageTransitionEvent;
    Object.defineProperty(normalShow, "persisted", { value: false });
    window.dispatchEvent(normalShow);

    expect(refresh).toHaveBeenCalledTimes(2);
    expect(reconnect).not.toHaveBeenCalled();

    stop();
  });

  it("ignores wake events while hidden and removes all listeners on cleanup", () => {
    const reconnect = vi.fn();
    const refresh = vi.fn();
    setVisibilityState("hidden");

    const stop = resumeOnWake(reconnect, refresh);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    expect(reconnect).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();

    setVisibilityState("visible");
    stop();
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    expect(reconnect).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
