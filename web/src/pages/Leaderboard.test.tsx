import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Leaderboard } from "./Leaderboard";

const fetchLeaderboard = vi.hoisted(() => vi.fn());

vi.mock("../lib/blackjackApi", () => ({
  fetchLeaderboard,
}));

beforeEach(() => {
  fetchLeaderboard.mockReset();
});

describe("Leaderboard page", () => {
  it("loads live Bankroll standings by default and Monthly/All-Time for Net Profit", async () => {
    fetchLeaderboard
      .mockResolvedValueOnce({
        category: "bankroll",
        monthly: [],
        all_time: [
          {
            rank: 1,
            username: "shmemcat",
            profile_icon: "cat",
            bankroll: 41250,
            score_label: "$41,250",
          },
        ],
      })
      .mockResolvedValueOnce({
        category: "net_profit",
        monthly: [
          {
            rank: 1,
            username: "VelvetAce",
            profile_icon: "crown",
            net_profit: 8200,
            score_label: "+$8,200",
          },
        ],
        all_time: [
          {
            rank: 1,
            username: "CardShark",
            profile_icon: "dragon",
            net_profit: 22500,
            score_label: "+$22,500",
          },
        ],
      });

    render(
      <MemoryRouter>
        <Leaderboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("shmemcat")).toBeTruthy();
      expect(screen.getByText("$41,250")).toBeTruthy();
    });
    expect(screen.getByRole("heading", { name: "Standings" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Monthly" })).toBeNull();
    expect(fetchLeaderboard).toHaveBeenCalledWith(
      "bankroll",
      expect.any(AbortSignal),
    );

    fireEvent.click(screen.getByRole("button", { name: "Net Profit" }));
    await waitFor(() => {
      expect(screen.getByText("VelvetAce")).toBeTruthy();
      expect(screen.getByText("+$8,200")).toBeTruthy();
      expect(screen.getByText("CardShark")).toBeTruthy();
      expect(screen.getByText("+$22,500")).toBeTruthy();
    });
    expect(screen.getByRole("heading", { name: "Monthly" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "All-Time" })).toBeTruthy();
  });

  it("renders sister-site Achievements column with tier footnote and reports API errors", async () => {
    fetchLeaderboard
      .mockResolvedValueOnce({
        category: "bankroll",
        monthly: [],
        all_time: [],
      })
      .mockResolvedValueOnce({
        category: "achievements",
        monthly: [],
        all_time: [
          {
            rank: 1,
            username: "CardShark",
            profile_icon: "dragon",
            achievement_count: 14,
            total_achievements: 60,
            score_label: "14 achievements",
          },
        ],
      })
      .mockRejectedValueOnce(new Error("Leaderboard service unavailable"));

    render(
      <MemoryRouter>
        <Leaderboard />
      </MemoryRouter>,
    );

    await waitFor(() => expect(fetchLeaderboard).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Achievements" }));
    await waitFor(() => {
      expect(screen.getByText("CardShark")).toBeTruthy();
      expect(screen.getByText("14 achievements")).toBeTruthy();
      expect(screen.getByText("Each earned tier counts separately.")).toBeTruthy();
    });
    expect(screen.queryByRole("heading", { name: "Monthly" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Biggest Hand" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Leaderboard service unavailable",
      );
    });
  });
});
