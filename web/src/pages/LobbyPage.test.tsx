import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BlackjackApiError, type ServerRoomView } from "../lib/blackjackApi";
import { LobbyPage } from "./LobbyPage";

const appState = vi.hoisted(() => ({
  user: {
    id: "host-1",
    name: "HostAlice",
    email: "alice@example.com",
    emailVerified: true,
    profileIcon: "crown",
    memberSince: "",
  } as {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    profileIcon: string;
    memberSince: string;
  } | null,
  authLoading: false,
  setWalletFromServer: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  joinOnlineLobby: vi.fn(),
}));

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

vi.mock("../lib/blackjackApi", () => ({
  BlackjackApiError: class extends Error {
    code: string;
    status: number;
    constructor(message: string, code = "API_ERROR", status = 500) {
      super(message);
      this.code = code;
      this.status = status;
    }
  },
  joinOnlineLobby: apiMocks.joinOnlineLobby,
}));

function makeRoom(overrides: Partial<ServerRoomView> = {}): ServerRoomView {
  return {
    id: "online-AB12CD",
    code: "AB12CD",
    mode: "online",
    roomCode: "AB12CD",
    status: "playing",
    stage: "started",
    capacity: 6,
    openSeats: 4,
    startingBankroll: 5000,
    hostCardBack: "midnight-espresso",
    isHost: false,
    mySeatIndex: 1,
    mySeatId: "seat-1",
    spectating: false,
    closed: false,
    revision: 2,
    phase: "betting",
    decks: 6,
    shoeRemaining: 312,
    shoeTotal: 312,
    shoeNumber: 1,
    cutCardRemaining: 68,
    needsShuffle: false,
    roundNumber: 0,
    dealer: { cards: [], holeRevealed: false },
    seats: [],
    activeSeatIndex: 0,
    dealingStep: 0,
    dealQueueLength: 0,
    history: [],
    strategyStats: {
      decisions: 0,
      optimal: 0,
      currentStreak: 0,
      bestStreak: 0,
      lastFeedback: null,
    },
    statusMessage: "Place your wager",
    lastEvent: null,
    actionTokens: {},
    ...overrides,
  };
}

beforeEach(() => {
  appState.user = {
    id: "host-1",
    name: "HostAlice",
    email: "alice@example.com",
    emailVerified: true,
    profileIcon: "crown",
    memberSince: "",
  };
  appState.authLoading = false;
  apiMocks.joinOnlineLobby.mockReset();
  appState.setWalletFromServer.mockReset();
});

describe("LobbyPage (legacy redirect to drop-in table)", () => {
  it("drops straight into /room/:code on mount without a waiting lobby", async () => {
    apiMocks.joinOnlineLobby.mockResolvedValueOnce(makeRoom());

    render(
      <MemoryRouter initialEntries={["/game/lobby/ab12cd"]}>
        <Routes>
          <Route path="/game/lobby/:code" element={<LobbyPage />} />
          <Route path="/room/:code" element={<div>LIVE ROOM AB12CD</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("LIVE ROOM AB12CD")).toBeTruthy();
    });
    expect(apiMocks.joinOnlineLobby).toHaveBeenCalledWith("AB12CD", undefined);
  });

  it("shows a recovery message when the table is closed or host-banned", async () => {
    apiMocks.joinOnlineLobby.mockRejectedValueOnce(
      new BlackjackApiError("This table is closed.", "LOBBY_CLOSED", 409),
    );

    render(
      <MemoryRouter initialEntries={["/game/lobby/AB12CD"]}>
        <Routes>
          <Route path="/game/lobby/:code" element={<LobbyPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("This table is closed.");
    });
    expect(screen.getByRole("button", { name: "Try Again" })).toBeTruthy();
  });

  it("waits until authLoading finishes before calling joinOnlineLobby to avoid duplicate POSTs", async () => {
    appState.user = null;
    appState.authLoading = true;
    apiMocks.joinOnlineLobby.mockResolvedValueOnce(makeRoom());

    const { rerender } = render(
      <MemoryRouter initialEntries={["/game/lobby/AB12CD"]}>
        <Routes>
          <Route path="/game/lobby/:code" element={<LobbyPage />} />
          <Route path="/room/:code" element={<div>LIVE ROOM AB12CD</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(apiMocks.joinOnlineLobby).not.toHaveBeenCalled();

    appState.user = {
      id: "host-1",
      name: "HostAlice",
      email: "alice@example.com",
      emailVerified: true,
      profileIcon: "crown",
      memberSince: "",
    };
    appState.authLoading = false;

    rerender(
      <MemoryRouter initialEntries={["/game/lobby/AB12CD"]}>
        <Routes>
          <Route path="/game/lobby/:code" element={<LobbyPage />} />
          <Route path="/room/:code" element={<div>LIVE ROOM AB12CD</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("LIVE ROOM AB12CD")).toBeTruthy();
    });
    expect(apiMocks.joinOnlineLobby).toHaveBeenCalledTimes(1);
    expect(apiMocks.joinOnlineLobby).toHaveBeenCalledWith("AB12CD", undefined);
  });
});
