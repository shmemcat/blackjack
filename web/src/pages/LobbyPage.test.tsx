import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerRoomView } from "../lib/blackjackApi";
import { LobbyPage } from "./LobbyPage";

const appState = vi.hoisted(() => ({
  user: {
    id: "host-1",
    name: "HostAlice",
    email: "alice@example.com",
    emailVerified: true,
    profileIcon: "crown",
    memberSince: "",
  },
  sfxVolume: 0.5,
  sfxMuted: false,
  refreshSavedGames: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  fetchRoomState: vi.fn(),
  joinOnlineLobby: vi.fn(),
  sendRoomCommand: vi.fn(),
  connectBlackjackSocket: vi.fn(),
}));

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

vi.mock("../lib/soundEffects", () => ({
  playTableSound: vi.fn(),
}));

vi.mock("../lib/blackjackApi", () => ({
  BlackjackApiError: class extends Error {
    code: string;
    status: number;
    state?: ServerRoomView;
    reason?: string;
    constructor(
      message: string,
      code = "API_ERROR",
      status = 500,
      state?: ServerRoomView,
      reason?: string,
    ) {
      super(message);
      this.code = code;
      this.status = status;
      this.state = state;
      this.reason = reason;
    }
  },
  fetchRoomState: apiMocks.fetchRoomState,
  joinOnlineLobby: apiMocks.joinOnlineLobby,
  sendRoomCommand: apiMocks.sendRoomCommand,
  connectBlackjackSocket: apiMocks.connectBlackjackSocket,
}));

function makeLobbyRoom(overrides: Partial<ServerRoomView> = {}): ServerRoomView {
  return {
    id: "room-1",
    code: "AB12CD",
    mode: "online",
    roomCode: "AB12CD",
    status: "lobby",
    stage: "lobby",
    capacity: 4,
    startingBankroll: 1000,
    hostCardBack: "midnight-espresso",
    isHost: true,
    mySeatIndex: 0,
    mySeatId: "seat-0",
    spectating: false,
    closed: false,
    revision: 2,
    phase: "lobby",
    decks: 6,
    shoeRemaining: 312,
    shoeTotal: 312,
    shoeNumber: 1,
    cutCardRemaining: 68,
    needsShuffle: false,
    roundNumber: 0,
    dealer: { cards: [], holeRevealed: false },
    seats: [
      {
        id: "seat-0",
        name: "hostalice",
        displayName: "HostAlice",
        iconKey: "crown",
        isBot: false,
        connected: true,
        isMine: true,
        bankroll: 1000,
        bet: 50,
        lastBet: 50,
        betLocked: false,
        insuranceBet: 0,
        insuranceDecided: false,
        hands: [],
        activeHandIndex: 0,
        history: [],
      },
      {
        id: "seat-1",
        name: "guestbob",
        displayName: "GuestBob",
        iconKey: "cat",
        isBot: false,
        connected: true,
        isMine: false,
        bankroll: 1000,
        bet: 50,
        lastBet: 50,
        betLocked: false,
        insuranceBet: 0,
        insuranceDecided: false,
        hands: [],
        activeHandIndex: 0,
        history: [],
      },
    ],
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
    statusMessage: "Waiting in lobby",
    lastEvent: null,
    actionTokens: {
      start: "tok-start",
      close: "tok-close",
      leave: "tok-leave",
      remove_player: "tok-remove",
    },
    ...overrides,
  };
}

function createFakeSocket() {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  return {
    connected: false,
    active: false,
    handlers,
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      handlers.set(event, cb);
    }),
    emit: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    removeAllListeners: vi.fn(),
  };
}

let fakeSocket: ReturnType<typeof createFakeSocket>;

beforeEach(() => {
  fakeSocket = createFakeSocket();
  appState.refreshSavedGames.mockReset().mockResolvedValue(undefined);
  apiMocks.fetchRoomState.mockReset();
  apiMocks.joinOnlineLobby.mockReset();
  apiMocks.sendRoomCommand.mockReset();
  apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(fakeSocket);
});

afterEach(() => {
  vi.useRealTimers();
});

function renderLobby(initialState?: { room?: ServerRoomView }) {
  return render(
    <MemoryRouter
      initialEntries={[{ pathname: "/game/lobby/AB12CD", state: initialState }]}
    >
      <Routes>
        <Route path="/game/lobby/:code" element={<LobbyPage />} />
        <Route path="/play" element={<div>Play Screen</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("LobbyPage", () => {
  it("allows the host to remove a non-host human seat", async () => {
    const lobby = makeLobbyRoom();
    const afterRemove = makeLobbyRoom({
      revision: 3,
      seats: [lobby.seats[0]],
    });
    apiMocks.fetchRoomState.mockResolvedValue(lobby);
    apiMocks.sendRoomCommand.mockResolvedValue(afterRemove);

    renderLobby({ room: lobby });

    const removeBtn = await screen.findByRole("button", {
      name: "Remove GuestBob from lobby",
    });
    expect(
      screen.queryByRole("button", { name: "Remove HostAlice from lobby" }),
    ).toBeNull();

    fireEvent.click(removeBtn);

    await waitFor(() => {
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith("AB12CD", {
        action: "remove_player",
        seatId: "seat-1",
        revision: 2,
        actionToken: "tok-remove",
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("GuestBob")).toBeNull();
    });
  });

  it("shows host-removal notice when blackjack:removed fires with removed_by_host", async () => {
    const guestLobby = makeLobbyRoom({ isHost: false, mySeatIndex: 1, mySeatId: "seat-1" });
    apiMocks.fetchRoomState.mockResolvedValue(guestLobby);

    renderLobby({ room: guestLobby });

    await waitFor(() => {
      expect(fakeSocket.handlers.has("blackjack:removed")).toBe(true);
    });

    act(() => {
      fakeSocket.handlers.get("blackjack:removed")?.({
        code: "AB12CD",
        reason: "removed_by_host",
      });
    });

    expect(screen.getByRole("alert").textContent).toContain(
      "The host removed you from this lobby.",
    );
  });

  it("polls room state every 3 seconds while socket is not live", async () => {
    vi.useFakeTimers();
    const lobby = makeLobbyRoom();
    apiMocks.fetchRoomState.mockResolvedValue(lobby);

    renderLobby({ room: lobby });
    await act(async () => {
      await Promise.resolve();
    });
    const initialCalls = apiMocks.fetchRoomState.mock.calls.length;

    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });
    expect(apiMocks.fetchRoomState.mock.calls.length).toBeGreaterThan(
      initialCalls,
    );
  });

  it("clears stale lobby and halts polling when account is deleted mid-session", async () => {
    const lobby = makeLobbyRoom();
    apiMocks.fetchRoomState.mockResolvedValue(lobby);

    renderLobby({ room: lobby });

    await waitFor(() => {
      expect(fakeSocket.handlers.has("blackjack:removed")).toBe(true);
    });

    act(() => {
      fakeSocket.handlers.get("blackjack:removed")?.({
        code: "AB12CD",
        reason: "account_deleted",
      });
    });

    expect(screen.getByRole("alert").textContent).toContain(
      "This account has been deleted.",
    );
    expect(fakeSocket.disconnect).toHaveBeenCalled();
  });
});
