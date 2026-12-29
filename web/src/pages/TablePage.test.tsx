import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Navbar } from "../components/Navbar";
import type { NavigationGuard } from "../context/AppContext";
import { ThemeProvider } from "../context/ThemeContext";
import {
  BlackjackApiError,
  type ServerRoomView,
} from "../lib/blackjackApi";
import { writeStoredGuestName } from "../lib/lobbyStore";
import { DEFAULT_USER_OPTIONS, type UserOptions } from "../lib/mockData";
import { TablePage } from "./TablePage";

const appState = vi.hoisted(() => {
  let activeNavigationGuard: NavigationGuard | null = null;
  return {
    user: null as {
      id: string;
      name: string;
      email: string;
      emailVerified: boolean;
      profileIcon: string;
      memberSince: string;
    } | null,
    wallet: null as {
      balance: number;
      balanceCents: number;
      isGuest: boolean;
      dailyAvailable: boolean;
      dailyAmount: number;
      lastDailyClaimDate: string | null;
    } | null,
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
    musicVolume: 0.25,
    musicMuted: false,
    setSfxVolume: vi.fn(),
    toggleSfxMuted: vi.fn(),
    setMusicVolume: vi.fn(),
    toggleMusicMuted: vi.fn(),
    pushToast: vi.fn(),
    refreshWallet: vi.fn(),
    setWalletFromServer: vi.fn(),
    claimDaily: vi.fn(),
    registerNavigationGuard: vi.fn((guard: NavigationGuard | null) => {
      activeNavigationGuard = guard;
      return () => {
        if (activeNavigationGuard === guard) {
          activeNavigationGuard = null;
        }
      };
    }),
    requestGuardedNavigation: vi.fn((destination: string) => {
      if (!activeNavigationGuard) return true;
      return activeNavigationGuard(destination);
    }),
    resetNavigationGuard: () => {
      activeNavigationGuard = null;
    },
  };
});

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
  appState.user = null;
  appState.wallet = null;
  appState.options = { ...DEFAULT_USER_OPTIONS };
  appState.pushToast.mockReset();
  appState.refreshWallet.mockReset().mockResolvedValue(undefined);
  appState.setWalletFromServer.mockReset();
  appState.claimDaily.mockReset().mockResolvedValue(null);
  appState.resetNavigationGuard();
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

    expect(screen.getByText("Watching")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Copy invite link for room VE21AB/i })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Parlor chip denominations" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bet" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Leave Table" })).toBeTruthy();
    expect(screen.getByLabelText("Host's seat")).toBeTruthy();
    expect(screen.queryByLabelText("Your seat")).toBeNull();
  });

  it("copies the full online lobby invite link from both the table badge and menu", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    try {
      const onlineRoom = makeRoom({
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
      });
      render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={onlineRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
      const expectedUrl = `${window.location.origin}${basePath}/game/lobby/VE21AB`;

      fireEvent.click(
        screen.getByRole("button", { name: "Copy invite link for room VE21AB" }),
      );
      expect(writeText).toHaveBeenCalledWith(expectedUrl);
      expect(appState.pushToast).toHaveBeenCalledWith({
        title: "Room VE21AB link copied",
        message: "Share this link so friends can drop into an open seat anytime.",
        icon: "copy",
      });

      writeText.mockClear();
      appState.pushToast.mockClear();

      fireEvent.click(
        screen.getByRole("button", { name: "Game menu and table info" }),
      );
      const copyButtons = screen.getAllByRole("button", {
        name: "Copy invite link for room VE21AB",
      });
      expect(copyButtons).toHaveLength(2);
      fireEvent.click(copyButtons[1]);
      expect(writeText).toHaveBeenCalledWith(expectedUrl);
      expect(appState.pushToast).toHaveBeenCalledWith({
        title: "Room VE21AB link copied",
        message: "Share this link so friends can drop into an open seat anytime.",
        icon: "copy",
      });
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it("uses neutral spectator copy on settled hands and zero-bet wagers", () => {
    const baseSeat = makeRoom().seats[0];
    const settledSpectator = makeRoom({
      spectating: true,
      phase: "settled",
      statusMessage: "You win +$50",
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

    expect(screen.getByText("Round complete")).toBeTruthy();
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
    expect(screen.getAllByText("Watching").length).toBeGreaterThanOrEqual(2);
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

    it("uses solo layout on mobile with empty phase hint and wager circle in hand stage", () => {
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
      expect(
        container.querySelector(".phase-hint")?.getAttribute("data-open"),
      ).toBe("false");
      expect(container.querySelector(".phase-hint")?.textContent).toBe("");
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

  it("offers Daily $1,000 when a signed-in player busts with daily available, or Watch Table when daily is spent", async () => {
    const baseSeat = makeRoom().seats[0];
    appState.user = {
      id: "1",
      name: "Alice",
      email: "alice@example.com",
      emailVerified: true,
      profileIcon: "crown",
      memberSince: "",
    };
    appState.wallet = {
      balance: 0,
      balanceCents: 0,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    const brokeSettledRoom = makeRoom({
      mode: "solo",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "settled",
      revision: 10,
      actionTokens: {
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

    const afterDailyRoom: ServerRoomView = {
      ...brokeSettledRoom,
      revision: 11,
      actionTokens: { next_round: "tok-next-11" },
      seats: [{ ...brokeSettledRoom.seats[0], bankroll: 1000, lastBet: 50 }],
    };
    const afterNextRoundRoom: ServerRoomView = {
      ...afterDailyRoom,
      revision: 12,
      phase: "betting",
      dealer: { cards: [], holeRevealed: false },
      seats: [{ ...afterDailyRoom.seats[0], hands: [], bet: 50 }],
    };

    appState.claimDaily.mockResolvedValueOnce({
      wallet: {
        balance: 1000,
        balanceCents: 100000,
        isGuest: false,
        dailyAvailable: false,
        dailyAmount: 1000,
        lastDailyClaimDate: "2026-12-27",
      },
      room: afterDailyRoom,
    });
    apiMocks.sendRoomCommand.mockResolvedValueOnce(afterNextRoundRoom);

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

    expect(screen.queryByRole("button", { name: "Top Up $1,000" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Daily $1,000" }));

    await waitFor(() => {
      expect(appState.claimDaily).toHaveBeenCalledWith("VE21AB");
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith("VE21AB", {
        action: "next_round",
        revision: 11,
        actionToken: "tok-next-11",
        autoRebet: false,
      });
    });
    unmount();

    // Online broke with daily already claimed -> shows Watch Table + Leave Table
    appState.wallet = {
      balance: 0,
      balanceCents: 0,
      isGuest: false,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: "2026-12-27",
    };
    apiMocks.sendRoomCommand.mockReset();
    const brokeOnlineRoom = makeRoom({
      ...brokeSettledRoom,
      mode: "online",
      seats: [
        brokeSettledRoom.seats[0],
        { ...baseSeat, id: "seat-1", displayName: "Bob", isMine: false, bankroll: 4000 },
      ],
    });
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={brokeOnlineRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.queryByRole("button", { name: "Daily $1,000" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Watch Table" }));
    expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith(
      "VE21AB",
      expect.objectContaining({ action: "watch_table" }),
    );
  });

  it("does not send next_round when claiming Daily $1,000 after being moved to spectator or leaving settled phase", async () => {
    const baseSeat = makeRoom().seats[0];
    const fundedWallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: false,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: "2026-12-28",
    };

    const resetUserAndWallet = () => {
      appState.user = {
        id: "2",
        name: "Bob",
        email: "bob@example.com",
        emailVerified: true,
        profileIcon: "crown",
        memberSince: "",
      };
      appState.wallet = {
        balance: 0,
        balanceCents: 0,
        isGuest: false,
        dailyAvailable: true,
        dailyAmount: 1000,
        lastDailyClaimDate: null,
      };
    };

    const playerASeat = {
      ...baseSeat,
      id: "seat-0",
      name: "alice",
      displayName: "Alice",
      isMine: false,
      bankroll: 1000,
      bet: 50,
      lastBet: 50,
    };
    const brokePlayerBSeat = {
      ...baseSeat,
      id: "seat-1",
      name: "bob",
      displayName: "Bob",
      isMine: true,
      bankroll: 0,
      bet: 500,
      lastBet: 500,
      hands: [
        {
          id: "h1",
          cards: [
            { id: "p1", rank: "10" as const, suit: "spades" as const },
            { id: "p2", rank: "8" as const, suit: "diamonds" as const },
          ],
          wager: 500,
          status: "stood" as const,
          isSplit: false,
          isDoubled: false,
          outcome: "loss" as const,
          net: -500,
          payout: 0,
        },
      ],
    };

    const brokeOnlineSettled = makeRoom({
      mode: "online",
      spectating: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
      phase: "settled",
      revision: 10,
      openSeats: 1,
      actionTokens: { next_round: "tok-next-10" },
      dealer: {
        holeRevealed: true,
        cards: [
          { id: "d1", rank: "10", suit: "clubs" },
          { id: "d2", rank: "K", suit: "hearts" },
        ],
      },
      seats: [playerASeat, brokePlayerBSeat],
    });

    // Case 1: Player B was pruned to spectator and Round 2 started dealing while /wallet/daily was in flight
    resetUserAndWallet();
    const sock1 = makeFakeSocket();
    apiMocks.connectBlackjackSocket.mockReturnValue(sock1);
    const prunedSpectatorRoom = makeRoom({
      ...brokeOnlineSettled,
      revision: 11,
      spectating: true,
      mySeatIndex: null,
      mySeatId: null,
      phase: "dealing",
      openSeats: 1,
      wallet: fundedWallet,
      actionTokens: { take_seat: "tok-take-11" },
      dealer: { cards: [], holeRevealed: false },
      seats: [{ ...playerASeat, betLocked: true, hands: [] }],
    });
    appState.claimDaily.mockResolvedValueOnce({
      wallet: fundedWallet,
      room: prunedSpectatorRoom,
    });

    const firstRender = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={brokeOnlineSettled} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Daily $1,000" }));
    await waitFor(() => {
      expect(appState.claimDaily).toHaveBeenCalledWith("VE21AB");
      expect(screen.getByText("Watching")).toBeTruthy();
    });
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "TABLE UNAVAILABLE" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sock1.disconnect).not.toHaveBeenCalled();
    firstRender.unmount();

    // Case 2: Room transitioned out of settled to betting while /wallet/daily was in flight
    resetUserAndWallet();
    appState.claimDaily.mockReset();
    apiMocks.sendRoomCommand.mockReset();
    const sock2 = makeFakeSocket();
    apiMocks.connectBlackjackSocket.mockReturnValue(sock2);
    const bettingAfterClaimRoom = makeRoom({
      ...brokeOnlineSettled,
      revision: 11,
      spectating: false,
      mySeatIndex: 1,
      mySeatId: "seat-1",
      phase: "betting",
      wallet: fundedWallet,
      actionTokens: { lock_bet: "tok-lock-11" },
      dealer: { cards: [], holeRevealed: false },
      seats: [
        playerASeat,
        { ...brokePlayerBSeat, bankroll: 1000, bet: 50, lastBet: 50, hands: [] },
      ],
    });
    appState.claimDaily.mockResolvedValueOnce({
      wallet: fundedWallet,
      room: bettingAfterClaimRoom,
    });

    const secondRender = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={brokeOnlineSettled} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Daily $1,000" }));
    await waitFor(() => {
      expect(appState.claimDaily).toHaveBeenCalledWith("VE21AB");
      expect(screen.getByRole("button", { name: "Bet" })).toBeTruthy();
    });
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();
    expect(appState.pushToast).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "TABLE UNAVAILABLE" })).toBeNull();
    secondRender.unmount();

    // Case 3: Newer socket blackjack:state moves player to spectator before /wallet/daily resolves with an older settled snapshot
    resetUserAndWallet();
    appState.claimDaily.mockReset();
    apiMocks.sendRoomCommand.mockReset();
    const sock3 = makeFakeSocket();
    apiMocks.connectBlackjackSocket.mockReturnValue(sock3);
    let resolveClaim!: (value: { wallet: typeof fundedWallet; room: ServerRoomView }) => void;
    appState.claimDaily.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveClaim = resolve;
        }),
    );

    const thirdRender = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={brokeOnlineSettled} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(sock3.handlers.has("blackjack:state")).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Daily $1,000" }));
    await waitFor(() => {
      expect(appState.claimDaily).toHaveBeenCalledWith("VE21AB");
    });

    act(() => {
      sock3.handlers.get("blackjack:state")?.({
        ...prunedSpectatorRoom,
        revision: 12,
      });
    });

    await act(async () => {
      resolveClaim({
        wallet: fundedWallet,
        room: {
          ...brokeOnlineSettled,
          revision: 11,
          seats: [
            playerASeat,
            { ...brokePlayerBSeat, bankroll: 1000, lastBet: 50 },
          ],
        },
      });
      await Promise.resolve();
    });

    expect(screen.getByText("Watching")).toBeTruthy();
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "TABLE UNAVAILABLE" })).toBeNull();
    expect(sock3.disconnect).not.toHaveBeenCalled();
    thirdRender.unmount();
  });

  it("never shows infinite Add $1,000 Chips in Game Menu regardless of bankroll", () => {
    const baseSeat = makeRoom().seats[0];
    const bettingLowChips = makeRoom({
      mode: "solo",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "betting",
      seats: [
        {
          ...baseSeat,
          isMine: true,
          bankroll: 50,
          bet: 50,
          hands: [],
        },
      ],
    });

    render(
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

    fireEvent.click(screen.getByRole("button", { name: /Game Menu/i }));
    expect(screen.queryByRole("button", { name: /Add \$1,000 Chips/i })).toBeNull();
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

    expect(screen.getByText("Watching")).toBeTruthy();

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

  it("shows matching score and money pills for both player and peers at settlement", () => {
    const baseSeat = makeRoom().seats[0];
    const settledRoom = makeRoom({
      mode: "online",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "settled",
      dealer: {
        holeRevealed: true,
        cards: [
          { id: "d1", rank: "10", suit: "clubs" },
          { id: "d2", rank: "9", suit: "hearts" },
        ],
      },
      seats: [
        {
          ...baseSeat,
          id: "seat-0",
          name: "emily",
          displayName: "Emily",
          isMine: true,
          bankroll: 1037.5,
          bet: 25,
          hands: [
            {
              id: "h-bj",
              cards: [
                { id: "p1", rank: "A", suit: "spades" },
                { id: "p2", rank: "K", suit: "diamonds" },
              ],
              wager: 25,
              status: "blackjack",
              isSplit: false,
              isDoubled: false,
              outcome: "blackjack",
              net: 37.5,
              payout: 62.5,
            },
            {
              id: "h-push",
              cards: [
                { id: "p3", rank: "10", suit: "hearts" },
                { id: "p4", rank: "9", suit: "spades" },
              ],
              wager: 25,
              status: "stood",
              isSplit: true,
              isDoubled: false,
              outcome: "push",
              net: 0,
              payout: 25,
            },
          ],
        },
        {
          ...baseSeat,
          id: "seat-1",
          name: "claire",
          displayName: "Claire",
          isBot: true,
          bankroll: 1037.5,
          bet: 25,
          hands: [
            {
              id: "peer-bj",
              cards: [
                { id: "c1", rank: "A", suit: "hearts" },
                { id: "c2", rank: "Q", suit: "clubs" },
              ],
              wager: 25,
              status: "blackjack",
              isSplit: false,
              isDoubled: false,
              outcome: "blackjack",
              net: 37.5,
              payout: 62.5,
            },
          ],
        },
        {
          ...baseSeat,
          id: "seat-2",
          name: "marcus",
          displayName: "Marcus",
          isBot: true,
          bankroll: 1000,
          bet: 25,
          hands: [
            {
              id: "peer-push",
              cards: [
                { id: "m1", rank: "10", suit: "diamonds" },
                { id: "m2", rank: "9", suit: "clubs" },
              ],
              wager: 25,
              status: "stood",
              isSplit: false,
              isDoubled: false,
              outcome: "push",
              net: 0,
              payout: 25,
            },
          ],
        },
      ],
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={settledRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const playerPillGroups = Array.from(
      container.querySelectorAll(".player-zone .hand-meta-row"),
    ).map((row) =>
      Array.from(row.querySelectorAll(".score-pill")).map(
        (el) => el.textContent,
      ),
    );
    expect(playerPillGroups).toEqual([
      ["21!", "+$37.50"],
      ["19", "$0"],
    ]);

    const peerPillGroups = Array.from(
      container.querySelectorAll(".peer-seat-slot .hand-meta-row"),
    ).map((row) =>
      Array.from(row.querySelectorAll(".score-pill")).map(
        (el) => el.textContent,
      ),
    );
    expect(peerPillGroups).toEqual([
      ["21!", "+$37.50"],
      ["19", "$0"],
    ]);
  });

  it("renders separate score and 2× pills for doubled and split peer hands just like the player", () => {
    const baseSeat = makeRoom().seats[0];
    const playingRoom = makeRoom({
      mode: "online",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "player_turn",
      activeSeatIndex: 2,
      dealer: {
        holeRevealed: false,
        cards: [
          { id: "d1", faceDown: true },
          { id: "d2", rank: "6", suit: "hearts", faceDown: false },
        ],
      },
      seats: [
        {
          ...baseSeat,
          id: "seat-0",
          name: "emily",
          displayName: "Emily",
          isMine: true,
          hands: [
            {
              id: "h-player-dbl",
              cards: [
                { id: "p1", rank: "6", suit: "spades" },
                { id: "p2", rank: "5", suit: "diamonds" },
                { id: "p3", rank: "6", suit: "clubs" },
              ],
              wager: 100,
              status: "stood",
              isSplit: false,
              isDoubled: true,
            },
          ],
        },
        {
          ...baseSeat,
          id: "seat-1",
          name: "claire",
          displayName: "Claire",
          isBot: true,
          hands: [
            {
              id: "h-peer-dbl",
              cards: [
                { id: "c1", rank: "7", suit: "hearts" },
                { id: "c2", rank: "4", suit: "clubs" },
                { id: "c3", rank: "6", suit: "spades" },
              ],
              wager: 100,
              status: "stood",
              isSplit: false,
              isDoubled: true,
            },
          ],
        },
        {
          ...baseSeat,
          id: "seat-2",
          name: "marcus",
          displayName: "Marcus",
          isBot: true,
          activeHandIndex: 1,
          hands: [
            {
              id: "h-peer-split-1",
              cards: [
                { id: "m1", rank: "8", suit: "diamonds" },
                { id: "m2", rank: "3", suit: "clubs" },
                { id: "m3", rank: "9", suit: "hearts" },
              ],
              wager: 100,
              status: "stood",
              isSplit: true,
              isDoubled: true,
            },
            {
              id: "h-peer-split-2",
              cards: [
                { id: "m4", rank: "8", suit: "spades" },
                { id: "m5", rank: "10", suit: "diamonds" },
              ],
              wager: 50,
              status: "active",
              isSplit: true,
              isDoubled: false,
            },
          ],
        },
      ],
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={playingRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const playerPillGroups = Array.from(
      container.querySelectorAll(".player-zone .hand-meta-row"),
    ).map((row) =>
      Array.from(row.querySelectorAll(".score-pill")).map(
        (el) => el.textContent,
      ),
    );
    expect(playerPillGroups).toEqual([["17", "2×"]]);

    const peerPillGroups = Array.from(
      container.querySelectorAll(".peer-seat-slot .hand-meta-row"),
    ).map((row) =>
      Array.from(row.querySelectorAll(".score-pill")).map(
        (el) => el.textContent,
      ),
    );
    expect(peerPillGroups).toEqual([
      ["17", "2×"],
      ["20", "2×"],
      ["18"],
    ]);

    const activePeerScorePill = container.querySelector(
      ".peer-seat-slot[data-peer-slot='1'] .peer-split-hand:last-child .peer-score-pill",
    );
    expect(activePeerScorePill?.className).toContain("score-pill-active");
  });

  it("highlights natural blackjack score pills in gold for both player and peers during play", () => {
    const baseSeat = makeRoom().seats[0];
    const blackjackInPlayRoom = makeRoom({
      mode: "online",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "player_turn",
      activeSeatIndex: 2,
      dealer: {
        holeRevealed: false,
        cards: [
          { id: "d1", faceDown: true },
          { id: "d2", rank: "8", suit: "clubs", faceDown: false },
        ],
      },
      seats: [
        {
          ...baseSeat,
          id: "seat-0",
          name: "emily",
          displayName: "Emily",
          isMine: true,
          hands: [
            {
              id: "h-player-bj",
              cards: [
                { id: "p1", rank: "A", suit: "spades" },
                { id: "p2", rank: "J", suit: "hearts" },
              ],
              wager: 50,
              status: "blackjack",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
        {
          ...baseSeat,
          id: "seat-1",
          name: "claire",
          displayName: "Claire",
          isBot: true,
          hands: [
            {
              id: "h-peer-bj",
              cards: [
                { id: "c1", rank: "A", suit: "diamonds" },
                { id: "c2", rank: "K", suit: "clubs" },
              ],
              wager: 50,
              status: "blackjack",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
        {
          ...baseSeat,
          id: "seat-2",
          name: "marcus",
          displayName: "Marcus",
          isBot: true,
          hands: [
            {
              id: "h-peer-active",
              cards: [
                { id: "m1", rank: "10", suit: "hearts" },
                { id: "m2", rank: "6", suit: "spades" },
              ],
              wager: 50,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={blackjackInPlayRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const playerScorePill = container.querySelector(".player-score-pill");
    expect(playerScorePill?.textContent).toBe("21!");
    expect(playerScorePill?.className).toContain("score-pill-gold");

    const peerBjPill = container.querySelector(
      ".peer-seat-slot[data-peer-slot='0'] .peer-score-pill",
    );
    expect(peerBjPill?.textContent).toBe("21!");
    expect(peerBjPill?.className).toContain("score-pill-gold");
  });

  it("omits 'Soft' on settled/stood hands and shows only money pills on settled compact split peers", () => {
    const baseSeat = makeRoom().seats[0];
    const settledSoftAndSplitRoom = makeRoom({
      mode: "online",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "settled",
      dealer: {
        holeRevealed: true,
        cards: [
          { id: "d1", rank: "A", suit: "spades" },
          { id: "d2", rank: "7", suit: "hearts" },
        ],
      },
      seats: [
        {
          ...baseSeat,
          id: "seat-0",
          name: "emily",
          displayName: "Emily",
          isMine: true,
          hands: [
            {
              id: "h-player-soft",
              cards: [
                { id: "p1", rank: "A", suit: "diamonds" },
                { id: "p2", rank: "8", suit: "clubs" },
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
        {
          ...baseSeat,
          id: "seat-1",
          name: "nora",
          displayName: "Nora",
          isBot: true,
          hands: [
            {
              id: "h-peer-split-1",
              cards: [
                { id: "n1", rank: "A", suit: "diamonds" },
                { id: "n2", rank: "8", suit: "diamonds" },
              ],
              wager: 50,
              status: "stood",
              isSplit: true,
              isDoubled: false,
              outcome: "win",
              net: 50,
              payout: 100,
            },
            {
              id: "h-peer-split-2",
              cards: [
                { id: "n3", rank: "A", suit: "spades" },
                { id: "n4", rank: "8", suit: "spades" },
              ],
              wager: 50,
              status: "stood",
              isSplit: true,
              isDoubled: false,
              outcome: "win",
              net: 50,
              payout: 100,
            },
          ],
        },
      ],
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={settledSoftAndSplitRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(container.querySelector(".dealer-score-pill")?.textContent).toBe("18");

    const playerPills = Array.from(
      container.querySelectorAll(".player-zone .hand-meta-row .score-pill"),
    ).map((el) => el.textContent);
    expect(playerPills).toEqual(["19", "+$50"]);

    const peerOpenPills = Array.from(
      container.querySelectorAll(".peer-seat-slot .hand-meta-row"),
    ).map((row) =>
      Array.from(row.querySelectorAll(".score-pill"))
        .filter((el) => el.getAttribute("data-open") !== "false")
        .map((el) => el.textContent),
    );
    expect(peerOpenPills).toEqual([["+$50"], ["+$50"]]);
  });

  it("keeps 2× pills at settlement and shows separate insurance pills across insurance states", () => {
    const baseSeat = makeRoom().seats[0];

    const insurancePendingRoom = makeRoom({
      mode: "online",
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
          id: "seat-0",
          name: "emily",
          displayName: "Emily",
          isMine: true,
          insuranceBet: 25,
          insuranceDecided: true,
          hands: [
            {
              id: "h-ins-0",
              cards: [
                { id: "p1", rank: "10", suit: "spades" },
                { id: "p2", rank: "8", suit: "diamonds" },
              ],
              wager: 50,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
        {
          ...baseSeat,
          id: "seat-1",
          name: "alex",
          displayName: "Alex",
          isBot: false,
          insuranceBet: 25,
          insuranceDecided: true,
          hands: [
            {
              id: "h-ins-1",
              cards: [
                { id: "a1", rank: "10", suit: "hearts" },
                { id: "a2", rank: "9", suit: "clubs" },
              ],
              wager: 50,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
    });

    const { container, rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={insurancePendingRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const openPillsIn = (selector: string) =>
      Array.from(container.querySelectorAll(selector)).map((row) =>
        Array.from(row.querySelectorAll(".score-pill"))
          .filter((el) => el.getAttribute("data-open") !== "false")
          .map((el) => el.textContent),
      );

    expect(openPillsIn(".player-zone .hand-meta-row")).toEqual([
      ["18", "Insured"],
    ]);
    expect(openPillsIn(".peer-seat-slot .hand-meta-row")).toEqual([
      ["19", "Insured"],
    ]);

    // Settled: Dealer has Blackjack (insurance wins 2:1)
    const settledDealerBjRoom = makeRoom({
      ...insurancePendingRoom,
      revision: 6,
      phase: "settled",
      dealer: {
        holeRevealed: true,
        cards: [
          { id: "d1", rank: "K", suit: "hearts" },
          { id: "d2", rank: "A", suit: "spades" },
        ],
      },
      seats: [
        {
          ...insurancePendingRoom.seats[0],
          hands: [
            {
              ...insurancePendingRoom.seats[0].hands[0],
              status: "stood",
              outcome: "loss",
              net: -50,
              payout: 0,
            },
          ],
        },
        {
          ...insurancePendingRoom.seats[1],
          hands: [
            {
              ...insurancePendingRoom.seats[1].hands[0],
              status: "stood",
              outcome: "loss",
              net: -50,
              payout: 0,
            },
          ],
        },
      ],
    });

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={settledDealerBjRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(openPillsIn(".player-zone .hand-meta-row")).toEqual([
      ["18", "−$50", "Ins +$50"],
    ]);
    expect(openPillsIn(".peer-seat-slot .hand-meta-row")).toEqual([
      ["19", "−$50", "Ins +$50"],
    ]);

    // Settled: Dealer does not have Blackjack, player & peer doubled and won, player had lost insurance
    const settledDoubledRoom = makeRoom({
      ...insurancePendingRoom,
      revision: 7,
      phase: "settled",
      dealer: {
        holeRevealed: true,
        cards: [
          { id: "d1", rank: "7", suit: "hearts" },
          { id: "d2", rank: "A", suit: "spades" },
        ],
      },
      seats: [
        {
          ...insurancePendingRoom.seats[0],
          insuranceBet: 25,
          hands: [
            {
              id: "h-dbl-0",
              cards: [
                { id: "p1", rank: "6", suit: "spades" },
                { id: "p2", rank: "5", suit: "diamonds" },
                { id: "p3", rank: "9", suit: "clubs" },
              ],
              wager: 100,
              status: "stood",
              isSplit: false,
              isDoubled: true,
              outcome: "win",
              net: 100,
              payout: 200,
            },
          ],
        },
        {
          ...insurancePendingRoom.seats[1],
          insuranceBet: 0,
          hands: [
            {
              id: "h-dbl-1",
              cards: [
                { id: "a1", rank: "7", suit: "hearts" },
                { id: "a2", rank: "4", suit: "clubs" },
                { id: "a3", rank: "9", suit: "diamonds" },
              ],
              wager: 100,
              status: "stood",
              isSplit: false,
              isDoubled: true,
              outcome: "win",
              net: 100,
              payout: 200,
            },
          ],
        },
      ],
    });

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={settledDoubledRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(openPillsIn(".player-zone .hand-meta-row")).toEqual([
      ["20", "2×", "+$100", "Ins −$25"],
    ]);
    expect(openPillsIn(".peer-seat-slot .hand-meta-row")).toEqual([
      ["20", "2×", "+$100"],
    ]);
  });

  it("shows a peer speech tag above the acting seat without phase hints, then advances the active seat", () => {
    vi.useFakeTimers();
    try {
      const sock = makeFakeSocket();
      apiMocks.connectBlackjackSocket.mockReturnValue(sock);
      const baseSeat = makeRoom().seats[0];
      const initialRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
        phase: "player_turn",
        revision: 5,
        activeSeatIndex: 1,
        dealer: {
          holeRevealed: false,
          cards: [
            { id: "d1", faceDown: true },
            { id: "d2", rank: "9", suit: "hearts", faceDown: false },
          ],
        },
        seats: [
          {
            ...baseSeat,
            id: "seat-0",
            name: "emily",
            displayName: "Emily",
            isMine: true,
            hands: [
              {
                id: "h0",
                cards: [
                  { id: "e1", rank: "10", suit: "spades" },
                  { id: "e2", rank: "9", suit: "diamonds" },
                ],
                wager: 25,
                status: "stood",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
          {
            ...baseSeat,
            id: "seat-1",
            name: "claire",
            displayName: "Claire",
            isBot: true,
            hands: [
              {
                id: "h1",
                cards: [
                  { id: "c1", rank: "10", suit: "clubs" },
                  { id: "c2", rank: "8", suit: "hearts" },
                ],
                wager: 25,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
          {
            ...baseSeat,
            id: "seat-2",
            name: "marcus",
            displayName: "Marcus",
            isBot: true,
            hands: [
              {
                id: "h2",
                cards: [
                  { id: "m1", rank: "8", suit: "diamonds" },
                  { id: "m2", rank: "7", suit: "clubs" },
                ],
                wager: 25,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
        ],
        lastEvent: null,
      });

      const { container } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={initialRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      const phaseHint = () => container.querySelector(".phase-hint");
      const claireSlot = () =>
        container.querySelector(".peer-seat-slot[data-peer-slot='0']");
      const marcusSlot = () =>
        container.querySelector(".peer-seat-slot[data-peer-slot='1']");

      expect(phaseHint()?.getAttribute("data-open")).toBe("false");
      expect(phaseHint()?.textContent).toBe("");
      expect(claireSlot()?.getAttribute("data-active")).toBe("true");
      expect(marcusSlot()?.getAttribute("data-active")).toBe("false");
      expect(claireSlot()?.querySelector(".peer-action-speech")).toBeNull();

      const afterClaireStand: ServerRoomView = {
        ...initialRoom,
        revision: 6,
        activeSeatIndex: 2,
        seats: initialRoom.seats.map((s) =>
          s.id === "seat-1"
            ? {
                ...s,
                hands: s.hands.map((h) => ({ ...h, status: "stood" })),
              }
            : s,
        ),
        lastEvent: {
          id: "stand-claire-1",
          kind: "stand",
          action: "stand",
          seatId: "seat-1",
          handId: "h1",
          label: "Stand",
          timestamp: Date.now(),
        },
      };

      act(() => {
        sock.handlers.get("blackjack:state")?.(afterClaireStand);
      });

      const speechTag = claireSlot()?.querySelector(".peer-action-speech");
      expect(speechTag?.textContent).toBe("Stand");
      expect(speechTag?.getAttribute("data-action")).toBe("stand");
      expect(claireSlot()?.getAttribute("data-active")).toBe("true");
      expect(phaseHint()?.getAttribute("data-open")).toBe("false");
      expect(phaseHint()?.textContent).toBe("");

      act(() => {
        vi.advanceTimersByTime(650);
      });

      expect(claireSlot()?.querySelector(".peer-action-speech")).toBeNull();
      expect(claireSlot()?.getAttribute("data-active")).toBe("false");
      expect(marcusSlot()?.getAttribute("data-active")).toBe("true");
      expect(phaseHint()?.getAttribute("data-open")).toBe("false");

      const afterMarcusHit: ServerRoomView = {
        ...afterClaireStand,
        revision: 7,
        seats: afterClaireStand.seats.map((s) =>
          s.id === "seat-2"
            ? {
                ...s,
                hands: s.hands.map((h) => ({
                  ...h,
                  cards: [
                    ...h.cards,
                    { id: "m3", rank: "4", suit: "spades" },
                  ],
                })),
              }
            : s,
        ),
        lastEvent: {
          id: "hit-marcus-1",
          kind: "hit_card",
          action: "hit",
          seatId: "seat-2",
          handId: "h2",
          label: "Hit",
          timestamp: Date.now(),
        },
      };

      act(() => {
        sock.handlers.get("blackjack:state")?.(afterMarcusHit);
      });

      const hitTag = marcusSlot()?.querySelector(".peer-action-speech");
      expect(hitTag?.textContent).toBe("Hit!");
      expect(hitTag?.getAttribute("data-action")).toBe("hit");
      expect(phaseHint()?.getAttribute("data-open")).toBe("false");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the local player's own speech tag above their seat without locking their turn", () => {
    vi.useFakeTimers();
    try {
      const sock = makeFakeSocket();
      apiMocks.connectBlackjackSocket.mockReturnValue(sock);
      const baseSeat = makeRoom().seats[0];
      const initialRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
        phase: "player_turn",
        revision: 5,
        activeSeatIndex: 0,
        dealer: {
          holeRevealed: false,
          cards: [
            { id: "d1", faceDown: true },
            { id: "d2", rank: "7", suit: "hearts", faceDown: false },
          ],
        },
        seats: [
          {
            ...baseSeat,
            id: "seat-0",
            name: "emily",
            displayName: "Emily",
            isMine: true,
            hands: [
              {
                id: "h0",
                cards: [
                  { id: "e1", rank: "6", suit: "spades" },
                  { id: "e2", rank: "5", suit: "diamonds" },
                ],
                wager: 25,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
        ],
        lastEvent: null,
      });

      const { container } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={initialRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      expect(container.querySelector(".player-zone .player-action-speech")).toBeNull();

      const afterMyHit: ServerRoomView = {
        ...initialRoom,
        revision: 6,
        seats: initialRoom.seats.map((s) => ({
          ...s,
          hands: s.hands.map((h) => ({
            ...h,
            cards: [...h.cards, { id: "e3", rank: "4", suit: "clubs" }],
          })),
        })),
        lastEvent: {
          id: "hit-self-1",
          kind: "hit_card",
          action: "hit",
          seatId: "seat-0",
          handId: "h0",
          label: "Hit",
          timestamp: Date.now(),
        },
      };

      act(() => {
        sock.handlers.get("blackjack:state")?.(afterMyHit);
      });

      const selfTag = container.querySelector(
        ".player-zone .player-action-speech",
      );
      expect(selfTag?.textContent).toBe("Hit!");
      expect(selfTag?.getAttribute("data-action")).toBe("hit");

      act(() => {
        vi.advanceTimersByTime(750);
      });

      expect(container.querySelector(".player-zone .player-action-speech")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens phase hint for waiting-for-bets, insurance, and settlement, then shrinks it out cleanly", () => {
    vi.useFakeTimers();
    try {
      const baseSeat = makeRoom().seats[0];
      const lockedBetRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatIndex: 0,
        mySeatId: "seat-0",
        phase: "betting",
        seats: [{ ...baseSeat, isMine: true, bet: 50, betLocked: true }],
      });

      const { container, rerender } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={lockedBetRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      const hint = () => container.querySelector(".phase-hint");
      expect(hint()?.getAttribute("data-open")).toBe("true");
      expect(hint()?.textContent).toContain("Waiting for other wagers");

      const insuranceRoom = makeRoom({
        ...lockedBetRoom,
        revision: 6,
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
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "h1",
                cards: [
                  { id: "p1", rank: "10", suit: "spades" },
                  { id: "p2", rank: "9", suit: "diamonds" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
        ],
      });

      rerender(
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

      expect(hint()?.getAttribute("data-open")).toBe("true");
      expect(hint()?.textContent).toContain("Insurance (2:1)");

      const playerTurnRoom = makeRoom({
        ...insuranceRoom,
        revision: 7,
        phase: "player_turn",
      });

      rerender(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={playerTurnRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      // Immediately switches to data-open="false" while keeping text briefly for shrink-out
      expect(hint()?.getAttribute("data-open")).toBe("false");
      expect(hint()?.textContent).toContain("Insurance (2:1)");

      act(() => {
        vi.advanceTimersByTime(220);
      });

      expect(hint()?.getAttribute("data-open")).toBe("false");
      expect(hint()?.textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a rebet-locked online player on the settled results screen with waiting phase hint and Undo button", () => {
    const baseSeat = makeRoom().seats[0];
    const settledOnline = makeRoom({
      mode: "online",
      spectating: false,
      mySeatIndex: 0,
      mySeatId: "seat-0",
      phase: "settled",
      revision: 10,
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
          id: "seat-0",
          isMine: true,
          bankroll: 1050,
          bet: 50,
          lastBet: 50,
          betLocked: false,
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
        {
          ...baseSeat,
          id: "seat-1",
          name: "bob",
          displayName: "Bob",
          isMine: false,
          bankroll: 950,
          bet: 50,
          lastBet: 50,
          betLocked: false,
          hands: [
            {
              id: "h2",
              cards: [
                { id: "b1", rank: "9", suit: "hearts" },
                { id: "b2", rank: "7", suit: "clubs" },
              ],
              wager: 50,
              status: "stood",
              isSplit: false,
              isDoubled: false,
              outcome: "loss",
              net: -50,
              payout: 0,
            },
          ],
        },
      ],
    });

    const { container, rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={settledOnline} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const hint = () => container.querySelector(".phase-hint");
    expect(hint()?.textContent).toContain("You win +$50");
    expect(hint()?.className).toContain("phase-hint-win");
    expect(
      (screen.getByRole("button", { name: "Next Hand" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Rebet $50" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    // After pressing Rebet, the player stays on the settled results screen with betLocked=true
    const lockedWaiting = makeRoom({
      ...settledOnline,
      revision: 11,
      seats: [
        { ...settledOnline.seats[0], betLocked: true },
        settledOnline.seats[1],
      ],
    });

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={lockedWaiting} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(hint()?.getAttribute("data-open")).toBe("true");
    expect(hint()?.textContent).toBe("Waiting for other wagers...");
    expect(hint()?.className).not.toContain("phase-hint-win");
    expect(
      (screen.getByRole("button", { name: "Next Hand" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const undoRebetBtn = screen.getByRole("button", {
      name: "Undo",
    }) as HTMLButtonElement;
    expect(undoRebetBtn.disabled).toBe(false);
    expect(undoRebetBtn.className).toContain("btn-secondary");
    expect(screen.queryByRole("button", { name: "Rebet $50" })).toBeNull();
    // Settled cards and outcome badge remain visible while waiting
    expect(container.querySelectorAll(".player-zone .playing-card").length).toBe(
      2,
    );
    expect(screen.getByText("+$50")).toBeTruthy();

    // Pressing Enter while waiting does not send another next_round command
    fireEvent.keyDown(window, { key: "Enter" });
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

    // Clicking Undo unlocks the locked rebet
    apiMocks.sendRoomCommand.mockResolvedValueOnce(settledOnline);
    fireEvent.click(undoRebetBtn);
    expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith(
      "VE21AB",
      expect.objectContaining({ action: "unlock_bet" }),
    );
  });

  it("does not hijack Enter on focused buttons during betting or settled, and guards settled Enter on needsRebuy/waitingForNextRound", () => {
    const baseSeat = makeRoom().seats[0];
    const bettingRoom = makeRoom({
      mode: "solo",
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      phase: "betting",
      seats: [{ ...baseSeat, isMine: true, bet: 50, bankroll: 1000, betLocked: false }],
    });

    const { rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={bettingRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    // Focused Clear button must NOT be hijacked into lock_bet
    const clearBtn = screen.getByRole("button", { name: "Clear" });
    clearBtn.focus();
    fireEvent.keyDown(clearBtn, { key: "Enter" });
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

    // Pressing Enter on non-interactive body still triggers lock_bet
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith(
      "VE21AB",
      expect.objectContaining({ action: "lock_bet" }),
    );
    apiMocks.sendRoomCommand.mockClear();

    // During settled with needsRebuy=true (bankroll < MIN_BET), Enter must NOT trigger next_round
    const brokeSettled = makeRoom({
      ...bettingRoom,
      revision: 6,
      phase: "settled",
      seats: [{ ...baseSeat, isMine: true, bankroll: 0, bet: 0, betLocked: false, hands: [] }],
    });
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={brokeSettled} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

    // During settled, a mid-hand drop-in (even if waitingForNextRound is still true on snapshot)
    // is ready for the next hand, so Enter triggers next_round when bankroll >= MIN_BET
    const waitingSettled = makeRoom({
      ...bettingRoom,
      revision: 7,
      phase: "settled",
      seats: [
        {
          ...baseSeat,
          isMine: true,
          bankroll: 1000,
          bet: 0,
          betLocked: false,
          waitingForNextRound: true,
          hands: [],
        },
      ],
    });
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={waitingSettled} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(screen.getByText("Ready for the next hand")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith(
      "VE21AB",
      expect.objectContaining({ action: "next_round", autoRebet: false }),
    );
    apiMocks.sendRoomCommand.mockClear();

    // During settled, a broke mid-hand drop-in sees rebuy controls and Enter does NOT trigger next_round
    const brokeWaitingSettled = makeRoom({
      ...bettingRoom,
      revision: 8,
      phase: "settled",
      seats: [
        {
          ...baseSeat,
          isMine: true,
          bankroll: 0,
          bet: 0,
          betLocked: false,
          waitingForNextRound: true,
          hands: [],
        },
      ],
    });
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={brokeWaitingSettled} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(screen.getByRole("button", { name: "Sign In" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next Hand" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

    // During active insurance phase, a mid-hand drop-in stays waiting and sees "Insurance" (not "Insure $0")
    const waitingInsurance = makeRoom({
      ...bettingRoom,
      revision: 9,
      phase: "insurance",
      seats: [
        {
          ...baseSeat,
          isMine: true,
          bankroll: 1000,
          bet: 0,
          betLocked: false,
          waitingForNextRound: true,
          hands: [],
        },
      ],
    });
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={waitingInsurance} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(
      screen.getByText("Seated — you'll be dealt in on the next hand"),
    ).toBeTruthy();
    const insuranceBtn = screen.getByRole("button", {
      name: "Insurance",
    }) as HTMLButtonElement;
    expect(insuranceBtn.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /Insure \$0/ })).toBeNull();
  });

  it("refetches serverRoom and reconnects Socket.IO when Try Again is clicked after room closure", async () => {
    const socket1 = makeFakeSocket();
    const socket2 = makeFakeSocket();
    apiMocks.connectBlackjackSocket
      .mockReset()
      .mockReturnValueOnce(socket1)
      .mockReturnValueOnce(socket2);

    const initialRoom = makeRoom({ spectating: false, mySeatId: "seat-0", mySeatIndex: 0 });
    const refreshedRoom = makeRoom({
      ...initialRoom,
      revision: 9,
    });
    apiMocks.fetchRoomState.mockResolvedValueOnce(refreshedRoom);

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={initialRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(apiMocks.connectBlackjackSocket).toHaveBeenCalledTimes(1);

    // Simulate ROOM_CLOSED via blackjack:join ack
    const connectHandler = socket1.handlers.get("connect");
    socket1.emit.mockImplementationOnce(
      (
        event: string,
        _payload: unknown,
        ack?: (res: { code: string; error: string }) => void,
      ) => {
        if (event === "blackjack:join") {
          ack?.({ code: "ROOM_CLOSED", error: "Room closed." });
        }
      },
    );
    act(() => {
      connectHandler?.();
    });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "This table has closed.",
      );
    });
    expect(socket1.disconnect).toHaveBeenCalled();
    expect(appState.refreshWallet).toHaveBeenCalled();

    // Clicking Try Again must call fetchRoomState (not reuse stale serverRoom) and open a fresh socket
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await waitFor(() => {
      expect(apiMocks.fetchRoomState).toHaveBeenCalledWith("VE21AB");
      expect(apiMocks.connectBlackjackSocket).toHaveBeenCalledTimes(2);
    });
  });

  it("handles NOT_FOUND during HTTP polling by disconnecting socket, showing error, and refreshing wallet", async () => {
    vi.useFakeTimers();
    try {
      const socket = makeFakeSocket();
      apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(socket);
      apiMocks.fetchRoomState.mockRejectedValueOnce(
        new BlackjackApiError("Table pruned.", "NOT_FOUND", 404),
      );

      render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={makeRoom()} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });

      expect(screen.getByRole("alert").textContent).toContain("Table pruned.");
      expect(socket.disconnect).toHaveBeenCalled();
      expect(appState.refreshWallet).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores out-of-order stale ServerRoomView without overwriting mySeatId or wallet", async () => {
    const socket = makeFakeSocket();
    apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(socket);

    const seat0 = makeRoom().seats[0];
    const spectatorRev11 = makeRoom({
      revision: 11,
      spectating: true,
      mySeatId: null,
      mySeatIndex: null,
      openSeats: 2,
      wallet: {
        balance: 900,
        balanceCents: 90000,
        isGuest: true,
        dailyAvailable: false,
        dailyAmount: 1000,
        lastDailyClaimDate: null,
      },
      seats: [seat0],
    });
    const seatedRev12 = makeRoom({
      ...spectatorRev11,
      revision: 12,
      spectating: false,
      mySeatId: "seat-1",
      mySeatIndex: 1,
      wallet: {
        balance: 1000,
        balanceCents: 100000,
        isGuest: true,
        dailyAvailable: false,
        dailyAmount: 1000,
        lastDailyClaimDate: null,
      },
      seats: [
        seat0,
        {
          ...seat0,
          id: "seat-1",
          name: "newplayer",
          displayName: "NewPlayer",
          isMine: true,
          bankroll: 1000,
        },
      ],
    });

    apiMocks.sendRoomCommand.mockResolvedValueOnce(seatedRev12);
    appState.wallet = spectatorRev11.wallet ?? null;

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={spectatorRev11} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Take Seat" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Your seat").textContent).toContain(
        "NewPlayer",
      );
    });
    appState.setWalletFromServer.mockClear();

    // Deliver stale revision 11 via socket -> must be completely ignored
    const stateHandler = socket.handlers.get("blackjack:state");
    act(() => {
      stateHandler?.(spectatorRev11);
    });

    expect(screen.getByLabelText("Your seat").textContent).toContain(
      "NewPlayer",
    );
    expect(appState.setWalletFromServer).not.toHaveBeenCalled();
  });

  it("confirms before leaving or navigating to Options/Full Rules mid-hand, and allows staying at table", async () => {
    const baseSeat = makeRoom().seats[0];
    const activeHandRoom = makeRoom({
      mode: "solo",
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      phase: "player_turn",
      dealer: {
        holeRevealed: false,
        cards: [
          { id: "d1", faceDown: true },
          { id: "d2", rank: "10", suit: "clubs" },
        ],
      },
      seats: [
        {
          ...baseSeat,
          isMine: true,
          hands: [
            {
              id: "h1",
              cards: [
                { id: "p1", rank: "9", suit: "spades" },
                { id: "p2", rank: "7", suit: "hearts" },
              ],
              wager: 50,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
    });
    apiMocks.sendRoomCommand.mockResolvedValue({ ...activeHandRoom, closed: true });

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={activeHandRoom} />}
            />
            <Route path="/options" element={<div>OPTIONS PAGE</div>} />
            <Route path="/play" element={<div>PLAY PAGE</div>} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    // Open Game Menu and click Options mid-hand -> confirmation dialog appears
    fireEvent.click(screen.getByRole("button", { name: "Game menu and table info" }));
    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    expect(
      screen.getByRole("dialog", { name: "Leave Active Hand?" }),
    ).toBeTruthy();

    // Clicking Stay at Table dismisses modal without leaving
    fireEvent.click(screen.getByRole("button", { name: "Stay at Table" }));
    expect(
      screen.queryByRole("dialog", { name: "Leave Active Hand?" }),
    ).toBeNull();
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

    // Open Game Menu again, click Options, then confirm -> sends leave and navigates
    fireEvent.click(screen.getByRole("button", { name: "Game menu and table info" }));
    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Leave & Open Options" }),
    );

    await waitFor(() => {
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith("VE21AB", {
        action: "leave",
      });
      expect(screen.getByText("OPTIONS PAGE")).toBeTruthy();
    });
  });

  it("shows spectator own wallet/$0 wager with no live hand under Your Cards, and handles mid-hand drop-in settled state cleanly", () => {
    const baseSeat = makeRoom().seats[0];
    appState.wallet = {
      balance: 2750,
      balanceCents: 275000,
      isGuest: false,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    const activeSpectator = makeRoom({
      spectating: true,
      phase: "player_turn",
      seats: [
        {
          ...baseSeat,
          bankroll: 900,
          hands: [
            {
              id: "h1",
              cards: [
                { id: "p1", rank: "10", suit: "spades" },
                { id: "p2", rank: "8", suit: "hearts" },
              ],
              wager: 100,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
          history: [
            {
              id: "hist-1",
              handNumber: 1,
              status: "win",
              yourCards: "A♠ K♦ · Blackjack",
              dealerCards: "10♣ 7♥",
              bet: 50,
              net: 75,
              outcomeLabel: "Blackjack",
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
              element={<TablePage serverRoom={activeSpectator} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    // Game Menu shows spectator's own walletBalance ($2,750) and $0 Active Wager
    fireEvent.click(screen.getByRole("button", { name: "Game menu and table info" }));
    const menu = screen.getByRole("dialog", { name: "Game Menu" });
    expect(menu.textContent).toContain("$2,750");
    expect(menu.textContent).toContain("$0");
    expect(menu.textContent).not.toContain("$900");

    // Past Bets shows spectator's own bankroll and suppresses Seat 0's live hand/history
    fireEvent.click(screen.getByRole("button", { name: "View past bets" }));
    const pastBets = screen.getByRole("dialog", { name: "Past Bets" });
    expect(pastBets.textContent).toContain("$2,750");
    expect(pastBets.textContent).not.toContain("In Progress");
    expect(pastBets.textContent).not.toContain("A♠ K♦");

    // Mid-hand drop-in seated player (hands: [] in settled) sees neutral prompt and no Rebet
    const dropInSettled = makeRoom({
      revision: 15,
      spectating: false,
      mySeatId: "seat-1",
      mySeatIndex: 1,
      phase: "settled",
      statusMessage: "You win +$50",
      seats: [
        baseSeat,
        {
          ...baseSeat,
          id: "seat-1",
          displayName: "LateJoiner",
          isMine: true,
          waitingForNextRound: false,
          betLocked: false,
          bankroll: 1000,
          lastBet: 50,
          hands: [],
        },
      ],
    });

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={dropInSettled} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.getByText("Ready for the next hand")).toBeTruthy();
    expect(screen.queryByText(/You win/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Next Hand" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Rebet/i })).toBeNull();
  });

  it("passes stored guest nickname when a guest spectator clicks Take Seat", async () => {
    writeStoredGuestName("VelvetGuest");
    appState.wallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    const spectatorRoom = makeRoom({
      spectating: true,
      openSeats: 2,
    });
    apiMocks.sendRoomCommand.mockResolvedValueOnce({
      ...spectatorRoom,
      revision: 6,
      spectating: false,
      mySeatId: "seat-1",
      mySeatIndex: 1,
    });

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

    fireEvent.click(screen.getByRole("button", { name: "Take Seat" }));
    await waitFor(() => {
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith(
        "VE21AB",
        expect.objectContaining({
          action: "take_seat",
          guestName: "VelvetGuest",
        }),
      );
    });
  });

  it("holds isMyTurn during Versus Bots peer action cue on the first render (no 1-frame flicker)", () => {
    const baseSeat = makeRoom().seats[0];
    const botRoomInitial = makeRoom({
      mode: "solo",
      botCount: 1,
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      activeSeatIndex: 1,
      phase: "player_turn",
      revision: 5,
      seats: [
        {
          ...baseSeat,
          id: "seat-0",
          isMine: true,
          hands: [
            {
              id: "h-me",
              cards: [
                { id: "m1", rank: "10", suit: "spades" },
                { id: "m2", rank: "6", suit: "hearts" },
              ],
              wager: 50,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
        {
          ...baseSeat,
          id: "bot-1",
          displayName: "Bot One",
          isBot: true,
          isMine: false,
          hands: [
            {
              id: "h-bot",
              cards: [
                { id: "b1", rank: "10", suit: "clubs" },
                { id: "b2", rank: "9", suit: "diamonds" },
              ],
              wager: 50,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
    });

    const socket = makeFakeSocket();
    apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(socket);

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={botRoomInitial} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    // Bot stands and passes activeSeatIndex to seat-0 (human)
    const botStoodState = makeRoom({
      ...botRoomInitial,
      revision: 6,
      activeSeatIndex: 0,
      lastEvent: {
        id: "evt-bot-stand-1",
        kind: "stand",
        action: "stand",
        seatId: "bot-1",
        handId: "h-bot",
        timestamp: 1,
      },
    });
    const stateHandler = socket.handlers.get("blackjack:state");
    act(() => {
      stateHandler?.(botStoodState);
    });

    // While bot's Stand speech tag is visible, Hit button stays disabled (no flicker / double chime)
    expect(screen.getByText("Stand", { selector: ".peer-action-speech-label" })).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Hit" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("guards Navbar links and beforeunload during an active hand and cleans up once settled", async () => {
    const baseSeat = makeRoom().seats[0];
    const activeHandRoom = makeRoom({
      mode: "solo",
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      phase: "player_turn",
      revision: 5,
      dealer: {
        holeRevealed: false,
        cards: [
          { id: "d1", faceDown: true },
          { id: "d2", rank: "10", suit: "clubs" },
        ],
      },
      seats: [
        {
          ...baseSeat,
          isMine: true,
          hands: [
            {
              id: "h1",
              cards: [
                { id: "p1", rank: "9", suit: "spades" },
                { id: "p2", rank: "7", suit: "hearts" },
              ],
              wager: 50,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
    });
    apiMocks.sendRoomCommand.mockResolvedValue({ ...activeHandRoom, closed: true });

    const { rerender, unmount } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Navbar />
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={activeHandRoom} />}
            />
            <Route path="/" element={<div>HOME PAGE</div>} />
            <Route path="/user" element={<div>USER PAGE</div>} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    // beforeunload is prevented while mid-hand
    const midHandUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(midHandUnload);
    expect(midHandUnload.defaultPrevented).toBe(true);

    // Clicking Navbar home logo opens "Leave Active Hand?" instead of navigating
    fireEvent.click(screen.getByRole("link", { name: "Blackjack home" }));
    expect(
      screen.getByRole("dialog", { name: "Leave Active Hand?" }),
    ).toBeTruthy();
    expect(screen.queryByText("HOME PAGE")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Leave & Go Home" }),
    ).toBeTruthy();

    // Staying at table keeps the room intact
    fireEvent.click(screen.getByRole("button", { name: "Stay at Table" }));
    expect(
      screen.queryByRole("dialog", { name: "Leave Active Hand?" }),
    ).toBeNull();
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

    // Clicking Navbar user link also opens confirmation modal, and confirming leaves & navigates to /user
    fireEvent.click(
      screen.getByRole("link", { name: "Sign in or view account" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Leave Active Hand?" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Leave & View Account" }),
    );

    await waitFor(() => {
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith("VE21AB", {
        action: "leave",
      });
      expect(screen.getByText("USER PAGE")).toBeTruthy();
    });

    // After unmounting LiveTableBoard, beforeunload and guard are cleanly released
    const afterLeaveUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(afterLeaveUnload);
    expect(afterLeaveUnload.defaultPrevented).toBe(false);
    unmount();

    // Re-render in settled phase: neither Navbar links nor beforeunload are blocked
    const settledRoom = makeRoom({
      ...activeHandRoom,
      revision: 6,
      phase: "settled",
    });
    const settledRender = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Navbar />
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={settledRoom} />}
            />
            <Route path="/" element={<div>HOME PAGE</div>} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const settledUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(settledUnload);
    expect(settledUnload.defaultPrevented).toBe(false);

    fireEvent.click(screen.getByRole("link", { name: "Blackjack home" }));
    expect(screen.getByText("HOME PAGE")).toBeTruthy();
    settledRender.unmount();
  });

  it("handles terminal room errors in sendCommand by showing loadError, stopping socket/polling, and refreshing wallet", async () => {
    vi.useFakeTimers();
    try {
      const cases: Array<{
        code: string;
        reason?: string;
        message: string;
        expected: string;
      }> = [
        {
          code: "ROOM_CLOSED",
          reason: "room_closed",
          message: "Closed",
          expected: "This table has closed.",
        },
        {
          code: "NOT_FOUND",
          message: "Table pruned.",
          expected: "Table pruned.",
        },
        {
          code: "NOT_SEATED",
          reason: "removed_by_host",
          message: "Removed",
          expected: "The host removed you from this table.",
        },
        {
          code: "ACCOUNT_DELETED",
          reason: "account_deleted",
          message: "Deleted",
          expected: "This account has been deleted.",
        },
      ];

      for (const tc of cases) {
        const socket = makeFakeSocket();
        apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(socket);
        apiMocks.fetchRoomState.mockReset();
        appState.refreshWallet.mockReset().mockResolvedValue(undefined);
        appState.pushToast.mockReset();
        apiMocks.sendRoomCommand
          .mockReset()
          .mockRejectedValueOnce(
            new BlackjackApiError(tc.message, tc.code, 410, undefined, tc.reason),
          );

        const baseSeat = makeRoom().seats[0];
        const room = makeRoom({
          spectating: false,
          mySeatId: "seat-0",
          mySeatIndex: 0,
          phase: "betting",
          seats: [{ ...baseSeat, isMine: true, bet: 50, betLocked: false }],
        });

        const { unmount } = render(
          <ThemeProvider>
            <MemoryRouter initialEntries={["/room/VE21AB"]}>
              <Routes>
                <Route
                  path="/room/:code"
                  element={<TablePage serverRoom={room} />}
                />
              </Routes>
            </MemoryRouter>
          </ThemeProvider>,
        );

        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Deal" }));
          await Promise.resolve();
        });

        expect(screen.getByRole("alert").textContent).toContain(tc.expected);
        expect(socket.disconnect).toHaveBeenCalled();
        expect(appState.refreshWallet).toHaveBeenCalled();
        expect(appState.pushToast).not.toHaveBeenCalled();

        // Fallback polling must be stopped after terminal error
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000);
        });
        expect(apiMocks.fetchRoomState).not.toHaveBeenCalled();

        unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("stacks room-code and spectator pills vertically beside the shoe on narrow desktop without breaking mobile layout", () => {
    const css = readFileSync(
      resolve(__dirname, "../styles/table.css"),
      "utf8",
    );
    expect(css).toMatch(
      /\.table-top-left\s*\{[^}]*display:\s*inline-grid;[^}]*grid-template-columns:\s*auto auto;/s,
    );
    expect(css).toMatch(
      /\.table-top-left \.table-room-code-pill,\s*\.table-top-left \.table-spectator-pill,\s*\.table-top-left \.table-practice-pill\s*\{\s*grid-column:\s*2;\s*\}/s,
    );
    expect(css).toMatch(
      /@media \(min-width: 769px\) and \(max-width: 960px\)\s*\{\s*\.table-top-left\s*\{\s*top:\s*20px;\s*left:\s*20px;\s*gap:\s*6px 10px;\s*\}/s,
    );
    expect(css).toMatch(
      /@media \(max-width: 768px\)\s*\{\s*\.table-top-left\s*\{[^}]*display:\s*flex;/s,
    );
  });

  it("gates Socket.IO and 3s polling until bootstrap succeeds, refreshes wallet on terminal bootstrap error, and recovers on retry", async () => {
    vi.useFakeTimers();
    try {
      const socket = makeFakeSocket();
      apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(socket);
      appState.refreshWallet.mockReset().mockResolvedValue(undefined);

      const recoveredRoom = makeRoom({
        spectating: false,
        mySeatId: "seat-0",
        mySeatIndex: 0,
        phase: "betting",
        seats: [
          {
            ...makeRoom().seats[0],
            isMine: true,
            bankroll: 1000,
            bet: 50,
            betLocked: false,
          },
        ],
      });

      // 1. Initial direct /room/VE21AB load fails with a transient 503 error
      apiMocks.fetchRoomState
        .mockReset()
        .mockRejectedValueOnce(
          new BlackjackApiError("Service temporarily unavailable", "UNAVAILABLE", 503),
        )
        // 2. First retry fails with a terminal ROOM_CLOSED error
        .mockRejectedValueOnce(
          new BlackjackApiError("Closed", "ROOM_CLOSED", 410, undefined, "room_closed"),
        )
        // 3. Second retry succeeds
        .mockResolvedValueOnce(recoveredRoom);

      render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route path="/room/:code" element={<TablePage />} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByRole("heading", { name: "TABLE UNAVAILABLE" })).toBeTruthy();
      expect(screen.getByRole("alert").textContent).toContain(
        "Service temporarily unavailable",
      );
      expect(apiMocks.connectBlackjackSocket).not.toHaveBeenCalled();
      expect(appState.refreshWallet).not.toHaveBeenCalled();

      // No background polling or reconnect loops while on TABLE UNAVAILABLE
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(apiMocks.fetchRoomState).toHaveBeenCalledTimes(1);
      expect(apiMocks.connectBlackjackSocket).not.toHaveBeenCalled();

      // First retry hits terminal ROOM_CLOSED -> refreshes wallet and STILL does not start socket/polling
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
        await Promise.resolve();
      });

      expect(screen.getByRole("alert").textContent).toContain(
        "This table has closed.",
      );
      expect(appState.refreshWallet).toHaveBeenCalledTimes(1);
      expect(apiMocks.connectBlackjackSocket).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(apiMocks.fetchRoomState).toHaveBeenCalledTimes(2);
      expect(apiMocks.connectBlackjackSocket).not.toHaveBeenCalled();

      // Second retry succeeds -> renders live table and starts Socket.IO subscription cleanly
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
        await Promise.resolve();
      });

      expect(screen.queryByRole("heading", { name: "TABLE UNAVAILABLE" })).toBeNull();
      expect(screen.getByRole("button", { name: "Deal" })).toBeTruthy();
      expect(apiMocks.connectBlackjackSocket).toHaveBeenCalledTimes(1);
      expect(socket.handlers.has("blackjack:state")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows out-of-chips phase hint instead of Ready for the next hand for a broke sat-out player in settled phase", () => {
    const baseSeat = makeRoom().seats[0];
    const peerSeat = {
      ...baseSeat,
      id: "seat-1",
      name: "peer",
      displayName: "Peer",
      isMine: false,
      bankroll: 800,
      hands: [
        {
          id: "h-peer",
          cards: [
            { id: "c1", rank: "10" as const, suit: "spades" as const },
            { id: "c2", rank: "9" as const, suit: "hearts" as const },
          ],
          wager: 50,
          status: "stood" as const,
          isSplit: false,
          isDoubled: false,
          outcome: "win" as const,
          net: 50,
          payout: 100,
        },
      ],
    };

    const makeBrokeSatOutSettledRoom = (bankroll: number, revision: number) =>
      makeRoom({
        mode: "online",
        spectating: false,
        mySeatId: "seat-0",
        mySeatIndex: 0,
        phase: "settled",
        revision,
        dealer: {
          holeRevealed: true,
          cards: [
            { id: "d1", rank: "10", suit: "clubs" },
            { id: "d2", rank: "8", suit: "diamonds" },
          ],
        },
        seats: [
          {
            ...baseSeat,
            id: "seat-0",
            isMine: true,
            bankroll,
            bet: 0,
            betLocked: false,
            hands: [],
          },
          peerSeat,
        ],
      });

    // 1. Signed-in with Daily $1,000 available
    appState.user = {
      id: "alice-1",
      name: "Alice",
      email: "alice@example.com",
      emailVerified: true,
      profileIcon: "crown",
      memberSince: "",
    };
    appState.wallet = {
      balance: 0,
      balanceCents: 0,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    const { rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={makeBrokeSatOutSettledRoom(0, 10)} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(
      screen.getByText("Out of chips — claim your Daily $1,000 to keep playing"),
    ).toBeTruthy();
    expect(screen.queryByText("Ready for the next hand")).toBeNull();

    // 2. Signed-in with Daily $1,000 already claimed
    appState.wallet = {
      ...appState.wallet,
      dailyAvailable: false,
      lastDailyClaimDate: "2026-12-27",
    };
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={makeBrokeSatOutSettledRoom(0, 11)} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(
      screen.getByText("Out of chips — come back tomorrow for Daily $1,000"),
    ).toBeTruthy();
    expect(screen.queryByText("Ready for the next hand")).toBeNull();

    // 3. Guest out of chips
    appState.user = null;
    appState.wallet = {
      balance: 0,
      balanceCents: 0,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={makeBrokeSatOutSettledRoom(0, 12)} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(
      screen.getByText(
        "Out of guest chips — sign in for $5,000 + Daily $1,000",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Ready for the next hand")).toBeNull();

    // 4. Sat-out player WITH chips still sees "Ready for the next hand"
    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={makeBrokeSatOutSettledRoom(250, 13)} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(screen.getByText("Ready for the next hand")).toBeTruthy();
  });

  it("recovers via fetchRoomState when returning via Browser Back to a room with stale location.state.room", async () => {
    vi.useFakeTimers();
    try {
      const sock1 = makeFakeSocket();
      const sock2 = makeFakeSocket();
      apiMocks.connectBlackjackSocket
        .mockReset()
        .mockReturnValueOnce(sock1)
        .mockReturnValueOnce(sock2);
      apiMocks.sendRoomCommand.mockReset().mockResolvedValue({ ok: true });

      const baseSeat = makeRoom().seats[0];
      const roomARev1 = makeRoom({
        code: "ROOMA1",
        roomCode: "ROOMA1",
        mode: "online",
        spectating: false,
        mySeatId: "seat-0",
        mySeatIndex: 0,
        revision: 1,
        phase: "betting",
        seats: [
          {
            ...baseSeat,
            isMine: true,
            bankroll: 1000,
            bet: 50,
            betLocked: false,
          },
        ],
      });
      const roomARev10: ServerRoomView = {
        ...roomARev1,
        revision: 10,
        shoeRemaining: 270,
        seats: [{ ...roomARev1.seats[0], bankroll: 1250, bet: 100 }],
      };
      const roomARev11: ServerRoomView = {
        ...roomARev1,
        revision: 11,
        shoeRemaining: 265,
        seats: [{ ...roomARev1.seats[0], bankroll: 1300, bet: 150 }],
      };

      apiMocks.fetchRoomState
        .mockReset()
        .mockRejectedValueOnce(new Error("This table was not found."))
        .mockResolvedValueOnce(roomARev11);

      let nav!: ReturnType<typeof useNavigate>;
      function NavHarness() {
        nav = useNavigate();
        return null;
      }

      const { container, unmount } = render(
        <ThemeProvider>
          <MemoryRouter
            initialEntries={[
              { pathname: "/room/ROOMA1", state: { room: roomARev1 } },
            ]}
          >
            <NavHarness />
            <Routes>
              <Route path="/room/:code" element={<TablePage />} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      // Initial mount uses location.state.room (rev 1) and connects socket 1
      expect(apiMocks.connectBlackjackSocket).toHaveBeenCalledTimes(1);
      expect(sock1.handlers.has("blackjack:state")).toBe(true);
      expect(
        container.querySelector(".wager-circle-amount")?.textContent,
      ).toBe("$50");

      // Live play advances ROOMA1 to revision 10
      act(() => {
        sock1.handlers.get("blackjack:state")?.(roomARev10);
      });
      expect(
        container.querySelector(".wager-circle-amount")?.textContent,
      ).toBe("$100");

      // Navigate to ROOM_B (no location.state), which fails with TABLE UNAVAILABLE
      await act(async () => {
        nav("/room/ROOMB2");
        await Promise.resolve();
      });

      expect(apiMocks.fetchRoomState).toHaveBeenNthCalledWith(1, "ROOMB2");
      expect(
        screen.getByRole("heading", { name: "TABLE UNAVAILABLE" }),
      ).toBeTruthy();
      expect(sock1.disconnect).toHaveBeenCalled();

      // Browser Back to ROOMA1 restores the stale location.state.room (rev 1 < rev 10)
      await act(async () => {
        nav(-1);
        await Promise.resolve();
      });

      // Must fall through to fetchRoomState("ROOMA1") instead of returning early wedged
      expect(apiMocks.fetchRoomState).toHaveBeenNthCalledWith(2, "ROOMA1");
      expect(
        screen.queryByRole("heading", { name: "TABLE UNAVAILABLE" }),
      ).toBeNull();
      expect(
        container.querySelector(".wager-circle-amount")?.textContent,
      ).toBe("$150");
      expect(screen.getByRole("button", { name: "Deal" })).toBeTruthy();

      // Socket.IO reconnected (roomReady recovered to true) and 3s polling is active
      expect(apiMocks.connectBlackjackSocket).toHaveBeenCalledTimes(2);
      expect(sock2.handlers.has("blackjack:state")).toBe(true);

      apiMocks.fetchRoomState.mockResolvedValueOnce({
        ...roomARev11,
        revision: 12,
        shoeRemaining: 260,
        seats: [{ ...roomARev11.seats[0], bankroll: 1350, bet: 175 }],
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(apiMocks.fetchRoomState).toHaveBeenNthCalledWith(3, "ROOMA1");
      expect(
        container.querySelector(".wager-circle-amount")?.textContent,
      ).toBe("$175");

      // Unmount triggers auto-leave (proving loadedRoomRef was restored to true)
      unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith("ROOMA1", {
        action: "leave",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the desktop spectator counter when 0 spectators, in solo mode, or on mobile viewports", () => {
    const baseSeat = makeRoom().seats[0];

    // 1. Online with 0 spectators -> hidden
    const zeroRoom = makeRoom({
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      spectators: { users: [], guestCount: 0 },
      seats: [{ ...baseSeat, isMine: true }],
    });
    const { unmount: unmountZero } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route path="/room/:code" element={<TablePage serverRoom={zeroRoom} />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(document.querySelector(".table-spectators-btn")).toBeNull();
    unmountZero();

    // 2. Solo mode even if spectators payload present -> hidden
    const soloRoom = makeRoom({
      mode: "solo",
      roomCode: null,
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      spectators: {
        users: [{ name: "Bob", icon: "cat", you: false }],
        guestCount: 0,
      },
      seats: [{ ...baseSeat, isMine: true }],
    });
    const { unmount: unmountSolo } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route path="/room/:code" element={<TablePage serverRoom={soloRoom} />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(document.querySelector(".table-spectators-btn")).toBeNull();
    unmountSolo();

    // 3. Mobile viewport (<= 768px) -> hidden
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 768px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      const mobileOnlineRoom = makeRoom({
        spectating: false,
        mySeatId: "seat-0",
        mySeatIndex: 0,
        spectators: {
          users: [{ name: "Bob", icon: "cat", you: false }],
          guestCount: 1,
        },
        seats: [{ ...baseSeat, isMine: true }],
      });
      const { unmount: unmountMobile } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={mobileOnlineRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );
      expect(document.querySelector(".table-spectators-btn")).toBeNull();
      unmountMobile();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it("shows numeric count for single and multiple spectators, and opens a mutually exclusive popover", () => {
    const baseSeat = makeRoom().seats[0];

    // Single signed-in spectator -> keeps numeric count next to the eye
    const singleSpecRoom = makeRoom({
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      spectators: {
        users: [{ name: "Bob", icon: "cat", you: false }],
        guestCount: 0,
      },
      seats: [{ ...baseSeat, isMine: true }],
    });
    const { unmount: unmountSingle } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={singleSpecRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    const singleBtn = screen.getByRole("button", { name: "1 spectator watching" });
    expect(singleBtn.textContent).toBe("1");
    unmountSingle();

    // Multiple spectators + guests -> shows numeric total; popover lists profile icons, you badge, and guest count without "signed out"
    const multiSpecRoom = makeRoom({
      spectating: true,
      spectators: {
        users: [
          { name: "Alice", icon: "crown", you: true },
          { name: "Bob", icon: "cat", you: false },
        ],
        guestCount: 2,
      },
      seats: [{ ...baseSeat, isMine: false }],
    });
    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={multiSpecRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const counterBtn = screen.getByRole("button", {
      name: "4 spectators watching",
    });
    expect(counterBtn.textContent).toBe("4");

    // Open spectator popover
    fireEvent.click(counterBtn);
    const dialog = screen.getByRole("dialog", { name: /Watching \(4\)/i });
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain("Alice");
    expect(dialog.textContent).toContain("you");
    expect(dialog.textContent).toContain("Bob");
    expect(dialog.textContent).toContain("2 guests");
    expect(dialog.textContent?.toLowerCase()).not.toContain("signed out");
    expect(dialog.querySelectorAll(".spectator-popover-icon")).toHaveLength(2);
    expect(dialog.querySelector(".spectator-popover-guest-icon")).toBeTruthy();

    // Mutually exclusive with Game Menu and Strategy popovers
    fireEvent.click(
      screen.getByRole("button", { name: "Game menu and table info" }),
    );
    expect(screen.queryByRole("dialog", { name: /Watching \(4\)/i })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Game Menu" })).toBeTruthy();

    fireEvent.click(counterBtn);
    expect(screen.queryByRole("dialog", { name: "Game Menu" })).toBeNull();
    expect(screen.getByRole("dialog", { name: /Watching \(4\)/i })).toBeTruthy();

    // Closes on Escape and restores focus to counter button
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Watching \(4\)/i })).toBeNull();
    expect(document.activeElement).toBe(counterBtn);

    // Reopen and close on outside pointerdown
    fireEvent.click(counterBtn);
    expect(screen.getByRole("dialog", { name: /Watching \(4\)/i })).toBeTruthy();
    fireEvent.pointerDown(container);
    expect(screen.queryByRole("dialog", { name: /Watching \(4\)/i })).toBeNull();
  });

  it("shows numeric count and singular guest label for 1 guest and hides popover when spectators drop to 0", () => {
    const socket = makeFakeSocket();
    apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(socket);

    const baseSeat = makeRoom().seats[0];
    const guestOnlyRoom = makeRoom({
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      revision: 5,
      spectators: { users: [], guestCount: 1 },
      seats: [{ ...baseSeat, isMine: true }],
    });

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={guestOnlyRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const btn = screen.getByRole("button", { name: "1 spectator watching" });
    expect(btn.textContent).toBe("1");

    fireEvent.click(btn);
    const dialog = screen.getByRole("dialog", { name: /Watching \(1\)/i });
    expect(dialog.textContent).toContain("1 guest");
    expect(dialog.textContent?.toLowerCase()).not.toContain("signed out");

    // Live Socket.IO update drops spectators to 0 -> button and popover disappear cleanly
    act(() => {
      socket.handlers.get("blackjack:state")?.({
        ...guestOnlyRoom,
        spectators: { users: [], guestCount: 0 },
      });
    });

    expect(screen.queryByRole("dialog", { name: /Watching/i })).toBeNull();
    expect(document.querySelector(".table-spectators-btn")).toBeNull();
  });

  it("morphs Bet into secondary Undo and shows solid locked wager circle until everyone locks in", async () => {
    const baseSeat = makeRoom().seats[0];
    const unlockedBetRoom = makeRoom({
      mode: "online",
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      phase: "betting",
      revision: 12,
      actionTokens: { lock_bet: "tok-lock-12", unlock_bet: "tok-unlock-12" },
      seats: [
        { ...baseSeat, id: "seat-0", isMine: true, bet: 50, betLocked: false },
        {
          ...baseSeat,
          id: "seat-1",
          name: "bob",
          displayName: "Bob",
          isMine: false,
          bet: 50,
          betLocked: false,
        },
      ],
    });
    const lockedBetRoom = makeRoom({
      ...unlockedBetRoom,
      revision: 13,
      actionTokens: { lock_bet: "tok-lock-13", unlock_bet: "tok-unlock-13" },
      seats: [
        { ...unlockedBetRoom.seats[0], betLocked: true },
        unlockedBetRoom.seats[1],
      ],
    });

    apiMocks.sendRoomCommand
      .mockResolvedValueOnce(lockedBetRoom)
      .mockResolvedValueOnce({ ...unlockedBetRoom, revision: 14 });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={unlockedBetRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const betBtn = screen.getByRole("button", { name: "Bet" });
    fireEvent.click(betBtn);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    });
    const undoBtn = screen.getByRole("button", {
      name: "Undo",
    }) as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(false);
    expect(undoBtn.className).toContain("btn-secondary");
    expect(
      (screen.getByRole("button", { name: "Clear" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(container.querySelector(".wager-circle-locked")).toBeTruthy();
    expect(container.querySelector(".wager-circle-caption")?.textContent).toBe(
      "Wager",
    );

    fireEvent.click(undoBtn);
    await waitFor(() => {
      expect(apiMocks.sendRoomCommand).toHaveBeenLastCalledWith(
        "VE21AB",
        expect.objectContaining({
          action: "unlock_bet",
          revision: 13,
          actionToken: "tok-unlock-13",
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Bet" })).toBeTruthy();
    });
    expect(container.querySelector(".wager-circle-locked")).toBeNull();
  });

  it("queues a legal turn action while waiting, morphs in-place to rose Undo, and fires after 650ms grace-sweep", () => {
    vi.useFakeTimers();
    try {
      const baseSeat = makeRoom().seats[0];
      const waitingTurnRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatId: "seat-1",
        mySeatIndex: 1,
        phase: "player_turn",
        activeSeatIndex: 0,
        revision: 20,
        roundNumber: 1,
        dealer: {
          holeRevealed: false,
          cards: [
            { id: "d1", faceDown: true },
            { id: "d2", rank: "6", suit: "spades", faceDown: false },
          ],
        },
        seats: [
          {
            ...baseSeat,
            id: "seat-0",
            name: "alice",
            displayName: "Alice",
            isMine: false,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r1-s0-h1",
                cards: [
                  { id: "a1", rank: "10", suit: "diamonds" },
                  { id: "a2", rank: "4", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
          {
            ...baseSeat,
            id: "seat-1",
            name: "bob",
            displayName: "Bob",
            isMine: true,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r1-s1-h1",
                cards: [
                  { id: "b1", rank: "8", suit: "hearts" },
                  { id: "b2", rank: "8", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
        ],
        actionTokens: { hit: "tok-hit-20" },
      });

      const { container, rerender } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={waitingTurnRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      // All 4 actions are legal on 8♥ 8♣ and render in pre-act mode while Alice acts
      const hitBtn = screen.getByRole("button", { name: "Hit" }) as HTMLButtonElement;
      const splitBtn = screen.getByRole("button", { name: "Split" }) as HTMLButtonElement;
      expect(hitBtn.disabled).toBe(false);
      expect(hitBtn.getAttribute("data-preact")).toBe("true");
      expect(splitBtn.disabled).toBe(false);

      // Queue Hit -> button morphs in-place to dusty rose "Undo Hit", others disable
      fireEvent.click(hitBtn);
      const undoHitBtn = screen.getByRole("button", {
        name: "Undo Hit",
      }) as HTMLButtonElement;
      expect(undoHitBtn.disabled).toBe(false);
      expect(undoHitBtn.className).toContain("action-btn-queued-undo");
      expect(undoHitBtn.className).not.toContain("btn-secondary");
      expect(undoHitBtn.getAttribute("data-queued-action")).toBe("hit");
      expect(
        (screen.getByRole("button", { name: "Stand" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      expect(container.querySelector(".phase-hint")?.textContent).toContain(
        "Queued: Hit",
      );

      // Turn switches to Bob (seat-1) -> starts 650ms grace sweep without firing immediately
      const myTurnRoom = makeRoom({
        ...waitingTurnRoom,
        revision: 21,
        activeSeatIndex: 1,
        seats: [
          {
            ...waitingTurnRoom.seats[0],
            hands: [{ ...waitingTurnRoom.seats[0].hands[0], status: "stood" }],
          },
          waitingTurnRoom.seats[1],
        ],
        actionTokens: { hit: "tok-hit-21" },
      });

      apiMocks.sendRoomCommand.mockResolvedValueOnce(myTurnRoom);

      rerender(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={myTurnRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      const sweepingBtn = screen.getByRole("button", { name: "Undo Hit" });
      expect(sweepingBtn.getAttribute("data-sweeping")).toBe("true");
      expect(container.querySelector(".action-btn-sweep-fill")).toBeTruthy();
      expect(container.querySelector(".phase-hint")?.textContent).toContain(
        "Playing Hit",
      );
      expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(640);
      });
      expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(20);
      });
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith(
        "VE21AB",
        expect.objectContaining({
          action: "hit",
          revision: 21,
          actionToken: "tok-hit-21",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows canceling a queued turn action mid-sweep via Undo click or Escape and hands back manual control", () => {
    vi.useFakeTimers();
    try {
      const baseSeat = makeRoom().seats[0];
      const waitingTurnRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatId: "seat-1",
        mySeatIndex: 1,
        phase: "player_turn",
        activeSeatIndex: 0,
        revision: 30,
        roundNumber: 2,
        dealer: {
          holeRevealed: false,
          cards: [
            { id: "d1", faceDown: true },
            { id: "d2", rank: "10", suit: "hearts", faceDown: false },
          ],
        },
        seats: [
          {
            ...baseSeat,
            id: "seat-0",
            name: "alice",
            displayName: "Alice",
            isMine: false,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r2-s0-h1",
                cards: [
                  { id: "a1", rank: "9", suit: "diamonds" },
                  { id: "a2", rank: "7", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
          {
            ...baseSeat,
            id: "seat-1",
            name: "bob",
            displayName: "Bob",
            isMine: true,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r2-s1-h1",
                cards: [
                  { id: "b1", rank: "10", suit: "spades" },
                  { id: "b2", rank: "6", suit: "clubs" },
                ],
                wager: 50,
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
                element={<TablePage serverRoom={waitingTurnRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      // Non-pair hand: Split stays disabled even in pre-act mode
      expect(
        (screen.getByRole("button", { name: "Split" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);

      // Queue Stand via keyboard shortcut "S", cancel with Escape, then re-queue Stand
      fireEvent.keyDown(window, { key: "s" });
      expect(screen.getByRole("button", { name: "Undo Stand" })).toBeTruthy();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("button", { name: "Undo Stand" })).toBeNull();
      expect(screen.getByRole("button", { name: "Stand" })).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Stand" }));
      expect(screen.getByRole("button", { name: "Undo Stand" })).toBeTruthy();

      // Turn arrives -> grace sweep begins
      const myTurnRoom = makeRoom({
        ...waitingTurnRoom,
        revision: 31,
        activeSeatIndex: 1,
        seats: [
          {
            ...waitingTurnRoom.seats[0],
            hands: [{ ...waitingTurnRoom.seats[0].hands[0], status: "stood" }],
          },
          waitingTurnRoom.seats[1],
        ],
      });

      rerender(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={myTurnRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      act(() => {
        vi.advanceTimersByTime(300);
      });

      // Cancel mid-sweep -> never fires Stand and immediately unlocks live manual buttons
      fireEvent.click(screen.getByRole("button", { name: "Undo Stand" }));

      act(() => {
        vi.advanceTimersByTime(500);
      });

      expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();
      const liveHit = screen.getByRole("button", {
        name: "Hit",
      }) as HTMLButtonElement;
      const liveStand = screen.getByRole("button", {
        name: "Stand",
      }) as HTMLButtonElement;
      expect(liveHit.disabled).toBe(false);
      expect(liveHit.getAttribute("data-preact")).toBeNull();
      expect(liveStand.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears queued action when opening the Leave Active Hand modal and never races leaveTable", async () => {
    vi.useFakeTimers();
    try {
      const baseSeat = makeRoom().seats[0];
      const waitingTurnRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatId: "seat-1",
        mySeatIndex: 1,
        phase: "player_turn",
        activeSeatIndex: 0,
        revision: 40,
        roundNumber: 3,
        dealer: {
          holeRevealed: false,
          cards: [
            { id: "d1", faceDown: true },
            { id: "d2", rank: "6", suit: "spades", faceDown: false },
          ],
        },
        seats: [
          {
            ...baseSeat,
            id: "seat-0",
            name: "alice",
            displayName: "Alice",
            isMine: false,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r3-s0-h1",
                cards: [
                  { id: "a1", rank: "10", suit: "diamonds" },
                  { id: "a2", rank: "4", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
          {
            ...baseSeat,
            id: "seat-1",
            name: "bob",
            displayName: "Bob",
            isMine: true,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r3-s1-h1",
                cards: [
                  { id: "b1", rank: "5", suit: "hearts" },
                  { id: "b2", rank: "6", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
        ],
        actionTokens: { double: "tok-dbl-40" },
      });

      const myTurnRoom = makeRoom({
        ...waitingTurnRoom,
        revision: 41,
        activeSeatIndex: 1,
        seats: [
          {
            ...waitingTurnRoom.seats[0],
            hands: [{ ...waitingTurnRoom.seats[0].hands[0], status: "stood" }],
          },
          waitingTurnRoom.seats[1],
        ],
        actionTokens: { double: "tok-dbl-41" },
      });

      apiMocks.sendRoomCommand.mockResolvedValue({ ...myTurnRoom, revision: 42 });

      const { rerender } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Navbar />
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={waitingTurnRoom} />}
              />
              <Route path="/play" element={<div>Play Screen</div>} />
              <Route path="/" element={<div>Home Screen</div>} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      // 1. Queue Double, then open "Leave Active Hand?" via Game Menu -> Leave Table
      fireEvent.click(screen.getByRole("button", { name: "Double" }));
      expect(screen.getByRole("button", { name: "Undo Double" })).toBeTruthy();

      fireEvent.click(
        screen.getByRole("button", { name: "Game menu and table info" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Leave Table" }));
      expect(
        screen.getByRole("dialog", { name: "Leave Active Hand?" }),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Undo Double" })).toBeNull();

      // Dismiss modal with Stay, re-queue Double, then open modal via guarded Navbar link
      fireEvent.click(screen.getByRole("button", { name: "Stay at Table" }));
      fireEvent.click(screen.getByRole("button", { name: "Double" }));
      expect(screen.getByRole("button", { name: "Undo Double" })).toBeTruthy();

      act(() => {
        expect(appState.requestGuardedNavigation("/")).toBe(false);
      });
      expect(
        screen.getByRole("dialog", { name: "Leave Active Hand?" }),
      ).toBeTruthy();

      // Alice finishes while modal is open -> Bob's turn arrives behind modal, NO double fires!
      rerender(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Navbar />
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={myTurnRoom} />}
              />
              <Route path="/play" element={<div>Play Screen</div>} />
              <Route path="/" element={<div>Home Screen</div>} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

      // Confirm Leave & Go Home -> sends ONLY "leave"
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Leave & Go Home" }));
        await Promise.resolve();
      });

      expect(apiMocks.sendRoomCommand).toHaveBeenCalledTimes(1);
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith("VE21AB", {
        action: "leave",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels an active 650ms queued sweep when Leave Table is opened mid-sweep and sends only leave", async () => {
    vi.useFakeTimers();
    try {
      const baseSeat = makeRoom().seats[0];
      const waitingTurnRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatId: "seat-1",
        mySeatIndex: 1,
        phase: "player_turn",
        activeSeatIndex: 0,
        revision: 45,
        roundNumber: 3,
        dealer: {
          holeRevealed: false,
          cards: [
            { id: "d1", faceDown: true },
            { id: "d2", rank: "6", suit: "spades", faceDown: false },
          ],
        },
        seats: [
          {
            ...baseSeat,
            id: "seat-0",
            name: "alice",
            displayName: "Alice",
            isMine: false,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r3b-s0-h1",
                cards: [
                  { id: "a1", rank: "10", suit: "diamonds" },
                  { id: "a2", rank: "4", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
          {
            ...baseSeat,
            id: "seat-1",
            name: "bob",
            displayName: "Bob",
            isMine: true,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r3b-s1-h1",
                cards: [
                  { id: "b1", rank: "5", suit: "hearts" },
                  { id: "b2", rank: "6", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
        ],
        actionTokens: { double: "tok-dbl-45" },
      });

      const myTurnRoom = makeRoom({
        ...waitingTurnRoom,
        revision: 46,
        activeSeatIndex: 1,
        seats: [
          {
            ...waitingTurnRoom.seats[0],
            hands: [{ ...waitingTurnRoom.seats[0].hands[0], status: "stood" }],
          },
          waitingTurnRoom.seats[1],
        ],
        actionTokens: { double: "tok-dbl-46" },
      });

      apiMocks.sendRoomCommand.mockResolvedValue({ ...myTurnRoom, revision: 47 });

      const { rerender } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={waitingTurnRoom} />}
              />
              <Route path="/play" element={<div>Play Screen</div>} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      // Queue Double, then Alice stands so Bob's 650ms sweep starts
      fireEvent.click(screen.getByRole("button", { name: "Double" }));
      rerender(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={myTurnRoom} />}
              />
              <Route path="/play" element={<div>Play Screen</div>} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );
      expect(
        screen.getByRole("button", { name: "Undo Double" }).getAttribute("data-sweeping"),
      ).toBe("true");

      act(() => {
        vi.advanceTimersByTime(300);
      });

      // Open Game Menu -> Leave Table mid-sweep and confirm Leave Table
      fireEvent.click(
        screen.getByRole("button", { name: "Game menu and table info" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Leave Table" }));
      expect(
        screen.getByRole("dialog", { name: "Leave Active Hand?" }),
      ).toBeTruthy();

      // Advance past original 650ms sweep window before confirming -> Double must NOT fire
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Leave Table" }));
        await Promise.resolve();
      });

      expect(apiMocks.sendRoomCommand).toHaveBeenCalledTimes(1);
      expect(apiMocks.sendRoomCommand).toHaveBeenCalledWith("VE21AB", {
        action: "leave",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels an in-flight 650ms queued sweep when loadError fires from blackjack:removed", () => {
    vi.useFakeTimers();
    try {
      const sock = makeFakeSocket();
      apiMocks.connectBlackjackSocket.mockReset().mockReturnValue(sock);

      const baseSeat = makeRoom().seats[0];
      const waitingTurnRoom = makeRoom({
        mode: "online",
        spectating: false,
        mySeatId: "seat-1",
        mySeatIndex: 1,
        phase: "player_turn",
        activeSeatIndex: 0,
        revision: 50,
        roundNumber: 4,
        dealer: {
          holeRevealed: false,
          cards: [
            { id: "d1", faceDown: true },
            { id: "d2", rank: "7", suit: "spades", faceDown: false },
          ],
        },
        seats: [
          {
            ...baseSeat,
            id: "seat-0",
            name: "alice",
            displayName: "Alice",
            isMine: false,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r4-s0-h1",
                cards: [
                  { id: "a1", rank: "10", suit: "diamonds" },
                  { id: "a2", rank: "5", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
          {
            ...baseSeat,
            id: "seat-1",
            name: "bob",
            displayName: "Bob",
            isMine: true,
            bankroll: 950,
            bet: 50,
            betLocked: true,
            hands: [
              {
                id: "r4-s1-h1",
                cards: [
                  { id: "b1", rank: "9", suit: "hearts" },
                  { id: "b2", rank: "2", suit: "clubs" },
                ],
                wager: 50,
                status: "active",
                isSplit: false,
                isDoubled: false,
              },
            ],
          },
        ],
        actionTokens: { hit: "tok-hit-50" },
      });

      const myTurnRoom = makeRoom({
        ...waitingTurnRoom,
        revision: 51,
        activeSeatIndex: 1,
        seats: [
          {
            ...waitingTurnRoom.seats[0],
            hands: [{ ...waitingTurnRoom.seats[0].hands[0], status: "stood" }],
          },
          waitingTurnRoom.seats[1],
        ],
        actionTokens: { hit: "tok-hit-51" },
      });

      const { rerender } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={waitingTurnRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      // Queue Hit and start 650ms sweep
      fireEvent.click(screen.getByRole("button", { name: "Hit" }));
      rerender(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route
                path="/room/:code"
                element={<TablePage serverRoom={myTurnRoom} />}
              />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );
      expect(
        screen.getByRole("button", { name: "Undo Hit" }).getAttribute("data-sweeping"),
      ).toBe("true");

      act(() => {
        vi.advanceTimersByTime(300);
      });

      // Host kicks Bob mid-sweep -> renders TABLE UNAVAILABLE and MUST cancel the 650ms timer
      act(() => {
        sock.handlers.get("blackjack:removed")?.({
          code: "VE21AB",
          reason: "removed_by_host",
        });
      });

      expect(screen.getByRole("alert").textContent).toContain(
        "The host removed you from this table.",
      );

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();
      expect(appState.pushToast).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides ArtistSignatureLink on multi-seat tables at 769px-960px so Seat 4 is unobstructed", () => {
    const css = readFileSync(
      resolve(__dirname, "../styles/table.css"),
      "utf8",
    );
    expect(css).toMatch(
      /@media \(min-width: 769px\) and \(max-width: 960px\)\s*\{[\s\S]*?\.table-arena\[data-online="true"\]\s*>\s*\.artist-signature-link\s*\{\s*display:\s*none;\s*\}/,
    );

    const baseSeat = makeRoom().seats[0];
    const sixSeats = ["You", "Claire", "Marcus", "Luna", "Theo", "Nora"].map(
      (name, idx) => ({
        ...baseSeat,
        id: `seat-${idx}`,
        name: name.toLowerCase(),
        displayName: name,
        isMine: idx === 0,
      }),
    );
    const sixSeatRoom = makeRoom({
      mode: "online",
      capacity: 6,
      spectating: false,
      mySeatId: "seat-0",
      mySeatIndex: 0,
      seats: sixSeats,
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={sixSeatRoom} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(
      container.querySelector('.table-arena[data-online="true"] > .artist-signature-link'),
    ).toBeTruthy();
    expect(
      container.querySelector('.online-seats-stage[data-peer-count="5"] .peer-seat-slot[data-peer-slot="4"]'),
    ).toBeTruthy();
  });

  it("matches desktop [data-peer-count] specificity on tablet so 2-to-5-seat grids stay balanced", () => {
    const css = readFileSync(
      resolve(__dirname, "../styles/table.css"),
      "utf8",
    );
    const tabletMatch = css.match(
      /@media \(min-width: 769px\) and \(max-width: 960px\)\s*\{([\s\S]*?)\n\}\s*\n\s*@media \(max-width: 768px\)/,
    );
    expect(tabletMatch).toBeTruthy();
    const tabletBlock = tabletMatch![1];

    // Specificity-matched column tracks for 1..5 peers inside tablet media query
    expect(tabletBlock).toMatch(
      /\.online-seats-stage\[data-peer-count="1"\]\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/,
    );
    expect(tabletBlock).toMatch(
      /\.online-seats-stage\[data-peer-count="2"\]\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/,
    );
    expect(tabletBlock).toMatch(
      /\.online-seats-stage\[data-peer-count="3"\]\s*\{\s*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/,
    );
    expect(tabletBlock).toMatch(
      /\.online-seats-stage\[data-peer-count="4"\],\s*\.online-seats-stage\[data-peer-count="5"\]\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1\.38fr\)\s+minmax\(0,\s*1fr\);/,
    );

    // 1-3 peer tables span .player-zone across full bottom row; only 4 & 5 peer tables
    // place .player-zone into col 2 row 2 and explicitly position peer slots in 2x3 ring
    expect(tabletBlock).toMatch(
      /\.online-seats-stage\s*>\s*\.player-zone\s*\{\s*grid-column:\s*1\s*\/\s*-1;/,
    );
    expect(tabletBlock).not.toMatch(
      /\.online-seats-stage\s*>\s*\.peer-seat-slot\[data-peer-slot=/,
    );
    expect(tabletBlock).toMatch(
      /\.online-seats-stage\[data-peer-count="4"\]\s*>\s*\.peer-seat-slot\[data-peer-slot="2"\]\s*\{\s*grid-column:\s*3;\s*grid-row:\s*1;\s*\}/,
    );
    expect(tabletBlock).toMatch(
      /\.online-seats-stage\[data-peer-count="4"\]\s*>\s*\.peer-seat-slot\[data-peer-slot="3"\]\s*\{\s*grid-column:\s*3;\s*grid-row:\s*2;\s*\}/,
    );
    expect(tabletBlock).toMatch(
      /\.online-seats-stage\[data-peer-count="4"\]\s*>\s*\.player-zone,\s*\.online-seats-stage\[data-peer-count="5"\]\s*>\s*\.player-zone\s*\{\s*grid-column:\s*2;\s*grid-row:\s*2;\s*\}/,
    );

    const baseSeat = makeRoom().seats[0];
    for (const peerCount of [1, 2, 3, 4]) {
      const seats = Array.from({ length: peerCount + 1 }, (_, idx) => ({
        ...baseSeat,
        id: `seat-${idx}`,
        name: `player${idx}`,
        displayName: idx === 0 ? "You" : `Bot ${idx}`,
        isMine: idx === 0,
        isBot: idx > 0,
      }));
      const room = makeRoom({
        mode: "online",
        capacity: 6,
        spectating: false,
        mySeatId: "seat-0",
        mySeatIndex: 0,
        seats,
      });
      const { container, unmount } = render(
        <ThemeProvider>
          <MemoryRouter initialEntries={["/room/VE21AB"]}>
            <Routes>
              <Route path="/room/:code" element={<TablePage serverRoom={room} />} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>,
      );

      expect(
        container.querySelector(`.online-seats-stage[data-peer-count="${peerCount}"]`),
      ).toBeTruthy();
      expect(
        container.querySelectorAll(".online-seats-stage > .peer-seat-slot"),
      ).toHaveLength(peerCount);
      unmount();
    }
  });

  it("compacts upper-right table controls on tablet so spectators never overlap the dealer header", () => {
    const css = readFileSync(
      resolve(__dirname, "../styles/table.css"),
      "utf8",
    );
    const tabletMatch = css.match(
      /@media \(min-width: 769px\) and \(max-width: 960px\)\s*\{([\s\S]*?)\n\}\s*\n\s*@media \(max-width: 768px\)/,
    );
    expect(tabletMatch).toBeTruthy();
    const tabletBlock = tabletMatch![1];

    // Higher specificity (.table-arena .table-quadrant-controls) preserves tight right/gap
    // even when @media (min-width: 769px) and (max-height: 1030px) also matches
    expect(tabletBlock).toMatch(
      /\.table-arena\s+\.table-quadrant-controls\s*\{\s*right:\s*14px;\s*gap:\s*6px;\s*\}/,
    );
    expect(tabletBlock).toMatch(
      /\.table-quadrant-controls\s+\.past-bets-pill-full\s*\{\s*display:\s*none;\s*\}/,
    );
    expect(tabletBlock).toMatch(
      /\.table-quadrant-controls\s+\.past-bets-pill-short\s*\{\s*display:\s*block;/,
    );
    expect(tabletBlock).toMatch(
      /\.table-quadrant-controls\s+\.table-icon-btn\s*\{\s*width:\s*32px;\s*height:\s*32px;/,
    );
    expect(tabletBlock).toMatch(
      /\.table-quadrant-controls\s+\.table-spectators-btn\s*\{\s*height:\s*32px;/,
    );

    const baseSeat = makeRoom().seats[0];
    const spectatorTable = makeRoom({
      mode: "online",
      spectating: true,
      phase: "player_turn",
      dealer: {
        holeRevealed: false,
        cards: [
          { id: "d1", faceDown: true },
          { id: "d2", rank: "10", suit: "spades", faceDown: false },
        ],
      },
      seats: [
        {
          ...baseSeat,
          hands: [
            {
              id: "h-spec",
              cards: [
                { id: "p1", rank: "9", suit: "hearts" },
                { id: "p2", rank: "8", suit: "clubs" },
              ],
              wager: 50,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
      spectators: {
        users: [{ name: "Watcher", icon: "eye", you: true }],
        guestCount: 2,
      },
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={spectatorTable} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(
      container.querySelector(".table-arena .table-quadrant-controls .past-bets-pill-short")?.textContent,
    ).toBe("Bets");
    expect(
      container.querySelector(".table-quadrant-controls .table-spectators-btn"),
    ).toBeTruthy();
    expect(
      container.querySelector(".dealer-seat-header .dealer-score-pill")?.textContent,
    ).toBe("Showing 10");
  });

  it("shows Seat 0 locked-bet, active-turn ring, and split-hand highlights to spectators while keeping controls disabled", () => {
    const baseSeat = makeRoom().seats[0];
    const peerSeat = {
      ...baseSeat,
      id: "seat-1",
      name: "claire",
      displayName: "Claire",
      bet: 50,
      betLocked: true,
      hands: [
        {
          id: "s1-h0",
          cards: [
            { id: "c1", rank: "10" as const, suit: "clubs" as const },
            { id: "c2", rank: "7" as const, suit: "hearts" as const },
          ],
          wager: 50,
          status: "active" as const,
          isSplit: false,
          isDoubled: false,
        },
      ],
    };

    // 1. Betting phase: unlocked -> locked bet visual on Seat 0
    const bettingUnlocked = makeRoom({
      mode: "online",
      spectating: true,
      mySeatId: null,
      mySeatIndex: null,
      phase: "betting",
      revision: 10,
      seats: [
        { ...baseSeat, id: "seat-0", displayName: "Host", bet: 50, betLocked: false },
        { ...peerSeat, hands: [] },
      ],
    });

    const { container, rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={bettingUnlocked} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const seat0Badge = () =>
      container.querySelector(".player-zone .player-seat-badge");
    const wagerCircle = () =>
      container.querySelector(".player-zone .wager-circle");

    expect(wagerCircle()?.classList.contains("wager-circle-filled")).toBe(true);
    expect(wagerCircle()?.classList.contains("wager-circle-locked")).toBe(false);
    expect(seat0Badge()?.getAttribute("data-active")).toBe("false");
    expect(screen.queryByRole("group", { name: "Parlor chip denominations" })).toBeNull();

    const bettingLocked = makeRoom({
      ...bettingUnlocked,
      revision: 11,
      seats: [
        { ...baseSeat, id: "seat-0", displayName: "Host", bet: 50, betLocked: true },
        { ...peerSeat, hands: [] },
      ],
    });

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={bettingLocked} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(wagerCircle()?.classList.contains("wager-circle-locked")).toBe(true);
    expect(seat0Badge()?.getAttribute("data-active")).toBe("false");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bet" })).toBeNull();

    // 2. Player turn: Seat 0 acting on split hand 0
    const seat0SplitHand0Turn = makeRoom({
      mode: "online",
      spectating: true,
      mySeatId: null,
      mySeatIndex: null,
      phase: "player_turn",
      activeSeatIndex: 0,
      revision: 12,
      dealer: {
        holeRevealed: false,
        cards: [
          { id: "d1", faceDown: true },
          { id: "d2", rank: "6", suit: "spades", faceDown: false },
        ],
      },
      seats: [
        {
          ...baseSeat,
          id: "seat-0",
          displayName: "Host",
          bet: 50,
          betLocked: true,
          activeHandIndex: 0,
          hands: [
            {
              id: "s0-h0",
              cards: [
                { id: "a1", rank: "8", suit: "spades" },
                { id: "a2", rank: "3", suit: "diamonds" },
              ],
              wager: 50,
              status: "active",
              isSplit: true,
              isDoubled: false,
            },
            {
              id: "s0-h1",
              cards: [
                { id: "a3", rank: "8", suit: "hearts" },
                { id: "a4", rank: "5", suit: "clubs" },
              ],
              wager: 50,
              status: "active",
              isSplit: true,
              isDoubled: false,
            },
          ],
        },
        peerSeat,
      ],
      actionTokens: { hit: "tok-h", stand: "tok-s", double: "tok-d", split: "tok-p" },
    });

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={seat0SplitHand0Turn} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(seat0Badge()?.getAttribute("data-active")).toBe("true");
    expect(seat0Badge()?.getAttribute("aria-current")).toBe("step");
    let handPanels = container.querySelectorAll(".player-zone .hand-panel");
    expect(handPanels).toHaveLength(2);
    expect(handPanels[0].classList.contains("hand-panel-active")).toBe(true);
    expect(handPanels[0].getAttribute("data-active")).toBe("true");
    expect(handPanels[0].querySelector(".score-pill-active")).toBeTruthy();
    expect(handPanels[1].classList.contains("hand-panel-inactive")).toBe(true);
    expect(handPanels[1].getAttribute("data-active")).toBe("false");

    // Interactive player buttons and keyboard shortcuts remain strictly disabled
    expect(screen.queryByRole("button", { name: "Hit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stand" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Double" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Split" })).toBeNull();
    fireEvent.keyDown(window, { key: "h" });
    fireEvent.keyDown(window, { key: "s" });
    fireEvent.keyDown(window, { key: "d" });
    fireEvent.keyDown(window, { key: "p" });
    expect(apiMocks.sendRoomCommand).not.toHaveBeenCalled();

    // 3. Seat 0 advances to split hand 1
    const seat0SplitHand1Turn = makeRoom({
      ...seat0SplitHand0Turn,
      revision: 13,
      seats: [
        {
          ...seat0SplitHand0Turn.seats[0],
          activeHandIndex: 1,
          hands: [
            { ...seat0SplitHand0Turn.seats[0].hands[0], status: "stood" },
            seat0SplitHand0Turn.seats[0].hands[1],
          ],
        },
        peerSeat,
      ],
    });

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={seat0SplitHand1Turn} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(seat0Badge()?.getAttribute("data-active")).toBe("true");
    handPanels = container.querySelectorAll(".player-zone .hand-panel");
    expect(handPanels[0].classList.contains("hand-panel-inactive")).toBe(true);
    expect(handPanels[1].classList.contains("hand-panel-active")).toBe(true);
    expect(handPanels[1].querySelector(".score-pill-active")).toBeTruthy();

    // 4. Turn moves to Seat 1: Seat 0 deactivates, Seat 1 activates
    const seat1Turn = makeRoom({
      ...seat0SplitHand1Turn,
      revision: 14,
      activeSeatIndex: 1,
      seats: [
        {
          ...seat0SplitHand1Turn.seats[0],
          hands: [
            { ...seat0SplitHand1Turn.seats[0].hands[0], status: "stood" },
            { ...seat0SplitHand1Turn.seats[0].hands[1], status: "stood" },
          ],
        },
        peerSeat,
      ],
    });

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/room/VE21AB"]}>
          <Routes>
            <Route
              path="/room/:code"
              element={<TablePage serverRoom={seat1Turn} />}
            />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(seat0Badge()?.getAttribute("data-active")).toBe("false");
    handPanels = container.querySelectorAll(".player-zone .hand-panel");
    expect(handPanels[0].classList.contains("hand-panel-active")).toBe(false);
    expect(handPanels[0].classList.contains("hand-panel-inactive")).toBe(false);
    expect(handPanels[1].classList.contains("hand-panel-active")).toBe(false);
    expect(handPanels[1].classList.contains("hand-panel-inactive")).toBe(false);
    expect(
      container
        .querySelector('.peer-seat-slot[data-peer-slot="0"] .player-seat-badge')
        ?.getAttribute("data-active"),
    ).toBe("true");
  });
});
