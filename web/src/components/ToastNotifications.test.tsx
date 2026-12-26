import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  achievementsSeenStorageKey,
  claimAchievementToast,
  resetMemorySeenAchievements,
  type ToastMessage,
} from "../context/AppContext";
import { ToastNotifications } from "./ToastNotifications";

const toastState = vi.hoisted(() => ({
  toasts: [] as ToastMessage[],
  dismissToast: vi.fn(),
}));

vi.mock("../context/AppContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../context/AppContext")>();
  return {
    ...actual,
    useApp: () => toastState,
  };
});

beforeEach(() => {
  toastState.toasts = [];
  toastState.dismissToast.mockReset();
  resetMemorySeenAchievements();
});

describe("ToastNotifications", () => {
  it("caps visible toasts at 3 and displays +{extra} more badge", () => {
    toastState.toasts = [
      { id: "t1", title: "Toast One" },
      { id: "t2", title: "Toast Two" },
      { id: "t3", title: "Toast Three" },
      { id: "t4", title: "Toast Four" },
      { id: "t5", title: "Toast Five" },
    ];

    render(<ToastNotifications />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Toast One");
    expect(status.textContent).toContain("Toast Three");
    expect(status.textContent).not.toContain("Toast Four");
    expect(status.textContent).toContain("+2 more");
  });

  it("portals into the topmost open native <dialog open> and returns to body on close", async () => {
    toastState.toasts = [{ id: "t1", title: "Inside Dialog" }];

    const view = render(
      <>
        <ToastNotifications />
        <dialog aria-label="Settings modal" />
      </>,
    );
    const dialog = view.container.querySelector("dialog")!;
    expect(screen.getByRole("status").parentElement).toBe(document.body);

    await act(async () => {
      dialog.setAttribute("open", "");
    });
    expect(screen.getByRole("status").parentElement).toBe(dialog);

    await act(async () => {
      dialog.removeAttribute("open");
    });
    expect(screen.getByRole("status").parentElement).toBe(document.body);
  });

  it("deduplicates achievement toasts across tabs via localStorage", () => {
    expect(claimAchievementToast("user-7", "natural-21")).toBe(true);
    expect(claimAchievementToast("user-7", "natural-21")).toBe(false);

    const stored = JSON.parse(
      localStorage.getItem(achievementsSeenStorageKey("user-7")) || "[]",
    );
    expect(stored).toContain("natural-21");

    // Simulate another tab with fresh in-memory state reading shared localStorage
    resetMemorySeenAchievements();
    expect(claimAchievementToast("user-7", "natural-21")).toBe(false);
    // Different user still sees their own unlock
    expect(claimAchievementToast("user-8", "natural-21")).toBe(true);
  });
});
