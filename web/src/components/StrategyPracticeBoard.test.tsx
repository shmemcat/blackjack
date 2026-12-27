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
    expect(
      screen.getByRole("dialog", { name: "Basic Strategy" }),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Hard Totals" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Soft Totals" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Pairs" })).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "Basic Strategy" }),
    ).toBeNull();
    expect(document.activeElement).toBe(strategyBtn);
  });
});
