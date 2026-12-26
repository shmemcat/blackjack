import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Play } from "./Play";
import type { SavedGame } from "../lib/mockData";

const appState = vi.hoisted(() => ({
  savedGames: [] as SavedGame[],
  refreshSavedGames: vi.fn(),
  concedeSavedGame: vi.fn(),
}));

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

beforeEach(() => {
  appState.savedGames = [];
  appState.refreshSavedGames.mockReset().mockResolvedValue(undefined);
  appState.concedeSavedGame.mockReset().mockResolvedValue(undefined);
});

describe("Play page", () => {
  it("refreshes saved games and renders navigation choices", () => {
    render(
      <MemoryRouter>
        <Play />
      </MemoryRouter>,
    );

    expect(appState.refreshSavedGames).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("link", { name: /Create Game/i }).getAttribute("href"),
    ).toBe("/game/create");
    expect(
      screen.getByRole("link", { name: /Join Game/i }).getAttribute("href"),
    ).toBe("/game/join");
    expect(
      screen
        .getByRole("link", { name: /Strategy Practice/i })
        .getAttribute("href"),
    ).toBe("/table?mode=practice");
  });

  it("shows in-progress tables and confirms before conceding", () => {
    appState.savedGames = [
      {
        id: "ROOM42",
        title: "Online Table · ROOM42",
        mode: "Multiplayer · 2/4 Seats",
        progress: "Hand 3 · Your stack $1,150",
        status: "Your turn",
        multiplayer: true,
        route: "/room/ROOM42",
      },
    ];

    render(
      <MemoryRouter>
        <Play />
      </MemoryRouter>,
    );

    expect(screen.getByText("Online Table · ROOM42")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Concede" }));
    expect(appState.concedeSavedGame).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(appState.concedeSavedGame).toHaveBeenCalledWith("ROOM42");
  });
});
