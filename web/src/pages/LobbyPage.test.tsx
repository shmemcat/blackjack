import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  },
  sfxVolume: 0.5,
  sfxMuted: false,
  refreshAccount: vi.fn(),
  refreshSavedGames: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  fetchRoomState: vi.fn(),
  invalidateBlackjackSession: vi.fn(),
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
  invalidateBlackjackSession: apiMocks.invalidateBlackjackSession,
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
  appState.refreshAccount.mockReset().mockResolvedValue(undefined);
  appState.refreshSavedGames.mockReset().mockResolvedValue(undefined);
  apiMocks.fetchRoomState.mockReset();
  apiMocks.invalidateBlackjackSession.mockReset();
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

  it("clears stale lobby and shows error on NOT_SEATED timeout (undefined reason) during poll", async () => {
    vi.useFakeTimers();
    const guestLobby = makeLobbyRoom({
      isHost: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
    });
    apiMocks.fetchRoomState
      .mockResolvedValueOnce(guestLobby)
      .mockRejectedValueOnce(
        new BlackjackApiError(
          "You are not seated at this table.",
          "NOT_SEATED",
          403,
        ),
      );

    renderLobby({ room: guestLobby });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("Waiting for the host to start…")).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });

    expect(screen.queryByText("Waiting for the host to start…")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "You are no longer seated in this lobby.",
    );
    expect(fakeSocket.disconnect).toHaveBeenCalled();
    expect(appState.refreshSavedGames).toHaveBeenCalled();

    const callsAfterRemoval = apiMocks.fetchRoomState.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(6000);
      await Promise.resolve();
    });
    expect(apiMocks.fetchRoomState.mock.calls.length).toBe(callsAfterRemoval);
  });

  it("clears stale lobby and shows error on NOT_SEATED (undefined reason) from blackjack:join ack", async () => {
    const guestLobby = makeLobbyRoom({
      isHost: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
    });
    apiMocks.fetchRoomState.mockResolvedValue(guestLobby);
    fakeSocket.emit.mockImplementation(
      (event: string, _payload: unknown, ack?: (res: unknown) => void) => {
        if (event === "blackjack:join" && typeof ack === "function") {
          ack({ code: "NOT_SEATED", error: "You are not seated at this table." });
        }
      },
    );

    renderLobby({ room: guestLobby });

    await waitFor(() => {
      expect(fakeSocket.handlers.has("connect")).toBe(true);
    });

    act(() => {
      fakeSocket.handlers.get("connect")?.();
    });

    expect(screen.queryByText("Waiting for the host to start…")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "You are no longer seated in this lobby.",
    );
    expect(fakeSocket.disconnect).toHaveBeenCalled();
    expect(appState.refreshSavedGames).toHaveBeenCalled();
  });

  it("clears stale lobby and shows error when blackjack:removed fires with left from another tab", async () => {
    const guestLobby = makeLobbyRoom({
      isHost: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
    });
    apiMocks.fetchRoomState.mockResolvedValue(guestLobby);

    renderLobby({ room: guestLobby });

    await waitFor(() => {
      expect(fakeSocket.handlers.has("blackjack:removed")).toBe(true);
    });

    act(() => {
      fakeSocket.handlers.get("blackjack:removed")?.({
        code: "AB12CD",
        reason: "left",
      });
    });

    expect(screen.queryByText("Waiting for the host to start…")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "You left this lobby.",
    );
    expect(fakeSocket.disconnect).toHaveBeenCalled();
    expect(appState.refreshSavedGames).toHaveBeenCalled();
  });

  it("navigates cleanly without flashing an error when clicking Leave Lobby in the same tab", async () => {
    const guestLobby = makeLobbyRoom({
      isHost: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
    });
    apiMocks.fetchRoomState.mockResolvedValue(guestLobby);

    let resolveRefresh!: () => void;
    appState.refreshSavedGames.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    apiMocks.sendRoomCommand.mockImplementation(async () => {
      fakeSocket.handlers.get("blackjack:removed")?.({
        code: "AB12CD",
        reason: "left",
      });
      return guestLobby;
    });

    renderLobby({ room: guestLobby });

    await waitFor(() => {
      expect(fakeSocket.handlers.has("blackjack:removed")).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Leave Lobby" }));

    await waitFor(() => {
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith("AB12CD", {
        action: "leave",
        revision: 2,
        actionToken: "tok-leave",
      });
    });

    // While refreshSavedGames is still pending, no "You left this lobby." error should flash
    expect(screen.queryByRole("alert")).toBeNull();

    await act(async () => {
      resolveRefresh();
      await Promise.resolve();
    });

    expect(await screen.findByText("Play Screen")).toBeTruthy();
  });

  it("refreshes account, re-fetches lobby, and reconnects socket on signed_in removal", async () => {
    const guestLobby = makeLobbyRoom({
      isHost: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
    });
    const upgradedLobby = makeLobbyRoom({
      isHost: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
      revision: 3,
      seats: [
        guestLobby.seats[0],
        {
          ...guestLobby.seats[1],
          name: "signedinbob",
          displayName: "SignedInBob",
        },
      ],
    });
    apiMocks.fetchRoomState
      .mockResolvedValueOnce(guestLobby)
      .mockResolvedValueOnce(upgradedLobby);

    renderLobby({ room: guestLobby });

    await waitFor(() => {
      expect(fakeSocket.handlers.has("blackjack:removed")).toBe(true);
    });

    await act(async () => {
      fakeSocket.handlers.get("blackjack:removed")?.({
        code: "AB12CD",
        reason: "signed_in",
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText("SignedInBob")).toBeTruthy();
    });
    expect(apiMocks.invalidateBlackjackSession).toHaveBeenCalled();
    expect(appState.refreshAccount).toHaveBeenCalled();
    expect(fakeSocket.disconnect).toHaveBeenCalled();
    expect(fakeSocket.connect).toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("clears stale lobby with an error when signed_in re-fetch returns NOT_SEATED", async () => {
    const guestLobby = makeLobbyRoom({
      isHost: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
    });
    apiMocks.fetchRoomState
      .mockResolvedValueOnce(guestLobby)
      .mockRejectedValueOnce(
        new BlackjackApiError(
          "You are not seated at this table.",
          "NOT_SEATED",
          403,
        ),
      );

    renderLobby({ room: guestLobby });

    await waitFor(() => {
      expect(fakeSocket.handlers.has("blackjack:removed")).toBe(true);
    });

    await act(async () => {
      fakeSocket.handlers.get("blackjack:removed")?.({
        code: "AB12CD",
        reason: "signed_in",
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "You are no longer seated in this lobby.",
      );
    });
    expect(screen.queryByText("Waiting for the host to start…")).toBeNull();
    expect(fakeSocket.connect).not.toHaveBeenCalled();
    expect(appState.refreshSavedGames).toHaveBeenCalled();
  });
});
