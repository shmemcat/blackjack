import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "../context/ThemeContext";
import type { ServerRoomView } from "../lib/blackjackApi";
import { DEFAULT_USER_OPTIONS, type UserOptions } from "../lib/mockData";
import { TablePage } from "./TablePage";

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
  sfxMuted: false,
  pushToast: vi.fn(),
  refreshSavedGames: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  fetchRoomState: vi.fn(),
  createSoloRoom: vi.fn(),
  sendRoomCommand: vi.fn(),
  connectBlackjackSocket: vi.fn(),
}));

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

vi.mock("../lib/blackjackApi", () => ({
  ACHIEVEMENT_UPDATED_EVENT: "blackjack:achievements-updated",
  BlackjackApiError: class extends Error {
    code = "API_ERROR";
    status = 500;
  },
  fetchRoomState: apiMocks.fetchRoomState,
  createSoloRoom: apiMocks.createSoloRoom,
  sendRoomCommand: apiMocks.sendRoomCommand,
  connectBlackjackSocket: apiMocks.connectBlackjackSocket,
}));

function makeFakeSocket() {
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

function makeRoom(overrides: Partial<ServerRoomView> = {}): ServerRoomView {
  return {
    id: "room-99",
    code: "VE21AB",
    mode: "online",
    roomCode: "VE21AB",
    status: "playing",
    stage: "started",
    capacity: 2,
    startingBankroll: 1000,
    hostCardBack: "velvet-martini",
    isHost: false,
    mySeatIndex: null,
    mySeatId: null,
    spectating: true,
    closed: false,
    revision: 5,
    phase: "betting",
    decks: 6,
    shoeRemaining: 280,
    shoeTotal: 312,
    shoeNumber: 1,
    cutCardRemaining: 68,
    needsShuffle: false,
    roundNumber: 1,
    dealer: { cards: [], holeRevealed: false },
    seats: [
      {
        id: "seat-0",
        name: "host",
        displayName: "Host",
        iconKey: "crown",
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
    statusMessage: "Place your wagers",
    lastEvent: null,
    actionTokens: {},
    ...overrides,
  };
}

beforeEach(() => {
  appState.options = { ...DEFAULT_USER_OPTIONS };
  appState.pushToast.mockReset();
  appState.refreshSavedGames.mockReset().mockResolvedValue(undefined);
  apiMocks.fetchRoomState.mockReset();
  apiMocks.createSoloRoom.mockReset();
  apiMocks.sendRoomCommand.mockReset();
  apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(makeFakeSocket());
});

describe("TablePage", () => {
  it("shows spectator badge and hides betting chips and action buttons when spectating", () => {
    const spectatorRoom = makeRoom({ spectating: true });
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={spectatorRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.getByText("Watching · VE21AB")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Parlor chip denominations" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bet" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Leave Table" })).toBeTruthy();
    expect(screen.getByLabelText("Host's seat")).toBeTruthy();
    expect(screen.queryByLabelText("Your seat")).toBeNull();
  });

  it("uses neutral spectator copy on settled hands and zero-bet wagers", () => {
    const baseSeat = makeRoom().seats[0];
    const settledSpectator = makeRoom({
      spectating: true,
      phase: "settled",
      statusMessage: "Round settled",
      dealer: {
        holeRevealed: true,
        cards: [
          { id: "d1", rank: "10", suit: "clubs" },
          { id: "d2", rank: "8", suit: "hearts" },
        ],
      },
      seats: [
        {
          ...baseSeat,
          bet: 0,
          hands: [
            {
              id: "h1",
              cards: [
                { id: "p1", rank: "10", suit: "spades" },
                { id: "p2", rank: "K", suit: "diamonds" },
              ],
              wager: 50,
              status: "stood",
              isSplit: false,
              isDoubled: false,
              outcome: "win",
              net: 50,
              payout: 100,
            },
          ],
        },
      ],
    });

    const { rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={settledSpectator} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.getByText("Round settled")).toBeTruthy();
    expect(screen.queryByText(/You win/i)).toBeNull();

    const zeroBetSpectator = makeRoom({
      spectating: true,
      phase: "betting",
      revision: 6,
      seats: [{ ...baseSeat, bet: 0 }],
    });
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={zeroBetSpectator} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(screen.queryByText("Place Bet")).toBeNull();
    expect(screen.getByText("Watching")).toBeTruthy();
  });

  it("renders the standard page layout with retry when loading the table fails", async () => {
    apiMocks.fetchRoomState.mockRejectedValue(
      new Error("This table was not found."),
    );

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/NOPE99"]}>
          <Routes>
            <Route path="/room/:code" element={<TablePage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "This table was not found.",
      );
    });
    expect(
      screen.getByRole("heading", { name: "TABLE UNAVAILABLE" }),
    ).toBeTruthy();
    const retryButton = screen.getByRole("button", { name: "Try Again" });
    expect(retryButton).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to Play" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();

    fireEvent.click(retryButton);
    await waitFor(() => {
      expect(apiMocks.fetchRoomState).toHaveBeenCalledTimes(2);
    });
  });

  it("uses hostCardBack for the shoe when options.cardBackDisplay is host", () => {
    appState.options = {
      ...DEFAULT_USER_OPTIONS,
      cardBack: "midnight-espresso",
      cardBackDisplay: "host",
    };
    const room = makeRoom({
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      hostCardBack: "velvet-martini",
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route path="/room/:code" element={<TablePage serverRoom={room} />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const shoeImg = container.querySelector<HTMLImageElement>(
      ".table-shoe-stack img",
    );
    expect(shoeImg?.getAttribute("src")).toContain("velvet-martini");
  });

  it("surfaces recovery UI and stops socket when account_deleted removal fires mid-session", async () => {
    const sock = makeFakeSocket();
    apiMocks.connectBlackjackSocket.mockReturnValue(sock);
    const room = makeRoom({
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
    });

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route path="/room/:code" element={<TablePage serverRoom={room} />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(sock.handlers.has("blackjack:removed")).toBe(true);
    });

    act(() => {
      sock.handlers.get("blackjack:removed")?.({
        code: "VE21AB",
        reason: "account_deleted",
      });
    });

    expect(screen.getByRole("alert").textContent).toContain(
      "This account has been deleted.",
    );
    expect(sock.disconnect).toHaveBeenCalled();
  });

  describe("mobile Golf-sibling layout", () => {
    const originalMatchMedia = window.matchMedia;

    function mockMobileViewport(matches: boolean) {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("max-width: 768px") ? matches : false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
    }

    beforeEach(() => {
      mockMobileViewport(true);
    });

    afterEach(() => {
      window.matchMedia = originalMatchMedia;
    });

    it("uses solo layout on mobile with concise status and wager circle in hand stage", () => {
      const soloRoom = makeRoom({
        mode: "solo",
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
        phase: "betting",
      });

      const { container } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route path="/room/:code" element={<TablePage serverRoom={soloRoom} />} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      expect(
        container.querySelector(".table-arena")?.getAttribute("data-mobile-layout"),
      ).toBe("solo");
      expect(screen.getByText("Place your bet.")).toBeTruthy();
      expect(
        container.querySelector(".player-hand-stage .wager-circle"),
      ).toBeTruthy();
      expect(
        container.querySelector(".parlor-arc .wager-circle"),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: /Auto-follow/i })).toBeNull();
    });

    it("uses overview layout for 2-3 players and carousel with Auto-follow checked by default for 4-6 players", () => {
      const baseSeat = makeRoom().seats[0];
      const fourSeats = ["Emily", "Claire", "Marcus", "Luna"].map((name, i) => ({
        ...baseSeat,
        id: `seat-${i}`,
        name: name.toLowerCase(),
        displayName: name,
        isMine: i === 0,
        isBot: i > 0,
        bet: 50,
        betLocked: i > 0,
      }));

      const threePlayerRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
        phase: "betting",
        seats: fourSeats.slice(0, 3),
      });

      const { container, rerender } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={threePlayerRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      expect(
        container.querySelector(".table-arena")?.getAttribute("data-mobile-layout"),
      ).toBe("overview");
      expect(screen.queryByRole("button", { name: /Auto-follow/i })).toBeNull();

      const fourPlayerRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
        phase: "betting",
        revision: 6,
        seats: fourSeats,
      });

      rerender(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={fourPlayerRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      expect(
        container.querySelector(".table-arena")?.getAttribute("data-mobile-layout"),
      ).toBe("cycle");

      const autoFollowBtn = screen.getByRole("button", { name: "Auto-follow" });
      expect(autoFollowBtn.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByText("Your seat · 1 / 4")).toBeTruthy();

      // Peers have the chip-tray spacer so wager chips align vertically with yours
      expect(
        container.querySelectorAll(".peer-wager-stage .chip-tray-spacer").length,
      ).toBe(3);

      // Browse to next seat: pauses Auto-follow and shows Back to my seat
      fireEvent.click(screen.getByRole("button", { name: /Next seat: Claire/i }));
      expect(autoFollowBtn.getAttribute("aria-pressed")).toBe("false");
      expect(screen.getByText("Claire · 2 / 4")).toBeTruthy();

      const backBtn = screen.getByRole("button", { name: "Back to my seat" });
      fireEvent.click(backBtn);
      expect(screen.getByText("Your seat · 1 / 4")).toBeTruthy();
    });

    it("keeps only Wager subtext on active chips, removes settled subtext, and flags long amounts", () => {
      const baseSeat = makeRoom().seats[0];
      const largeBetRoom = makeRoom({
        mode: "solo",
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
        phase: "betting",
        seats: [
          {
            ...baseSeat,
            isMine: true,
            bankroll: 2000,
            bet: 1000,
            betLocked: true,
          },
        ],
      });

      const { container, unmount } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={largeBetRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      const activeAmount = container.querySelector(".wager-circle-amount");
      expect(activeAmount?.textContent).toBe("$1,000");
      expect(activeAmount?.getAttribute("data-long")).toBe("true");
      expect(container.querySelector(".wager-circle-caption")?.textContent).toBe(
        "Wager",
      );
      expect(screen.queryByText("Locked")).toBeNull();
      unmount();

      // Mount at desktop viewport to verify settled wager chip omits "3:2" / "Win" subtext
      mockMobileViewport(false);
      const blackjackWinRoom = makeRoom({
        mode: "solo",
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
        phase: "settled",
        revision: 7,
        dealer: {
          holeRevealed: true,
          cards: [
            { id: "d1", rank: "10", suit: "clubs" },
            { id: "d2", rank: "8", suit: "hearts" },
          ],
        },
        seats: [
          {
            ...baseSeat,
            isMine: true,
            bankroll: 1075,
            bet: 50,
            hands: [
              {
                id: "h1",
                cards: [
                  { id: "p1", rank: "A", suit: "spades" },
                  { id: "p2", rank: "K", suit: "diamonds" },
                ],
                wager: 50,
                status: "blackjack",
                isSplit: false,
                isDoubled: false,
                outcome: "blackjack",
                net: 75,
                payout: 125,
              },
            ],
          },
        ],
      });

      const desktopRender = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={blackjackWinRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      expect(
        desktopRender.container.querySelector(".wager-circle-amount")
          ?.textContent,
      ).toBe("+$75");
      expect(
        desktopRender.container.querySelector(".wager-circle-caption"),
      ).toBeNull();
      expect(screen.queryByText("3:2")).toBeNull();
    });
  });

  it("displays exact 50-cent insurance cost ($12.50) for a $25 wager", () => {
    const baseSeat = makeRoom().seats[0];
    const insuranceRoom = makeRoom({
      mode: "solo",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "insurance",
      dealer: {
        holeRevealed: false,
        cards: [
          { id: "d1", faceDown: true },
          { id: "d2", rank: "A", suit: "spades", faceDown: false },
        ],
      },
      seats: [
        {
          ...baseSeat,
          isMine: true,
          bankroll: 475,
          bet: 25,
          hands: [
            {
              id: "h1",
              cards: [
                { id: "p1", rank: "10", suit: "spades" },
                { id: "p2", rank: "9", suit: "diamonds" },
              ],
              wager: 25,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
    });

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={insuranceRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.getByRole("button", { name: "Insure $12.50" })).toBeTruthy();
  });

  it("sequences settled Top Up $1,000 before next_round using fresh revision and skips toast/next_round on failure", async () => {
    const baseSeat = makeRoom().seats[0];
    const brokeSettledRoom = makeRoom({
      mode: "solo",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "settled",
      revision: 10,
      actionTokens: {
        rebuy: "tok-rebuy-10",
        next_round: "tok-next-10",
      },
      dealer: {
        holeRevealed: true,
        cards: [
          { id: "d1", rank: "10", suit: "clubs" },
          { id: "d2", rank: "K", suit: "hearts" },
        ],
      },
      seats: [
        {
          ...baseSeat,
          isMine: true,
          bankroll: 0,
          bet: 500,
          lastBet: 500,
          hands: [
            {
              id: "h1",
              cards: [
                { id: "p1", rank: "10", suit: "spades" },
                { id: "p2", rank: "8", suit: "diamonds" },
              ],
              wager: 500,
              status: "stood",
              isSplit: false,
              isDoubled: false,
              outcome: "loss",
              net: -500,
              payout: 0,
            },
          ],
        },
      ],
    });

    let resolveRebuy!: (view: ServerRoomView) => void;
    const rebuyPromise = new Promise<ServerRoomView>((resolve) => {
      resolveRebuy = resolve;
    });
    const afterRebuyRoom: ServerRoomView = {
      ...brokeSettledRoom,
      revision: 11,
      actionTokens: {
        rebuy: "tok-rebuy-11",
        next_round: "tok-next-11",
      },
      seats: [{ ...brokeSettledRoom.seats[0], bankroll: 1000 }],
    };
    const afterNextRoundRoom: ServerRoomView = {
      ...afterRebuyRoom,
      revision: 12,
      phase: "betting",
      dealer: { cards: [], holeRevealed: false },
      seats: [{ ...afterRebuyRoom.seats[0], hands: [], bet: 500 }],
    };

    apiMocks.sendRoomCommand
      .mockReturnValueOnce(rebuyPromise)
      .mockResolvedValueOnce(afterNextRoundRoom);

    const { unmount } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={brokeSettledRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Top Up $1,000" }));

    // next_round must NOT fire until rebuy resolves
    expect(apiMocks.sendRoomCommand).toHaveBeenCalledTimes(1);
    expect(apiMocks.sendRoomCommand).toHaveBeenNthCalledWith(1, "VE21AB", {
      action: "rebuy",
      revision: 10,
      actionToken: "tok-rebuy-10",
      amount: 1000,
    });

    await act(async () => {
      resolveRebuy(afterRebuyRoom);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledTimes(2);
    });
    // next_round must use the updated revision & actionToken from the rebuy response
    expect(apiMocks.sendRoomCommand).toHaveBeenNthCalledWith(2, "VE21AB", {
      action: "next_round",
      revision: 11,
      actionToken: "tok-next-11",
      autoRebet: false,
    });
    expect(appState.pushToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Bankroll topped up" }),
    );
    unmount();

    // Failure case: rejected rebuy must NOT toast "Bankroll topped up" and must NOT call next_round
    appState.pushToast.mockReset();
    apiMocks.sendRoomCommand.mockReset();
    apiMocks.sendRoomCommand.mockRejectedValueOnce(new Error("Top up between hands."));

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={brokeSettledRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Top Up $1,000" }));
    await waitFor(() => {
      expect(appState.pushToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Action unavailable" }),
      );
    });
    expect(apiMocks.sendRoomCommand).toHaveBeenCalledTimes(1);
    expect(appState.pushToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Bankroll topped up" }),
    );
  });

  it("gates Game Menu Add $1,000 Chips on betting/settled phases only", () => {
    const baseSeat = makeRoom().seats[0];
    const playingLowChips = makeRoom({
      mode: "solo",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "player_turn",
      seats: [
        {
          ...baseSeat,
          isMine: true,
          bankroll: 50,
          bet: 100,
          hands: [
            {
              id: "h1",
              cards: [
                { id: "p1", rank: "10", suit: "spades" },
                { id: "p2", rank: "6", suit: "diamonds" },
              ],
              wager: 100,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
    });

    const { rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={playingLowChips} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Game Menu/i }));
    expect(screen.queryByRole("button", { name: /Add \$1,000 Chips/i })).toBeNull();

    const bettingLowChips = makeRoom({
      ...playingLowChips,
      revision: 6,
      phase: "betting",
      seats: [{ ...playingLowChips.seats[0], hands: [] }],
    });
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={bettingLowChips} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(screen.getByRole("button", { name: /Add \$1,000 Chips/i })).toBeTruthy();
  });

  it("exits cleanly when a spectating table receives blackjack:removed room_closed", async () => {
    const fakeSocket = makeFakeSocket();
    apiMocks.connectBlackjackSocket.mockReturnValue(fakeSocket);
    const spectatorRoom = makeRoom({ spectating: true });

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={spectatorRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.getByText("Watching · VE21AB")).toBeTruthy();

    const removedHandler = fakeSocket.handlers.get("blackjack:removed");
    expect(removedHandler).toBeDefined();
    act(() => {
      removedHandler?.({ code: "VE21AB", reason: "room_closed" });
    });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "This table has closed.",
      );
    });
    expect(fakeSocket.disconnect).toHaveBeenCalled();
  });
});
