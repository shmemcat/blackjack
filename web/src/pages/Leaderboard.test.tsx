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
  it("loads and renders Monthly and All-Time leaders for Solo Classic", async () => {
    fetchLeaderboard.mockResolvedValue({
      category: "solo_classic",
      monthly: [
        {
          rank: 1,
          username: "VelvetAce",
          profile_icon: "crown",
          score_label: "$12,400",
        },
      ],
      all_time: [
        {
          rank: 1,
          username: "shmemcat",
          profile_icon: "cat",
          score_label: "$41,250",
        },
      ],
    });

    render(
      <MemoryRouter>
        <Leaderboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("VelvetAce")).toBeTruthy();
      expect(screen.getByText("$12,400")).toBeTruthy();
      expect(screen.getByText("shmemcat")).toBeTruthy();
      expect(screen.getByText("$41,250")).toBeTruthy();
    });
    expect(fetchLeaderboard).toHaveBeenCalledWith(
      "solo_classic",
      expect.any(AbortSignal),
    );
  });

  it("switches to Achievements single-column view and reports API errors", async () => {
    fetchLeaderboard
      .mockResolvedValueOnce({
        category: "solo_classic",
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
            score_label: "44 / 54",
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
      expect(screen.getByText("44 / 54")).toBeTruthy();
    });
    expect(screen.queryByRole("heading", { name: "Monthly" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Multiplayer" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Leaderboard service unavailable",
      );
    });
  });
});
