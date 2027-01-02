import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSession } from "../lib/account";
import {
  AppProvider,
  musicAchievementStorageKey,
  useApp,
} from "./AppContext";

const accountMocks = vi.hoisted(() => ({
  session: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  updateProfile: vi.fn(),
  deleteAccount: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  claimDailyBonus: vi.fn(),
  fetchWallet: vi.fn(),
  invalidateBlackjackSession: vi.fn(),
  syncGameSession: vi.fn(),
  unlockServerAchievement: vi.fn(),
}));

vi.mock("../lib/account", () => ({
  accountClient: accountMocks,
}));

vi.mock("../lib/blackjackApi", () => ({
  ACHIEVEMENT_UPDATED_EVENT: "blackjack:achievements-updated",
  claimDailyBonus: apiMocks.claimDailyBonus,
  fetchWallet: apiMocks.fetchWallet,
  invalidateBlackjackSession: apiMocks.invalidateBlackjackSession,
  syncGameSession: apiMocks.syncGameSession,
  unlockServerAchievement: apiMocks.unlockServerAchievement,
}));

vi.mock("../lib/musicPlayback", () => ({
  requestMusicPlayback: vi.fn(() => () => {}),
  shuffleMusicRotation: vi.fn(() => ["track.mp3"]),
}));

const aliceSession: AccountSession = {
  user: {
    id: "alice-1",
    name: "Alice",
    profile_icon: "crown",
    card_backs: { blackjack: "velvet-martini" },
    card_back_display: { blackjack: "players" },
    turn_sound: { blackjack: false },
    turn_sound_options: { blackjack: { sound: "ding", volume: 0.4 } },
  },
  csrf_token: "csrf-alice",
};

const bobSession: AccountSession = {
  user: {
    id: "bob-2",
    name: "Bob",
    profile_icon: "cat",
  },
  csrf_token: "csrf-bob",
};

function wrapper({ children }: { children: ReactNode }) {
  return <AppProvider>{children}</AppProvider>;
}

beforeEach(() => {
  accountMocks.session.mockReset().mockResolvedValue(aliceSession);
  accountMocks.login.mockReset();
  accountMocks.logout.mockReset();
  accountMocks.updateProfile.mockReset().mockResolvedValue(aliceSession);
  accountMocks.deleteAccount
    .mockReset()
    .mockResolvedValue({ user: null, csrf_token: "csrf-after-delete" });
  apiMocks.claimDailyBonus.mockReset();
  apiMocks.fetchWallet.mockReset().mockResolvedValue({
    balance: 1000,
    balanceCents: 100000,
    isGuest: true,
    dailyAvailable: false,
    dailyAmount: 1000,
    lastDailyClaimDate: null,
  });
  apiMocks.invalidateBlackjackSession.mockReset();
  apiMocks.syncGameSession
    .mockReset()
    .mockResolvedValue({ csrf_token: "game-csrf", accounts_enabled: true });
  apiMocks.unlockServerAchievement
    .mockReset()
    .mockResolvedValue({ unlocks: ["geezer"] });
});

describe("AppContext", () => {
  it("hydrates blackjack card_back and turn_sound from Cards session and syncs updates", async () => {
    const { result } = renderHook(() => useApp(), { wrapper });

    await waitFor(() => expect(result.current.user?.id).toBe("alice-1"));
    expect(result.current.options.cardBack).toBe("velvet-martini");
    expect(result.current.options.cardBackDisplay).toBe("host");
    expect(result.current.options.turnSoundEnabled).toBe(false);
    expect(result.current.options.turnSoundChoice).toBe("ding");
    expect(result.current.options.turnSoundVolume).toBe(0.4);

    act(() => {
      result.current.updateOptions({
        cardBack: "crown-crest",
        cardBackDisplay: "mine",
      });
    });

    await waitFor(() => {
      expect(accountMocks.updateProfile).toHaveBeenCalledWith(
        {
          card_back: {
            game: "blackjack",
            design: "crown-crest",
            display: "uniform",
          },
        },
        "csrf-alice",
      );
    });

    act(() => {
      result.current.updateOptions({
        turnSoundEnabled: true,
        turnSoundChoice: "chime",
      });
    });

    await waitFor(() => {
      expect(accountMocks.updateProfile).toHaveBeenCalledWith(
        {
          turn_sound: {
            game: "blackjack",
            enabled: true,
            sound: "chime",
            volume: 0.4,
          },
        },
        "csrf-alice",
      );
    });
  });

  it("blocks updateProfile and deleteAccount when another tab switched the active user", async () => {
    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe("alice-1"));

    // Another tab switched session to Bob before Alice clicks Save
    accountMocks.session.mockResolvedValueOnce(bobSession);
    let profileError: unknown;
    await act(async () => {
      try {
        await result.current.updateProfile({ profileIcon: "owl" });
      } catch (err) {
        profileError = err;
      }
    });
    expect((profileError as Error)?.message).toContain("Your account changed");
    expect(accountMocks.updateProfile).not.toHaveBeenCalled();

    await waitFor(() => expect(result.current.user?.id).toBe("bob-2"));

    // Another tab signed out before Bob confirms deletion
    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });
    let deleteError: unknown;
    await act(async () => {
      try {
        await result.current.deleteAccount("pw");
      } catch (err) {
        deleteError = err;
      }
    });
    expect((deleteError as Error)?.message).toContain("Your account changed");
    expect(accountMocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("queues geezer music-off unlock in localStorage and retries on focus until synced", async () => {
    apiMocks.unlockServerAchievement.mockRejectedValueOnce(
      new Error("Temporary offline"),
    );

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe("alice-1"));

    act(() => {
      result.current.setMusicVolume(0);
    });

    const key = musicAchievementStorageKey("alice-1");
    await waitFor(() => {
      expect(apiMocks.unlockServerAchievement).toHaveBeenCalledWith(
        "geezer",
        "alice-1",
      );
    });
    // Still queued in localStorage because the first call failed
    expect(localStorage.getItem(key)).toBe("true");

    // Retry succeeds on focus
    apiMocks.unlockServerAchievement.mockResolvedValueOnce({
      unlocks: ["geezer"],
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(localStorage.getItem(key)).toBeNull();
    });
    expect(apiMocks.unlockServerAchievement).toHaveBeenCalledTimes(2);
  });

  it("ignores non-persisted initial pageshow events and refreshes on persisted bfcache restores", async () => {
    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe("alice-1"));
    expect(accountMocks.session).toHaveBeenCalledTimes(1);

    const initialPageShow = new Event("pageshow");
    Object.defineProperty(initialPageShow, "persisted", { value: false });
    act(() => {
      window.dispatchEvent(initialPageShow);
    });
    expect(accountMocks.session).toHaveBeenCalledTimes(1);

    const bfcachePageShow = new Event("pageshow");
    Object.defineProperty(bfcachePageShow, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(bfcachePageShow);
    });
    await waitFor(() => expect(accountMocks.session).toHaveBeenCalledTimes(2));
  });

  it("defaults showPracticeStrategyChart to false and persists changes in localStorage", async () => {
    localStorage.removeItem("blackjack.options.v1");
    const { result, unmount } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe("alice-1"));

    expect(result.current.options.showPracticeStrategyChart).toBe(false);

    act(() => {
      result.current.updateOptions({ showPracticeStrategyChart: true });
    });

    expect(result.current.options.showPracticeStrategyChart).toBe(true);
    await waitFor(() => {
      const saved = JSON.parse(
        localStorage.getItem("blackjack.options.v1") ?? "{}",
      );
      expect(saved.showPracticeStrategyChart).toBe(true);
    });

    unmount();

    const { result: reloaded } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => expect(reloaded.current.user?.id).toBe("alice-1"));
    expect(reloaded.current.options.showPracticeStrategyChart).toBe(true);
  });

  it("clears stale wallet immediately on sign-out, account switch, and deleteAccount", async () => {
    const aliceWallet = {
      balance: 12500,
      balanceCents: 1250000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice",
      accounts_enabled: true,
      wallet: aliceWallet,
    });

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => expect(result.current.wallet?.balance).toBe(12500));

    // Sign out when syncGameSession fails -> stale wallet must be cleared to null
    accountMocks.logout.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });
    apiMocks.syncGameSession.mockRejectedValueOnce(new Error("offline"));

    await act(async () => {
      await result.current.signOut();
    });
    expect(result.current.user).toBeNull();
    expect(result.current.wallet).toBeNull();

    // Sign back in as Alice with wallet, then deleteAccount refreshes wallet directly
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice-2",
      accounts_enabled: true,
      wallet: aliceWallet,
    });
    accountMocks.login.mockResolvedValueOnce(aliceSession);
    await act(async () => {
      await result.current.signIn("Alice", "secret");
    });
    await waitFor(() => expect(result.current.wallet?.balance).toBe(12500));

    apiMocks.fetchWallet.mockResolvedValueOnce({
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    });
    await act(async () => {
      await result.current.deleteAccount("secret");
    });
    expect(apiMocks.fetchWallet).toHaveBeenCalledTimes(1);
    expect(result.current.wallet?.balance).toBe(1000);
    expect(result.current.wallet?.isGuest).toBe(true);
  });

  it("formats fractional Daily $1,000 balance with trailing cent zero in toast", async () => {
    apiMocks.claimDailyBonus.mockResolvedValueOnce({
      wallet: {
        balance: 1012.5,
        balanceCents: 101250,
        isGuest: false,
        dailyAvailable: false,
        dailyAmount: 1000,
        lastDailyClaimDate: "2026-12-27",
      },
    });

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe("alice-1"));

    await act(async () => {
      await result.current.claimDaily();
    });

    const dailyToast = result.current.toasts.find(
      (t) => t.title === "Daily $1,000 claimed",
    );
    expect(dailyToast?.message).toBe("Bankroll is now $1,012.50.");
  });

  it("skips refreshWallet while authLoading or authWorking and discards stale responses across auth transitions", async () => {
    let resolveSession!: (sess: AccountSession) => void;
    accountMocks.session.mockReset().mockImplementationOnce(
      () =>
        new Promise<AccountSession>((resolve) => {
          resolveSession = resolve;
        }),
    );

    const aliceWallet = {
      balance: 12000,
      balanceCents: 1200000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    const guestWallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice",
      accounts_enabled: true,
      wallet: aliceWallet,
    });

    const { result } = renderHook(() => useApp(), { wrapper });

    // While initial authLoading is true, refreshWallet must skip and walletLoading stays true
    expect(result.current.authLoading).toBe(true);
    expect(result.current.walletLoading).toBe(true);
    await act(async () => {
      await result.current.refreshWallet();
    });
    expect(apiMocks.fetchWallet).not.toHaveBeenCalled();

    // Resolve initial Alice session -> wallet loads and walletLoading finishes
    await act(async () => {
      resolveSession(aliceSession);
    });
    await waitFor(() => {
      expect(result.current.authLoading).toBe(false);
      expect(result.current.walletLoading).toBe(false);
      expect(result.current.wallet?.balance).toBe(12000);
    });

    // Start an in-flight refreshWallet() for Alice that resolves slowly
    let resolveStaleAliceWallet!: (w: typeof aliceWallet) => void;
    apiMocks.fetchWallet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStaleAliceWallet = resolve;
        }),
    );

    let staleRefreshPromise!: Promise<void>;
    act(() => {
      staleRefreshPromise = result.current.refreshWallet();
    });
    expect(apiMocks.fetchWallet).toHaveBeenCalledTimes(1);

    // Before stale refreshWallet resolves, Alice signs out (and hold syncGameSession open to verify authWorkingRef)
    accountMocks.session.mockResolvedValueOnce(aliceSession);
    accountMocks.logout.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });
    let resolveSignOutSync!: (v: {
      csrf_token: string;
      accounts_enabled: boolean;
      wallet: typeof guestWallet;
    }) => void;
    apiMocks.syncGameSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSignOutSync = resolve;
        }),
    );

    let signOutPromise!: Promise<void>;
    act(() => {
      signOutPromise = result.current.signOut();
    });

    // Wait until logout finished and signOut is now awaiting syncGameSession
    await waitFor(() => {
      expect(apiMocks.syncGameSession).toHaveBeenCalledTimes(2);
    });

    // authWorkingRef must still be true during signOut's syncGameSession -> concurrent refreshWallet skips
    await act(async () => {
      await result.current.refreshWallet();
    });
    expect(apiMocks.fetchWallet).toHaveBeenCalledTimes(1);

    // Finish signOut syncGameSession with guest wallet ($1,000)
    await act(async () => {
      resolveSignOutSync({
        csrf_token: "game-csrf-guest",
        accounts_enabled: true,
        wallet: guestWallet,
      });
      await signOutPromise;
    });
    expect(result.current.user).toBeNull();
    expect(result.current.wallet?.balance).toBe(1000);
    expect(result.current.wallet?.isGuest).toBe(true);

    // Now the stale Alice refreshWallet ($12,000) resolves -> must be discarded!
    await act(async () => {
      resolveStaleAliceWallet(aliceWallet);
      await staleRefreshPromise;
    });
    expect(result.current.wallet?.balance).toBe(1000);
    expect(result.current.wallet?.isGuest).toBe(true);
  });

  it("discards stale signIn syncGameSession wallet update if auth generation advances mid-flight", async () => {
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-initial",
      accounts_enabled: true,
      wallet: {
        balance: 1000,
        balanceCents: 100000,
        isGuest: true,
        dailyAvailable: false,
        dailyAmount: 1000,
        lastDailyClaimDate: null,
      },
    });
    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => expect(result.current.authLoading).toBe(false));

    // Begin signIn for Alice, stall its syncGameSession
    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });
    accountMocks.login.mockResolvedValueOnce(aliceSession);
    let resolveSignInSync!: (v: {
      csrf_token: string;
      accounts_enabled: boolean;
      wallet: {
        balance: number;
        balanceCents: number;
        isGuest: boolean;
        dailyAvailable: boolean;
        dailyAmount: number;
        lastDailyClaimDate: null;
      };
    }) => void;
    apiMocks.syncGameSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSignInSync = resolve;
        }),
    );

    let signInPromise!: Promise<void>;
    act(() => {
      signInPromise = result.current.signIn("Alice", "pw");
    });

    await waitFor(() => {
      expect(apiMocks.syncGameSession).toHaveBeenCalledTimes(2);
    });

    // Another auth transition (signOut) runs before signIn's syncGameSession settles
    accountMocks.session.mockResolvedValueOnce(aliceSession);
    accountMocks.logout.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-2",
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-guest-2",
      accounts_enabled: true,
      wallet: {
        balance: 1000,
        balanceCents: 100000,
        isGuest: true,
        dailyAvailable: false,
        dailyAmount: 1000,
        lastDailyClaimDate: null,
      },
    });

    await act(async () => {
      await result.current.signOut();
    });
    expect(result.current.wallet?.balance).toBe(1000);

    // Late signIn syncGameSession resolves with Alice's $9,999 -> must be ignored!
    await act(async () => {
      resolveSignInSync({
        csrf_token: "game-csrf-alice",
        accounts_enabled: true,
        wallet: {
          balance: 9999,
          balanceCents: 999900,
          isGuest: false,
          dailyAvailable: true,
          dailyAmount: 1000,
          lastDailyClaimDate: null,
        },
      });
      await signInPromise;
    });

    expect(result.current.user).toBeNull();
    expect(result.current.wallet?.balance).toBe(1000);
  });

  it("clears authLoading and walletLoading when signIn succeeds or fails while initial refreshAccount is still in flight", async () => {
    const guestWallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    const aliceWallet = {
      balance: 8500,
      balanceCents: 850000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    // --- Case 1: failed signIn (401) while initial refreshAccount is pending ---
    let resolveInitialSession!: (sess: AccountSession) => void;
    accountMocks.session
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise<AccountSession>((resolve) => {
            resolveInitialSession = resolve;
          }),
      )
      .mockResolvedValueOnce({ user: null, csrf_token: "csrf-guest" });
    accountMocks.login.mockRejectedValueOnce(new Error("Invalid credentials"));
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-guest",
      accounts_enabled: true,
      wallet: guestWallet,
    });

    const failedRender = renderHook(() => useApp(), { wrapper });
    expect(failedRender.result.current.authLoading).toBe(true);
    expect(failedRender.result.current.walletLoading).toBe(true);

    let loginErr: unknown;
    await act(async () => {
      try {
        await failedRender.result.current.signIn("Alice", "wrong-pw");
      } catch (err) {
        loginErr = err;
      }
    });
    expect((loginErr as Error)?.message).toBe("Invalid credentials");

    // Stale initial refreshAccount resolves later and is ignored
    await act(async () => {
      resolveInitialSession({ user: null, csrf_token: "csrf-stale" });
    });

    expect(failedRender.result.current.authLoading).toBe(false);
    expect(failedRender.result.current.walletLoading).toBe(false);
    expect(failedRender.result.current.wallet?.balance).toBe(1000);

    // refreshWallet must work (not silently no-op on wedged authLoadingRef)
    apiMocks.fetchWallet.mockResolvedValueOnce({
      ...guestWallet,
      balance: 1150,
      balanceCents: 115000,
    });
    await act(async () => {
      await failedRender.result.current.refreshWallet();
    });
    expect(apiMocks.fetchWallet).toHaveBeenCalledTimes(1);
    expect(failedRender.result.current.wallet?.balance).toBe(1150);
    failedRender.unmount();

    // --- Case 2: successful signIn while initial refreshAccount is pending ---
    let resolveInitialSession2!: (sess: AccountSession) => void;
    accountMocks.session
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise<AccountSession>((resolve) => {
            resolveInitialSession2 = resolve;
          }),
      )
      .mockResolvedValueOnce({ user: null, csrf_token: "csrf-guest-2" });
    accountMocks.login.mockResolvedValueOnce(aliceSession);
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice",
      accounts_enabled: true,
      wallet: aliceWallet,
    });

    const successRender = renderHook(() => useApp(), { wrapper });
    expect(successRender.result.current.authLoading).toBe(true);

    await act(async () => {
      await successRender.result.current.signIn("Alice", "secret");
    });
    await act(async () => {
      resolveInitialSession2({ user: null, csrf_token: "csrf-stale-2" });
    });

    expect(successRender.result.current.user?.id).toBe("alice-1");
    expect(successRender.result.current.authLoading).toBe(false);
    expect(successRender.result.current.walletLoading).toBe(false);
    expect(successRender.result.current.wallet?.balance).toBe(8500);

    apiMocks.fetchWallet.mockResolvedValueOnce({
      ...aliceWallet,
      balance: 9000,
      balanceCents: 900000,
    });
    await act(async () => {
      await successRender.result.current.refreshWallet();
    });
    expect(apiMocks.fetchWallet).toHaveBeenCalledTimes(2);
    expect(successRender.result.current.wallet?.balance).toBe(9000);
    successRender.unmount();
  });

  it("syncs wallet and clears walletLoading on updateProfile/deleteAccount during initial wallet sync and cross-tab mismatch", async () => {
    const aliceWallet = {
      balance: 6400,
      balanceCents: 640000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    const bobWallet = {
      balance: 3200,
      balanceCents: 320000,
      isGuest: false,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: "2026-12-27",
    };
    const guestWallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    // 1. Initial refreshAccount resolves session (Alice), but stalls on syncGameSession
    let resolveInitialWalletSync!: (v: {
      csrf_token: string;
      accounts_enabled: boolean;
      wallet: typeof aliceWallet;
    }) => void;
    apiMocks.syncGameSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitialWalletSync = resolve;
        }),
    );

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => {
      expect(result.current.user?.id).toBe("alice-1");
      expect(result.current.authLoading).toBe(false);
    });
    expect(result.current.wallet).toBeNull();
    expect(result.current.walletLoading).toBe(true);

    // Same-identity updateProfile runs while initial wallet sync is still in flight
    accountMocks.session.mockResolvedValueOnce(aliceSession);
    accountMocks.updateProfile.mockResolvedValueOnce({
      ...aliceSession,
      user: { ...aliceSession.user!, profile_icon: "owl" },
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice-2",
      accounts_enabled: true,
      wallet: aliceWallet,
    });

    await act(async () => {
      await result.current.updateProfile({ profileIcon: "owl" });
    });

    // Resolve stale initial syncGameSession afterward
    await act(async () => {
      resolveInitialWalletSync({
        csrf_token: "game-csrf-stale",
        accounts_enabled: true,
        wallet: { ...aliceWallet, balance: 111, balanceCents: 11100 },
      });
    });

    expect(result.current.user?.profileIcon).toBe("owl");
    expect(result.current.walletLoading).toBe(false);
    expect(result.current.wallet?.balance).toBe(6400);

    // 2. Cross-tab identity mismatch in updateProfile (Alice -> Bob) hydrates Bob's wallet & clears walletLoading
    accountMocks.session.mockResolvedValueOnce(bobSession);
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-bob",
      accounts_enabled: true,
      wallet: bobWallet,
    });

    let mismatchErr: unknown;
    await act(async () => {
      try {
        await result.current.updateProfile({ profileIcon: "crown" });
      } catch (err) {
        mismatchErr = err;
      }
    });
    expect((mismatchErr as Error)?.message).toContain("Your account changed");
    expect(result.current.user?.id).toBe("bob-2");
    expect(result.current.walletLoading).toBe(false);
    expect(result.current.wallet?.balance).toBe(3200);

    // 3. Cross-tab identity mismatch in deleteAccount (Bob -> Guest) hydrates Guest's wallet & clears walletLoading
    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-guest",
      accounts_enabled: true,
      wallet: guestWallet,
    });

    let deleteMismatchErr: unknown;
    await act(async () => {
      try {
        await result.current.deleteAccount("pw");
      } catch (err) {
        deleteMismatchErr = err;
      }
    });
    expect((deleteMismatchErr as Error)?.message).toContain(
      "Your account changed",
    );
    expect(result.current.user).toBeNull();
    expect(result.current.walletLoading).toBe(false);
    expect(result.current.wallet?.balance).toBe(1000);

    // 4. Wrong-password deleteAccount while wallet is loading still settles walletLoading
    let resolveAliceReSync!: (v: {
      csrf_token: string;
      accounts_enabled: boolean;
      wallet: typeof aliceWallet;
    }) => void;
    accountMocks.session.mockResolvedValueOnce(aliceSession);
    apiMocks.syncGameSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAliceReSync = resolve;
        }),
    );

    act(() => {
      void result.current.refreshAccount();
    });
    await waitFor(() => {
      expect(result.current.user?.id).toBe("alice-1");
      expect(result.current.walletLoading).toBe(true);
    });

    accountMocks.session.mockResolvedValueOnce(aliceSession);
    accountMocks.deleteAccount.mockRejectedValueOnce(
      new Error("Incorrect password"),
    );
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice-recovered",
      accounts_enabled: true,
      wallet: aliceWallet,
    });

    let wrongPwErr: unknown;
    await act(async () => {
      try {
        await result.current.deleteAccount("wrong-password");
      } catch (err) {
        wrongPwErr = err;
      }
    });
    await act(async () => {
      resolveAliceReSync({
        csrf_token: "game-csrf-alice-stale",
        accounts_enabled: true,
        wallet: { ...aliceWallet, balance: 222, balanceCents: 22200 },
      });
    });

    expect((wrongPwErr as Error)?.message).toBe("Incorrect password");
    expect(result.current.walletLoading).toBe(false);
    expect(result.current.wallet?.balance).toBe(6400);
  });

  it("keeps authWorking guard active across overlapping signIn and signOut until both finish", async () => {
    const guestWallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    const aliceWallet = {
      balance: 7777,
      balanceCents: 777700,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-0",
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-0",
      accounts_enabled: true,
      wallet: guestWallet,
    });

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => {
      expect(result.current.authLoading).toBe(false);
      expect(result.current.walletLoading).toBe(false);
    });

    // Start signIn and stall its syncGameSession
    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-1",
    });
    accountMocks.login.mockResolvedValueOnce(aliceSession);
    let resolveSignInSync!: (v: {
      csrf_token: string;
      accounts_enabled: boolean;
      wallet: typeof aliceWallet;
    }) => void;
    apiMocks.syncGameSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSignInSync = resolve;
        }),
    );

    let signInPromise!: Promise<void>;
    act(() => {
      signInPromise = result.current.signIn("Alice", "pw");
    });
    await waitFor(() => expect(apiMocks.syncGameSession).toHaveBeenCalledTimes(2));

    // Start overlapping signOut and stall its syncGameSession
    accountMocks.session.mockResolvedValueOnce(aliceSession);
    accountMocks.logout.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-2",
    });
    let resolveSignOutSync!: (v: {
      csrf_token: string;
      accounts_enabled: boolean;
      wallet: typeof guestWallet;
    }) => void;
    apiMocks.syncGameSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSignOutSync = resolve;
        }),
    );

    let signOutPromise!: Promise<void>;
    act(() => {
      signOutPromise = result.current.signOut();
    });
    await waitFor(() => expect(apiMocks.syncGameSession).toHaveBeenCalledTimes(3));

    // signIn finishes FIRST while signOut is still in flight
    await act(async () => {
      resolveSignInSync({
        csrf_token: "game-csrf-alice",
        accounts_enabled: true,
        wallet: aliceWallet,
      });
      await signInPromise;
    });

    // Counter must STILL be > 0 because signOut hasn't finished yet!
    const sessionCallsBeforeGuardCheck = accountMocks.session.mock.calls.length;
    await act(async () => {
      await result.current.refreshWallet();
      window.dispatchEvent(new Event("focus"));
    });
    expect(apiMocks.fetchWallet).not.toHaveBeenCalled();
    expect(accountMocks.session).toHaveBeenCalledTimes(
      sessionCallsBeforeGuardCheck,
    );

    let busyProfileErr: unknown;
    await act(async () => {
      try {
        await result.current.updateProfile({ profileIcon: "owl" });
      } catch (err) {
        busyProfileErr = err;
      }
    });
    expect((busyProfileErr as Error)?.message).toContain(
      "finish updating",
    );

    // Finish signOut -> counter drops to 0 and guest wallet settles
    await act(async () => {
      resolveSignOutSync({
        csrf_token: "game-csrf-guest-final",
        accounts_enabled: true,
        wallet: guestWallet,
      });
      await signOutPromise;
    });

    expect(result.current.user).toBeNull();
    expect(result.current.authLoading).toBe(false);
    expect(result.current.walletLoading).toBe(false);
    expect(result.current.wallet?.balance).toBe(1000);

    // Once both complete, refreshWallet works normally again
    apiMocks.fetchWallet.mockResolvedValueOnce({
      ...guestWallet,
      balance: 1050,
      balanceCents: 105000,
    });
    await act(async () => {
      await result.current.refreshWallet();
    });
    expect(apiMocks.fetchWallet).toHaveBeenCalledTimes(1);
    expect(result.current.wallet?.balance).toBe(1050);
  });

  it("ignores stale syncAccountOptionPayload session() responses after sign-out and sign-in", async () => {
    const aliceWallet = {
      balance: 5000,
      balanceCents: 500000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    const guestWallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    const bobWallet = {
      balance: 8200,
      balanceCents: 820000,
      isGuest: false,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: "2026-12-27",
    };

    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice-init",
      accounts_enabled: true,
      wallet: aliceWallet,
    });

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => {
      expect(result.current.user?.id).toBe("alice-1");
      expect(result.current.wallet?.balance).toBe(5000);
    });

    // Alice changes card back -> syncAccountOptionPayload("alice-1") stalls on accountClient.session()
    let resolveStaleOptionSession!: (sess: AccountSession) => void;
    accountMocks.session.mockImplementationOnce(
      () =>
        new Promise<AccountSession>((resolve) => {
          resolveStaleOptionSession = resolve;
        }),
    );

    act(() => {
      result.current.updateOptions({ cardBack: "crown-crest" });
    });
    await waitFor(() => expect(accountMocks.session).toHaveBeenCalledTimes(2));

    // Before that option-sync session() resolves, Alice signs out and Bob signs in
    accountMocks.session.mockResolvedValueOnce(aliceSession);
    accountMocks.logout.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-guest",
      accounts_enabled: true,
      wallet: guestWallet,
    });
    await act(async () => {
      await result.current.signOut();
    });

    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-2",
    });
    accountMocks.login.mockResolvedValueOnce(bobSession);
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-bob",
      accounts_enabled: true,
      wallet: bobWallet,
    });
    await act(async () => {
      await result.current.signIn("Bob", "secret");
    });

    expect(result.current.user?.id).toBe("bob-2");
    expect(result.current.wallet?.balance).toBe(8200);
    const syncCallsBeforeStaleResolve =
      apiMocks.syncGameSession.mock.calls.length;

    // Now Alice's stale option-sync session() resolves as { user: null }
    await act(async () => {
      resolveStaleOptionSession({ user: null, csrf_token: "csrf-stale-null" });
      await Promise.resolve();
    });

    // Must NOT wipe Bob to Guest or re-sync wallet
    expect(result.current.user?.id).toBe("bob-2");
    expect(result.current.wallet?.balance).toBe(8200);
    expect(result.current.wallet?.isGuest).toBe(false);
    expect(accountMocks.updateProfile).not.toHaveBeenCalled();
    expect(apiMocks.syncGameSession).toHaveBeenCalledTimes(
      syncCallsBeforeStaleResolve,
    );

    // Same-user re-sign-in case: Bob changes option (stalls), signs out & signs back in as Bob
    let resolveStaleBobOptionSession!: (sess: AccountSession) => void;
    accountMocks.session.mockImplementationOnce(
      () =>
        new Promise<AccountSession>((resolve) => {
          resolveStaleBobOptionSession = resolve;
        }),
    );

    act(() => {
      result.current.updateOptions({ cardBack: "velvet-martini" });
    });

    accountMocks.session.mockResolvedValueOnce(bobSession);
    accountMocks.logout.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-3",
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-guest-3",
      accounts_enabled: true,
      wallet: guestWallet,
    });
    await act(async () => {
      await result.current.signOut();
    });

    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-4",
    });
    accountMocks.login.mockResolvedValueOnce(bobSession);
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-bob-2",
      accounts_enabled: true,
      wallet: bobWallet,
    });
    await act(async () => {
      await result.current.signIn("Bob", "secret");
    });

    const syncCallsBeforeSameUserStaleResolve =
      apiMocks.syncGameSession.mock.calls.length;

    await act(async () => {
      resolveStaleBobOptionSession({
        user: null,
        csrf_token: "csrf-stale-bob-null",
      });
      await Promise.resolve();
    });

    expect(result.current.user?.id).toBe("bob-2");
    expect(result.current.wallet?.balance).toBe(8200);
    expect(apiMocks.syncGameSession).toHaveBeenCalledTimes(
      syncCallsBeforeSameUserStaleResolve,
    );
  });

  it("discards stale claimDaily responses and errors when auth changes mid-flight", async () => {
    const aliceWallet = {
      balance: 5000,
      balanceCents: 500000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    const aliceAfterDaily = {
      balance: 6000,
      balanceCents: 600000,
      isGuest: false,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: "2026-12-27",
    };
    const guestWallet = {
      balance: 1000,
      balanceCents: 100000,
      isGuest: true,
      dailyAvailable: false,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };

    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice",
      accounts_enabled: true,
      wallet: aliceWallet,
    });

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => {
      expect(result.current.user?.id).toBe("alice-1");
      expect(result.current.wallet?.balance).toBe(5000);
    });

    // 1. In-flight claimDaily resolves AFTER Alice signs out -> must NOT overwrite Guest's wallet or toast
    let resolveDaily!: (res: { wallet: typeof aliceAfterDaily }) => void;
    apiMocks.claimDailyBonus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDaily = resolve;
        }),
    );

    let claimPromise!: ReturnType<typeof result.current.claimDaily>;
    act(() => {
      claimPromise = result.current.claimDaily();
    });
    expect(apiMocks.claimDailyBonus).toHaveBeenCalledTimes(1);

    accountMocks.session.mockResolvedValueOnce(aliceSession);
    accountMocks.logout.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-guest",
      accounts_enabled: true,
      wallet: guestWallet,
    });
    await act(async () => {
      await result.current.signOut();
    });

    expect(result.current.user).toBeNull();
    expect(result.current.wallet?.balance).toBe(1000);
    expect(result.current.wallet?.isGuest).toBe(true);

    let claimResult: unknown;
    await act(async () => {
      resolveDaily({ wallet: aliceAfterDaily });
      claimResult = await claimPromise;
    });

    expect(claimResult).toBeNull();
    expect(result.current.wallet?.balance).toBe(1000);
    expect(result.current.wallet?.isGuest).toBe(true);
    expect(
      result.current.toasts.some((t) => t.title === "Daily $1,000 claimed"),
    ).toBe(false);

    // 2. In-flight claimDaily rejects AFTER auth changes -> must return null without pushing error toast
    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-2",
    });
    accountMocks.login.mockResolvedValueOnce(aliceSession);
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice-2",
      accounts_enabled: true,
      wallet: aliceWallet,
    });
    await act(async () => {
      await result.current.signIn("Alice", "secret");
    });

    let rejectDaily!: (err: Error) => void;
    apiMocks.claimDailyBonus.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDaily = reject;
        }),
    );

    let failingClaimPromise!: ReturnType<typeof result.current.claimDaily>;
    act(() => {
      failingClaimPromise = result.current.claimDaily();
    });

    accountMocks.session.mockResolvedValueOnce(aliceSession);
    accountMocks.logout.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest-3",
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-guest-3",
      accounts_enabled: true,
      wallet: guestWallet,
    });
    await act(async () => {
      await result.current.signOut();
    });

    let failedClaimResult: unknown;
    await act(async () => {
      rejectDaily(new Error("Unauthorized"));
      failedClaimResult = await failingClaimPromise;
    });

    expect(failedClaimResult).toBeNull();
    expect(
      result.current.toasts.some((t) => t.title === "Daily bonus unavailable"),
    ).toBe(false);
  });

  it("preserves the active signed-in session across transient wake network errors", async () => {
    const aliceWallet = {
      balance: 6400,
      balanceCents: 640000,
      isGuest: false,
      dailyAvailable: true,
      dailyAmount: 1000,
      lastDailyClaimDate: null,
    };
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-alice",
      accounts_enabled: true,
      wallet: aliceWallet,
    });

    const { result } = renderHook(() => useApp(), { wrapper });
    await waitFor(() => {
      expect(result.current.user?.id).toBe("alice-1");
      expect(result.current.wallet?.balance).toBe(6400);
    });
    apiMocks.invalidateBlackjackSession.mockClear();

    // Phone unlocks / tab wakes before the network finishes reconnecting
    accountMocks.session.mockRejectedValueOnce(new TypeError("Load failed"));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => {
      expect(accountMocks.session).toHaveBeenCalledTimes(2);
    });
    expect(result.current.user?.id).toBe("alice-1");
    expect(result.current.wallet?.balance).toBe(6400);
    expect(apiMocks.invalidateBlackjackSession).not.toHaveBeenCalled();

    // Once the device is back online, a real cross-tab sign-out still syncs cleanly
    accountMocks.session.mockResolvedValueOnce({
      user: null,
      csrf_token: "csrf-guest",
    });
    apiMocks.syncGameSession.mockResolvedValueOnce({
      csrf_token: "game-csrf-guest",
      accounts_enabled: true,
      wallet: {
        balance: 1000,
        balanceCents: 100000,
        isGuest: true,
        dailyAvailable: false,
        dailyAmount: 1000,
        lastDailyClaimDate: null,
      },
    });
    act(() => {
      window.dispatchEvent(new Event("online"));
    });

    await waitFor(() => {
      expect(result.current.user).toBeNull();
      expect(result.current.wallet?.balance).toBe(1000);
    });
  });
});
