import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BankrollHud } from "../components/BankrollHud";
import { CreateGame } from "./CreateGame";
import { Home } from "./Home";
import type { ServerRoomView, WalletState } from "../lib/blackjackApi";

const appState = vi.hoisted(() => ({
  user: null as {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    profileIcon: string;
    memberSince: string;
  } | null,
  authLoading: false,
  walletLoading: false,
  wallet: null as WalletState | null,
  claimDaily: vi.fn(),
  refreshWallet: vi.fn(),
  setWalletFromServer: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  createSoloRoom: vi.fn(),
  createOnlineLobby: vi.fn(),
}));

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

vi.mock("../lib/blackjackApi", () => ({
  createSoloRoom: apiMocks.createSoloRoom,
  createOnlineLobby: apiMocks.createOnlineLobby,
}));

beforeEach(() => {
  appState.user = null;
  appState.authLoading = false;
  appState.walletLoading = false;
  appState.wallet = null;
  appState.claimDaily.mockReset().mockResolvedValue(null);
  appState.refreshWallet.mockReset().mockResolvedValue(undefined);
  appState.setWalletFromServer.mockReset();
  apiMocks.createSoloRoom.mockReset();
  apiMocks.createOnlineLobby.mockReset();
});

describe("BankrollHud & Home Daily $1,000 button", () => {
  it("renders guest $1,000 bankroll plaque and a disabled normal Daily $1,000 button on Home", () => {
    appState.wallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    render(
      <MemoryRouter>
        <BankrollHud />
        <Home />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("Bankroll $1,000")).toBeTruthy();
    const dailyBtn = screen.getByRole("button", {
      name: "Daily $1,000",
    }) as HTMLButtonElement;
    expect(dailyBtn.disabled).toBe(true);
    expect(dailyBtn.className).not.toContain("btn-gold");
  });

  it("renders a gold enabled Daily $1,000 button for signed-in users and disables it once claimed", async () => {
    appState.user = {
      id: "1",
      name: "shmemcat",
      email: "a@b.com",
      emailVerified: true,
      profileIcon: "sparkles",
      memberSince: "",
    };
    appState.wallet = {
      balance: 5000,
      balanceCents: 500000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    const { rerender } = render(
      <MemoryRouter>
        <BankrollHud />
        <Home />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("Bankroll $5,000")).toBeTruthy();
    const dailyBtn = screen.getByRole("button", {
      name: "Daily $1,000",
    }) as HTMLButtonElement;
    expect(dailyBtn.disabled).toBe(false);
    expect(dailyBtn.className).toContain("btn-gold");

    fireEvent.click(dailyBtn);
    await waitFor(() => {
      expect(appState.claimDaily).toHaveBeenCalledTimes(1);
    });

    appState.wallet = {
      ...appState.wallet,
      balance: 6000,
      balanceCents: 600000,
      dailyAvailable: false,
      lastDailyClaimDate: "2026-12-27",
    };
    rerender(
      <MemoryRouter>
        <BankrollHud />
        <Home />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("Bankroll $6,000")).toBeTruthy();
    const claimedBtn = screen.getByRole("button", {
      name: "Daily $1,000",
    }) as HTMLButtonElement;
    expect(claimedBtn.disabled).toBe(true);
    expect(claimedBtn.className).not.toContain("btn-gold");
  });

  it("shows a loading placeholder instead of flashing $5,000 while auth or wallet sync is in flight", () => {
    appState.user = {
      id: "1",
      name: "Alice",
      email: "alice@example.com",
      emailVerified: true,
      profileIcon: "crown",
      memberSince: "",
    };
    appState.wallet = null;
    appState.authLoading = false;
    appState.walletLoading = true;

    const { rerender } = render(
      <MemoryRouter>
        <BankrollHud />
      </MemoryRouter>,
    );

    const loadingPlaque = screen.getByLabelText("Bankroll loading");
    expect(loadingPlaque.getAttribute("aria-busy")).toBe("true");
    expect(loadingPlaque.textContent).toBe("—");
    expect(screen.queryByText("$5,000")).toBeNull();

    // When real wallet arrives, it displays immediately without flashing $5,000 or pulsing
    appState.walletLoading = false;
    appState.wallet = {
      balance: 12500,
      balanceCents: 1250000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    rerender(
      <MemoryRouter>
        <BankrollHud />
      </MemoryRouter>,
    );

    const loadedPlaque = screen.getByLabelText("Bankroll $12,500");
    expect(loadedPlaque.textContent).toBe("$12,500");
    expect(loadedPlaque.className).not.toContain("bankroll-plaque-pulse");
  });
});

describe("CreateGame (Solo / Versus Bots / Online without Starting Bankroll)", () => {
  it("shows Solo, Versus Bots (with 1-5 bot picker), and Online with no Starting Bankroll field", async () => {
    appState.user = {
      id: "1",
      name: "shmemcat",
      email: "a@b.com",
      emailVerified: true,
      profileIcon: "sparkles",
      memberSince: "",
    };
    appState.wallet = {
      balance: 5000,
      balanceCents: 500000,
      isGuest: false,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: "2026-12-27",
    };
    apiMocks.createSoloRoom.mockResolvedValueOnce({
      code: "BOT123",
      mode: "solo",
      botCount: 4,
    } as ServerRoomView);

    render(
      <MemoryRouter initialEntries={["/game/create"]}>
        <Routes>
          <Route path="/game/create" element={<CreateGame />} />
          <Route path="/room/:code" element={<div>ROOM BOT123</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByText("Starting Bankroll")).toBeNull();
    expect(screen.queryByRole("button", { name: "4 Bots" })).toBeNull();

    // Selecting Versus Bots reveals the 1–5 Bots picker
    fireEvent.click(screen.getByLabelText("Versus Bots"));
    const fourBotsBtn = screen.getByRole("button", { name: "4 Bots" });
    fireEvent.click(fourBotsBtn);

    fireEvent.click(screen.getByRole("button", { name: "Start Table" }));
    await waitFor(() => {
      expect(apiMocks.createSoloRoom).toHaveBeenCalledWith(4);
      expect(screen.getByText("ROOM BOT123")).toBeTruthy();
    });
  });

  it("creates a drop-in Online table directly to /room/:code without a waiting lobby", async () => {
    appState.wallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    apiMocks.createOnlineLobby.mockResolvedValueOnce({
      code: "ONL999",
      mode: "online",
    } as ServerRoomView);

    render(
      <MemoryRouter initialEntries={["/game/create"]}>
        <Routes>
          <Route path="/game/create" element={<CreateGame />} />
          <Route path="/room/:code" element={<div>ONLINE ONL999</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByLabelText("Online"));
    expect(screen.queryByRole("button", { name: "2 Bots" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Table" }));

    await waitFor(() => {
      expect(apiMocks.createOnlineLobby).toHaveBeenCalledTimes(1);
      expect(screen.getByText("ONLINE ONL999")).toBeTruthy();
    });
  });

  it("refreshes wallet on mount in Home and CreateGame", () => {
    render(
      <MemoryRouter>
        <Home />
      </MemoryRouter>,
    );
    expect(appState.refreshWallet).toHaveBeenCalledTimes(1);

    appState.refreshWallet.mockClear();
    render(
      <MemoryRouter initialEntries={["/game/create"]}>
        <Routes>
          <Route path="/game/create" element={<CreateGame />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(appState.refreshWallet).toHaveBeenCalledTimes(1);
  });
});
