import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { User } from "./User";
import type { DemoUser } from "../lib/mockData";

const appState = vi.hoisted(() => ({
  user: null as DemoUser | null,
  signIn: vi.fn(),
  signOut: vi.fn(),
  deleteAccount: vi.fn(),
}));
const fetchUserStats = vi.hoisted(() => vi.fn());

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

vi.mock("../lib/blackjackApi", () => ({
  ACHIEVEMENT_UPDATED_EVENT: "blackjack:achievements-updated",
  fetchUserStats,
}));

beforeEach(() => {
  appState.user = null;
  appState.signIn.mockReset().mockResolvedValue(undefined);
  appState.signOut.mockReset().mockResolvedValue(undefined);
  appState.deleteAccount.mockReset().mockResolvedValue(undefined);
  fetchUserStats.mockReset();
});

describe("User page", () => {
  it("validates guest sign-in form and submits credentials", async () => {
    render(
      <MemoryRouter>
        <User />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    expect(screen.getByRole("alert").textContent).toContain("username");

    fireEvent.change(screen.getByLabelText("Username or Email"), {
      target: { value: "shmemcat" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    expect(screen.getByRole("alert").textContent).toContain("password");

    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "top-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => {
      expect(appState.signIn).toHaveBeenCalledWith("shmemcat", "top-secret");
    });
  });

  it("renders signed-in dashboard stats, separate tabs, and delete account modal", async () => {
    appState.user = {
      id: "12",
      name: "shmemcat",
      email: "cat@example.com",
      emailVerified: true,
      profileIcon: "cat",
      memberSince: "2026",
    };

    const summary = {
      roundsPlayed: 20,
      roundsWon: 12,
      handsPlayed: 25,
      handsWon: 14,
      handsLost: 9,
      handsPushed: 2,
      winRate: "56.0%",
      blackjacks: 3,
      doublesWon: 4,
      splitsWon: 2,
      currentStreak: 2,
      bestStreak: 6,
      bestStrategyStreak: 15,
      peakBankrollCents: 245000,
      peakBankroll: "$2,450",
      bestShoeNetCents: 65000,
      bestShoeNet: "+$650",
      strategyAccuracy: "95.0%",
      netProfitCents: 45000,
      netProfit: "+$450",
    };

    fetchUserStats.mockResolvedValue({
      allTime: summary,
      byPreset: { Solo: summary, Online: { ...summary, handsPlayed: 8 } },
      practice: {
        currentStreak: 4,
        bestStreak: 12,
        totalAnswered: 30,
        totalCorrect: 27,
        byCategory: {
          hard: { answered: 10, correct: 10 },
          soft: { answered: 10, correct: 8 },
          pairs: { answered: 10, correct: 9 },
        },
      },
      achievements: [],
      unlockedCount: 0,
      totalAchievements: 44,
    });

    render(
      <MemoryRouter>
        <User />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("$2,450")).toBeTruthy();
      expect(screen.getByText("56.0%")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Separate" }));
    fireEvent.click(screen.getByRole("button", { name: "Practice" }));
    expect(screen.getByText("12 in a row")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getByText("80%")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "confirm-pass" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(appState.deleteAccount).toHaveBeenCalledWith("confirm-pass");
    });
  });
});
