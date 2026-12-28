import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "../context/ThemeContext";
import { DEFAULT_USER_OPTIONS, type UserOptions } from "../lib/mockData";
import { StrategyPracticeBoard } from "./StrategyPracticeBoard";

const appState = vi.hoisted(() => ({
  user: null,
  options: {
    cardBack: "midnight-espresso",
    cardBackDisplay: "mine",
    showHandTotal: true,
    showPracticeStrategyChart: false,
    turnSoundEnabled: true,
    turnSoundChoice: "pop",
    turnSoundVolume: 0.65,
    motionOverride: false,
  } as UserOptions,
  sfxVolume: 0.7,
  sfxMuted: true,
  pushToast: vi.fn(),
}));

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

vi.mock("../lib/blackjackApi", () => ({
  ACHIEVEMENT_UPDATED_EVENT: "blackjack:achievements-updated",
  fetchUserStats: vi.fn(),
  recordServerPracticeAnswer: vi.fn(),
}));

beforeEach(() => {
  appState.options = { ...DEFAULT_USER_OPTIONS };
  appState.pushToast.mockReset();
});

describe("StrategyPracticeBoard", () => {
  it("hides the Basic Strategy button by default and shows only the menu button", () => {
    render(
      <ThemeProvider>
        <MemoryRouter>
          <StrategyPracticeBoard />
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "Basic strategy tables" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Practice menu and stats" }),
    ).toBeTruthy();
  });

  it("shows the Basic Strategy button to the left of the menu button when enabled", () => {
    appState.options = {
      ...DEFAULT_USER_OPTIONS,
      showPracticeStrategyChart: true,
    };

    render(
      <ThemeProvider>
        <MemoryRouter>
          <StrategyPracticeBoard />
        </MemoryRouter>
      </ThemeProvider>,
    );

    const strategyBtn = screen.getByRole("button", {
      name: "Basic strategy tables",
    });
    const menuBtn = screen.getByRole("button", {
      name: "Practice menu and stats",
    });

    // Verify strategy button sits immediately to the left of the hamburger menu button
    expect(strategyBtn.nextElementSibling).toBe(menuBtn);

    fireEvent.click(strategyBtn);
    const dialog = screen.getByRole("dialog", { name: "Basic Strategy" });
    expect(dialog).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Hard Totals" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Soft Totals" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Pairs" })).toBeTruthy();

    // Verify strategy table rows are listed from small to big
    const getRowHands = () =>
      Array.from(dialog.querySelectorAll("tbody th")).map(
        (th) => th.textContent,
      );

    fireEvent.click(screen.getByRole("tab", { name: "Hard Totals" }));
    expect(getRowHands()).toEqual([
      "8 or less",
      "9",
      "10",
      "11",
      "12",
      "13–14",
      "15",
      "16",
      "17",
      "18+",
    ]);

    fireEvent.click(screen.getByRole("tab", { name: "Soft Totals" }));
    expect(getRowHands()).toEqual([
      "A,2–A,3",
      "A,4–A,5",
      "A,6",
      "A,7",
      "A,8",
      "A,9",
    ]);

    fireEvent.click(screen.getByRole("tab", { name: "Pairs" }));
    expect(getRowHands()).toEqual([
      "2,2–3,3",
      "4,4",
      "5,5",
      "6,6",
      "7,7",
      "8,8",
      "9,9",
      "10,10",
      "A,A",
    ]);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "Basic Strategy" }),
    ).toBeNull();
    expect(document.activeElement).toBe(strategyBtn);
  });

  it("does not hijack Enter or Space shortcuts when a button has focus during feedback", () => {
    render(
      <ThemeProvider>
        <MemoryRouter>
          <StrategyPracticeBoard />
        </MemoryRouter>
      </ThemeProvider>,
    );

    // Answer the current scenario so feedback appears (or trigger wrong/correct)
    fireEvent.click(screen.getByRole("button", { name: "Double" }));
    const feedbackEl = screen.getByRole("status");
    const feedbackBefore = feedbackEl.textContent;
    expect(feedbackBefore).not.toBe("Choose the optimal play");

    const menuBtn = screen.getByRole("button", {
      name: "Practice menu and stats",
    });
    menuBtn.focus();

    // Enter / Space dispatched from focused button must NOT hijack into dealNextScenario()
    fireEvent.keyDown(menuBtn, { key: "Enter" });
    fireEvent.keyDown(menuBtn, { key: " " });
    expect(screen.getByRole("status").textContent).toBe(feedbackBefore);
  });
});
