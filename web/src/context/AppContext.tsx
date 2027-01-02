import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { IconName } from "../components/iconData";
import {
  accountClient,
  type AccountSession,
  type AccountUser,
  type ProfileUpdate,
} from "../lib/account";
import {
  ACHIEVEMENT_UPDATED_EVENT,
  claimDailyBonus,
  fetchWallet,
  invalidateBlackjackSession,
  syncGameSession,
  unlockServerAchievement,
  type ServerRoomView,
  type WalletState,
} from "../lib/blackjackApi";
import { formatCurrency } from "../game/engine";
import { normalizeCardBack } from "../lib/cardBacks";
import {
  DEFAULT_USER_OPTIONS,
  type DemoUser,
  type UserOptions,
} from "../lib/mockData";
import {
  requestMusicPlayback,
  shuffleMusicRotation,
} from "../lib/musicPlayback";
import { normalizeTurnSound, TURN_SOUNDS } from "../lib/turnSound";

export interface ToastMessage {
  id: string;
  title: string;
  message?: string;
  icon?: IconName;
  achievementId?: string;
}

const OPTIONS_KEY = "blackjack.options.v1";
const MOTION_KEY = "blackjack.motionOverride.v1";
const SFX_VOL_KEY = "blackjack.sfx-volume.v1";
const SFX_MUTED_KEY = "blackjack.sfx-muted.v1";
const MUSIC_VOL_KEY = "blackjack.music-volume.v1";
const MUSIC_MUTED_KEY = "blackjack.music-muted.v1";
export const MUSIC_ACHIEVEMENT_KEY_PREFIX = "blackjack.music-achievement.v1:";
export const ACHIEVEMENTS_SEEN_KEY_PREFIX = "blackjack.achievements-seen.v1:";

const MAX_VISIBLE_TOASTS = 3;
const TOAST_AUTO_DISMISS_MS = 3600;

const memorySeenAchievements = new Map<string, Set<string>>();

export function musicAchievementStorageKey(userId: string): string {
  return `${MUSIC_ACHIEVEMENT_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

export function achievementsSeenStorageKey(userId: string): string {
  return `${ACHIEVEMENTS_SEEN_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

/**
 * Records an achievement toast as seen for the given user across browser tabs.
 * Returns `true` if the achievement has NOT been seen before (toast should show),
 * or `false` if it was already announced in this or another tab.
 */
export function claimAchievementToast(
  userId: string | null | undefined,
  achievementId: string,
): boolean {
  const scope = userId ? encodeURIComponent(userId) : "guest";
  const key = `${ACHIEVEMENTS_SEEN_KEY_PREFIX}${scope}`;
  let memSet = memorySeenAchievements.get(scope);
  if (!memSet) {
    memSet = new Set<string>();
    memorySeenAchievements.set(scope, memSet);
  }
  const seen = new Set<string>(memSet);
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string") seen.add(item);
        }
      }
    }
  } catch {
    // Fall back to in-memory dedup if storage is unavailable
  }

  if (seen.has(achievementId)) {
    memSet.add(achievementId);
    return false;
  }

  seen.add(achievementId);
  memSet.add(achievementId);
  try {
    localStorage.setItem(key, JSON.stringify([...seen]));
  } catch {
    // Ignore storage write errors
  }
  return true;
}

export function resetMemorySeenAchievements(): void {
  memorySeenAchievements.clear();
}

function readNumberStorage(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = Number(JSON.parse(raw));
      if (Number.isFinite(parsed)) return Math.max(0, Math.min(1, parsed));
    }
  } catch {
    // Ignore storage errors
  }
  return fallback;
}

function readBoolStorage(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "boolean") return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return fallback;
}

const VALID_TURN_SOUNDS = new Set<string>(
  TURN_SOUNDS.map((option) => option.value),
);

function loadStoredOptions(): UserOptions {
  try {
    const raw = localStorage.getItem(OPTIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const cardBack = normalizeCardBack(parsed.cardBack);
      const cardBackDisplay: UserOptions["cardBackDisplay"] =
        parsed.cardBackDisplay === "host" ||
        parsed.cardBackDisplay === "players"
          ? "host"
          : parsed.cardBackDisplay === "mine" ||
              parsed.cardBackDisplay === "uniform"
            ? "mine"
            : DEFAULT_USER_OPTIONS.cardBackDisplay;
      const showHandTotal =
        typeof parsed.showHandTotal === "boolean"
          ? parsed.showHandTotal
          : DEFAULT_USER_OPTIONS.showHandTotal;
      const showPracticeStrategyChart =
        typeof parsed.showPracticeStrategyChart === "boolean"
          ? parsed.showPracticeStrategyChart
          : DEFAULT_USER_OPTIONS.showPracticeStrategyChart;
      const turnSoundEnabled =
        typeof parsed.turnSoundEnabled === "boolean"
          ? parsed.turnSoundEnabled
          : DEFAULT_USER_OPTIONS.turnSoundEnabled;
      const rawChoice =
        typeof parsed.turnSoundChoice === "string"
          ? parsed.turnSoundChoice
          : typeof parsed.turnSoundKind === "string"
            ? parsed.turnSoundKind
            : null;
      const turnSoundChoice =
        rawChoice && VALID_TURN_SOUNDS.has(rawChoice)
          ? (rawChoice as UserOptions["turnSoundChoice"])
          : DEFAULT_USER_OPTIONS.turnSoundChoice;
      const turnSoundVolume =
        typeof parsed.turnSoundVolume === "number" &&
        Number.isFinite(parsed.turnSoundVolume)
          ? Math.max(0, Math.min(1, parsed.turnSoundVolume))
          : DEFAULT_USER_OPTIONS.turnSoundVolume;
      const motionOverride =
        typeof parsed.motionOverride === "boolean"
          ? parsed.motionOverride
          : DEFAULT_USER_OPTIONS.motionOverride;

      return {
        cardBack,
        cardBackDisplay,
        showHandTotal,
        showPracticeStrategyChart,
        turnSoundEnabled,
        turnSoundChoice,
        turnSoundVolume,
        motionOverride,
      };
    }
  } catch {
    // Ignore parse errors
  }
  return DEFAULT_USER_OPTIONS;
}

function sameAppUser(a: DemoUser | null, b: DemoUser | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.email === b.email &&
    a.emailVerified === b.emailVerified &&
    a.profileIcon === b.profileIcon
  );
}

function toAppUser(accountUser: AccountUser | null): DemoUser | null {
  if (!accountUser) return null;
  return {
    id: accountUser.id,
    name: accountUser.name,
    email: accountUser.email ?? "",
    emailVerified: Boolean(accountUser.email_verified),
    profileIcon: accountUser.profile_icon || "crown",
    memberSince: "",
  };
}

function mergeAccountPreferences(
  prev: UserOptions,
  accountUser: AccountUser | null,
): UserOptions {
  if (!accountUser) return prev;
  const next = { ...prev };
  let changed = false;

  const remoteBack = accountUser.card_backs?.blackjack;
  if (typeof remoteBack === "string" && remoteBack.length > 0) {
    const normalized = normalizeCardBack(remoteBack);
    if (normalized !== next.cardBack) {
      next.cardBack = normalized;
      changed = true;
    }
  }

  const remoteDisplay = accountUser.card_back_display?.blackjack;
  if (remoteDisplay === "players" || remoteDisplay === "host") {
    if (next.cardBackDisplay !== "host") {
      next.cardBackDisplay = "host";
      changed = true;
    }
  } else if (remoteDisplay === "uniform" || remoteDisplay === "mine") {
    if (next.cardBackDisplay !== "mine") {
      next.cardBackDisplay = "mine";
      changed = true;
    }
  }

  const remoteTurnEnabled = accountUser.turn_sound?.blackjack;
  if (typeof remoteTurnEnabled === "boolean") {
    if (next.turnSoundEnabled !== remoteTurnEnabled) {
      next.turnSoundEnabled = remoteTurnEnabled;
      changed = true;
    }
  }

  const remoteTurnOpts = accountUser.turn_sound_options?.blackjack;
  if (remoteTurnOpts && typeof remoteTurnOpts === "object") {
    const normalizedTurn = normalizeTurnSound(remoteTurnOpts);
    if (normalizedTurn.sound !== next.turnSoundChoice) {
      next.turnSoundChoice = normalizedTurn.sound;
      changed = true;
    }
    if (normalizedTurn.volume !== next.turnSoundVolume) {
      next.turnSoundVolume = normalizedTurn.volume;
      changed = true;
    }
  }

  return changed ? next : prev;
}

export type NavigationGuard = (destination: string) => boolean;

export interface AppContextValue {
  user: DemoUser | null;
  authLoading: boolean;
  walletLoading: boolean;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  updateProfile: (
    patch: Partial<Pick<DemoUser, "profileIcon" | "email" | "emailVerified">>,
  ) => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  refreshAccount: () => Promise<void>;

  wallet: WalletState | null;
  refreshWallet: () => Promise<void>;
  setWalletFromServer: (next: WalletState | null | undefined) => void;
  claimDaily: (
    roomCode?: string,
  ) => Promise<{ wallet: WalletState; room?: ServerRoomView } | null>;

  registerNavigationGuard: (guard: NavigationGuard | null) => () => void;
  requestGuardedNavigation: (destination: string) => boolean;

  options: UserOptions;
  updateOptions: (patch: Partial<UserOptions>) => void;

  sfxVolume: number;
  sfxMuted: boolean;
  setSfxVolume: (v: number) => void;
  toggleSfxMuted: () => void;

  musicVolume: number;
  musicMuted: boolean;
  setMusicVolume: (v: number) => void;
  toggleMusicMuted: () => void;

  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, "id">) => void;
  dismissToast: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<DemoUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const authLoadingRef = useRef(true);
  const [walletLoading, setWalletLoading] = useState(true);
  const walletLoadingRef = useRef(true);
  const accountCsrfRef = useRef<string>("");
  const identityRef = useRef<string | null>(null);
  const authGenerationRef = useRef(0);
  const authWorkingCountRef = useRef(0);
  const navigationGuardRef = useRef<NavigationGuard | null>(null);

  const [options, setOptions] = useState<UserOptions>(loadStoredOptions);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const turnSoundSyncTimerRef = useRef<number | null>(null);

  const [sfxVolume, setSfxVolumeState] = useState(() =>
    readNumberStorage(SFX_VOL_KEY, 0.15),
  );
  const [sfxMuted, setSfxMuted] = useState(() =>
    readBoolStorage(SFX_MUTED_KEY, false),
  );
  const [musicVolume, setMusicVolumeState] = useState(() =>
    readNumberStorage(MUSIC_VOL_KEY, 0.15),
  );
  const [musicMuted, setMusicMuted] = useState(() =>
    readBoolStorage(MUSIC_MUTED_KEY, false),
  );

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const queueRef = useRef<string[]>([]);
  const lastTrackRef = useRef<string | undefined>(undefined);
  const ownsMusicRef = useRef(false);
  const musicActiveRef = useRef(!musicMuted && musicVolume > 0);
  musicActiveRef.current = !musicMuted && musicVolume > 0;
  const musicVolumeRef = useRef(musicVolume);
  musicVolumeRef.current = musicVolume;

  const [wallet, setWallet] = useState<WalletState | null>(null);
  const walletRef = useRef<WalletState | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastCounter = useRef(0);
  const geezerSyncingRef = useRef<string | null>(null);
  const geezerSyncedUsersRef = useRef<Set<string>>(new Set());

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback((toast: Omit<ToastMessage, "id">) => {
    if (toast.achievementId) {
      const fresh = claimAchievementToast(
        identityRef.current,
        toast.achievementId,
      );
      if (!fresh) return;
    }
    const id = `toast-${++toastCounter.current}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
  }, []);

  // Auto-dismiss visible toast batch (up to MAX_VISIBLE_TOASTS at a time)
  useEffect(() => {
    if (!toasts.length) return;
    const timer = window.setTimeout(() => {
      setToasts((prev) => prev.slice(MAX_VISIBLE_TOASTS));
    }, TOAST_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [toasts]);

  const finishAuthLoading = useCallback(() => {
    authLoadingRef.current = false;
    setAuthLoading(false);
  }, []);

  const setWalletLoadingState = useCallback((next: boolean) => {
    walletLoadingRef.current = next;
    setWalletLoading(next);
  }, []);

  const setWalletFromServer = useCallback(
    (next: WalletState | null | undefined) => {
      if (!next) return;
      walletRef.current = next;
      setWallet((prev) => {
        if (
          prev &&
          prev.balanceCents === next.balanceCents &&
          prev.isGuest === next.isGuest &&
          prev.dailyAvailable === next.dailyAvailable &&
          prev.lastDailyClaimDate === next.lastDailyClaimDate
        ) {
          return prev;
        }
        return next;
      });
    },
    [],
  );

  const syncWalletForGeneration = useCallback(
    async (version: number, signal?: AbortSignal) => {
      try {
        const gameSess = await syncGameSession();
        if (
          !signal?.aborted &&
          version === authGenerationRef.current &&
          gameSess.wallet
        ) {
          setWalletFromServer(gameSess.wallet);
        }
      } catch {
        // Ignore if game server is starting up or offline
      } finally {
        if (!signal?.aborted && version === authGenerationRef.current) {
          setWalletLoadingState(false);
        }
      }
    },
    [setWalletFromServer, setWalletLoadingState],
  );

  const registerNavigationGuard = useCallback(
    (guard: NavigationGuard | null) => {
      navigationGuardRef.current = guard;
      return () => {
        if (navigationGuardRef.current === guard) {
          navigationGuardRef.current = null;
        }
      };
    },
    [],
  );

  const requestGuardedNavigation = useCallback((destination: string) => {
    const guard = navigationGuardRef.current;
    if (!guard) return true;
    return guard(destination);
  }, []);

  const refreshWallet = useCallback(async () => {
    if (authLoadingRef.current || authWorkingCountRef.current > 0) return;
    const version = authGenerationRef.current;
    const expectedIdentity = identityRef.current;
    try {
      const next = await fetchWallet();
      if (
        version === authGenerationRef.current &&
        identityRef.current === expectedIdentity
      ) {
        setWalletFromServer(next);
      }
    } catch {
      // Keep current wallet if backend is temporarily unreachable
    }
  }, [setWalletFromServer]);

  const claimDaily = useCallback(
    async (
      roomCode?: string,
    ): Promise<{ wallet: WalletState; room?: ServerRoomView } | null> => {
      const version = authGenerationRef.current;
      const expectedIdentity = identityRef.current;
      try {
        const res = await claimDailyBonus(roomCode);
        if (
          authGenerationRef.current !== version ||
          identityRef.current !== expectedIdentity
        ) {
          return null;
        }
        setWalletFromServer(res.wallet);
        pushToast({
          title: "Daily $1,000 claimed",
          message: `Bankroll is now ${formatCurrency(res.wallet.balance)}.`,
          icon: "coins",
        });
        return res;
      } catch (err) {
        if (
          authGenerationRef.current !== version ||
          identityRef.current !== expectedIdentity
        ) {
          return null;
        }
        pushToast({
          title: "Daily bonus unavailable",
          message:
            err instanceof Error
              ? err.message
              : "Could not claim Daily $1,000 right now.",
          icon: "triangle-exclamation",
        });
        return null;
      }
    },
    [pushToast, setWalletFromServer],
  );

  const applyAccountSession = useCallback(
    (sess: AccountSession) => {
      accountCsrfRef.current = sess.csrf_token;
      const nextUser = toAppUser(sess.user);
      const nextId = nextUser?.id ?? null;
      if (identityRef.current !== nextId) {
        identityRef.current = nextId;
        walletRef.current = null;
        setWallet(null);
        setWalletLoadingState(true);
        invalidateBlackjackSession();
        if (turnSoundSyncTimerRef.current !== null) {
          window.clearTimeout(turnSoundSyncTimerRef.current);
          turnSoundSyncTimerRef.current = null;
        }
      }
      setUser((prev) => (sameAppUser(prev, nextUser) ? prev : nextUser));
      if (sess.user) {
        setOptions((prev) => mergeAccountPreferences(prev, sess.user));
      }
    },
    [setWalletLoadingState],
  );

  const refreshAccount = useCallback(
    async (signal?: AbortSignal) => {
      if (authWorkingCountRef.current > 0) return;
      const version = ++authGenerationRef.current;
      let sessionFailedWhileSignedIn = false;
      try {
        const sess = await accountClient.session(signal);
        if (signal?.aborted || version !== authGenerationRef.current) return;
        applyAccountSession(sess);
      } catch {
        if (signal?.aborted || version !== authGenerationRef.current) return;
        if (identityRef.current !== null) {
          // Preserve the active signed-in session across transient wake/network errors
          // so unlocking a phone or switching tabs never flips to guest and unmounts a table.
          sessionFailedWhileSignedIn = true;
        } else {
          // Standalone guest mode when Cards accounts service is not running locally
          setUser(null);
        }
      } finally {
        if (!signal?.aborted && version === authGenerationRef.current) {
          finishAuthLoading();
        }
      }
      if (
        sessionFailedWhileSignedIn ||
        signal?.aborted ||
        version !== authGenerationRef.current
      ) {
        return;
      }
      await syncWalletForGeneration(version, signal);
    },
    [
      applyAccountSession,
      finishAuthLoading,
      syncWalletForGeneration,
    ],
  );

  // Initial session load + cross-tab wake refresh (focus, online, visibilitychange, pageshow)
  useEffect(() => {
    const controller = new AbortController();
    void refreshAccount(controller.signal);

    const onWake = () => {
      if (document.visibilityState === "hidden") return;
      void refreshAccount(controller.signal);
    };

    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || document.visibilityState === "hidden") return;
      void refreshAccount(controller.signal);
    };

    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      controller.abort();
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [refreshAccount]);

  // Persistent retry queue for the shared "Locked in" (geezer) music-off achievement
  const syncPendingMusicAchievement = useCallback(async (userId: string) => {
    const key = musicAchievementStorageKey(userId);
    let pending = false;
    try {
      pending = localStorage.getItem(key) === "true";
    } catch {
      return;
    }
    if (!pending || geezerSyncingRef.current === userId) return;
    geezerSyncingRef.current = userId;
    try {
      await unlockServerAchievement("geezer", userId);
      geezerSyncedUsersRef.current.add(userId);
      try {
        localStorage.removeItem(key);
      } catch {
        // Ignore storage errors
      }
      if (identityRef.current === userId) {
        window.dispatchEvent(new CustomEvent(ACHIEVEMENT_UPDATED_EVENT));
      }
    } catch {
      // Retain queued localStorage flag and retry on focus/online/next sign-in
    } finally {
      if (geezerSyncingRef.current === userId) {
        geezerSyncingRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    const uid = user?.id;
    if (!uid) return;
    void syncPendingMusicAchievement(uid);
    const retry = () => {
      if (document.visibilityState === "hidden") return;
      void syncPendingMusicAchievement(uid);
    };
    window.addEventListener("focus", retry);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("focus", retry);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [user?.id, syncPendingMusicAchievement]);

  // Background music player
  useEffect(() => {
    const loadNextTrack = (autoplay: boolean) => {
      if (queueRef.current.length === 0) {
        queueRef.current = shuffleMusicRotation(lastTrackRef.current);
      }
      const nextFile = queueRef.current.shift()!;
      lastTrackRef.current = nextFile;
      const src = `${import.meta.env.BASE_URL}audio/music/${encodeURIComponent(nextFile)}`;

      const prev = audioRef.current;
      if (prev) {
        prev.pause();
        prev.onended = null;
        prev.onerror = null;
      }

      const audio = new Audio(src);
      audio.preload = "auto";
      audio.loop = false;
      audio.volume = musicVolumeRef.current;
      audio.onended = () => {
        if (audioRef.current !== audio) return;
        loadNextTrack(musicActiveRef.current && ownsMusicRef.current);
      };
      audio.onerror = () => {
        if (audioRef.current !== audio) return;
        if (queueRef.current.length > 0) {
          loadNextTrack(musicActiveRef.current && ownsMusicRef.current);
        }
      };

      audioRef.current = audio;
      if (autoplay && musicActiveRef.current && ownsMusicRef.current) {
        void audio.play().catch(() => {});
      }
    };

    loadNextTrack(false);

    const tryUnlockPlayback = () => {
      const audio = audioRef.current;
      if (
        audio &&
        audio.paused &&
        musicActiveRef.current &&
        ownsMusicRef.current
      ) {
        void audio.play().catch(() => {});
      }
    };

    window.addEventListener("pointerdown", tryUnlockPlayback, { passive: true });
    window.addEventListener("keydown", tryUnlockPlayback);

    return () => {
      window.removeEventListener("pointerdown", tryUnlockPlayback);
      window.removeEventListener("keydown", tryUnlockPlayback);
      const current = audioRef.current;
      if (current) {
        current.pause();
        current.onended = null;
        current.onerror = null;
        current.src = "";
      }
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = musicMuted ? 0 : musicVolume;
    }
    try {
      localStorage.setItem(MUSIC_VOL_KEY, JSON.stringify(musicVolume));
      localStorage.setItem(MUSIC_MUTED_KEY, JSON.stringify(musicMuted));
    } catch {
      // Ignore storage errors
    }

    // Queue shared Cards-family "Locked in" (geezer) achievement when music is turned off
    const turnedOff = musicMuted || musicVolume === 0;
    const uid = user?.id;
    if (turnedOff && uid && !geezerSyncedUsersRef.current.has(uid)) {
      try {
        localStorage.setItem(musicAchievementStorageKey(uid), "true");
      } catch {
        // Ignore storage errors
      }
      void syncPendingMusicAchievement(uid);
    }
  }, [musicVolume, musicMuted, user?.id, syncPendingMusicAchievement]);

  useEffect(() => {
    try {
      localStorage.setItem(SFX_VOL_KEY, JSON.stringify(sfxVolume));
      localStorage.setItem(SFX_MUTED_KEY, JSON.stringify(sfxMuted));
    } catch {
      // Ignore storage errors
    }
  }, [sfxVolume, sfxMuted]);

  useEffect(() => {
    const active = !musicMuted && musicVolume > 0;
    if (!active) {
      ownsMusicRef.current = false;
      audioRef.current?.pause();
      return;
    }
    return requestMusicPlayback((owner) => {
      ownsMusicRef.current = owner;
      const audio = audioRef.current;
      if (!audio) return;
      if (owner && musicActiveRef.current) {
        void audio.play().catch(() => {});
      } else {
        audio.pause();
      }
    });
  }, [musicMuted, musicVolume]);

  useEffect(() => {
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
      localStorage.setItem(MOTION_KEY, options.motionOverride ? "true" : "false");
    } catch {
      // Ignore storage errors
    }
    if (options.motionOverride) {
      document.documentElement.setAttribute("data-motion-override", "true");
    } else {
      document.documentElement.removeAttribute("data-motion-override");
    }
  }, [options]);

  useEffect(() => {
    return () => {
      if (turnSoundSyncTimerRef.current !== null) {
        window.clearTimeout(turnSoundSyncTimerRef.current);
      }
    };
  }, []);

  const syncAccountOptionPayload = useCallback(
    async (expectedUserId: string, payload: ProfileUpdate) => {
      const startVersion = authGenerationRef.current;
      if (identityRef.current !== expectedUserId) {
        return;
      }
      try {
        const fresh = await accountClient.session();
        if (
          authGenerationRef.current !== startVersion ||
          identityRef.current !== expectedUserId
        ) {
          return;
        }
        if (!fresh.user || fresh.user.id !== expectedUserId) {
          if (authWorkingCountRef.current === 0) {
            const version = ++authGenerationRef.current;
            applyAccountSession(fresh);
            finishAuthLoading();
            await syncWalletForGeneration(version);
          }
          return;
        }
        const next = await accountClient.updateProfile(
          payload,
          fresh.csrf_token,
        );
        if (
          authGenerationRef.current === startVersion &&
          identityRef.current === expectedUserId
        ) {
          accountCsrfRef.current = next.csrf_token;
          if (next.user) {
            setUser(toAppUser(next.user));
          }
        }
      } catch {
        // Gracefully tolerate standalone mode or older Cards account services
      }
    },
    [applyAccountSession, finishAuthLoading, syncWalletForGeneration],
  );

  const signIn = useCallback(
    async (username: string, password: string) => {
      authWorkingCountRef.current += 1;
      const version = ++authGenerationRef.current;
      let freshSession: AccountSession | null = null;
      try {
        freshSession = await accountClient.session();
        const sess = await accountClient.login(
          username.trim(),
          password,
          freshSession.csrf_token,
        );
        if (version === authGenerationRef.current) {
          applyAccountSession(sess);
          finishAuthLoading();
        }
        if (version === authGenerationRef.current) {
          await syncWalletForGeneration(version);
        }
        const signedInUser = toAppUser(sess.user);
        if (signedInUser && version === authGenerationRef.current) {
          pushToast({
            title: `Welcome, ${signedInUser.name}`,
            message: "Signed into your shared Cards account.",
            icon: "crown-solid",
          });
        }
      } catch (err) {
        if (version === authGenerationRef.current) {
          if (freshSession) {
            applyAccountSession(freshSession);
          }
          finishAuthLoading();
          if (walletLoadingRef.current || walletRef.current === null) {
            await syncWalletForGeneration(version);
          }
        }
        throw err;
      } finally {
        authWorkingCountRef.current = Math.max(
          0,
          authWorkingCountRef.current - 1,
        );
      }
    },
    [
      applyAccountSession,
      finishAuthLoading,
      pushToast,
      syncWalletForGeneration,
    ],
  );

  const signOut = useCallback(async () => {
    authWorkingCountRef.current += 1;
    const version = ++authGenerationRef.current;
    try {
      try {
        const fresh = await accountClient.session();
        const sess = await accountClient.logout(fresh.csrf_token);
        if (version === authGenerationRef.current) {
          applyAccountSession(sess);
          finishAuthLoading();
        }
      } catch {
        // Clear local auth view even if accounts endpoint already expired
        if (version === authGenerationRef.current) {
          identityRef.current = null;
          setUser(null);
          walletRef.current = null;
          setWallet(null);
          setWalletLoadingState(true);
          invalidateBlackjackSession();
          finishAuthLoading();
        }
      }
      if (version === authGenerationRef.current) {
        await syncWalletForGeneration(version);
      }
      if (version === authGenerationRef.current) {
        pushToast({
          title: "Signed out",
          message: "You are now browsing as Guest.",
          icon: "user",
        });
      }
    } finally {
      authWorkingCountRef.current = Math.max(
        0,
        authWorkingCountRef.current - 1,
      );
    }
  }, [
    applyAccountSession,
    finishAuthLoading,
    pushToast,
    setWalletLoadingState,
    syncWalletForGeneration,
  ]);

  const updateProfile = useCallback(
    async (
      patch: Partial<Pick<DemoUser, "profileIcon" | "email" | "emailVerified">>,
    ) => {
      if (authWorkingCountRef.current > 0) {
        throw new Error("Please wait for your account to finish updating.");
      }
      authWorkingCountRef.current += 1;
      const expectedUserId = identityRef.current;
      const version = ++authGenerationRef.current;
      let syncedWallet = false;
      try {
        const fresh = await accountClient.session();
        if (!expectedUserId || fresh.user?.id !== expectedUserId) {
          if (version === authGenerationRef.current) {
            applyAccountSession(fresh);
            finishAuthLoading();
            syncedWallet = true;
            await syncWalletForGeneration(version);
          }
          throw new Error("Your account changed. Please refresh and try again.");
        }
        const payload: ProfileUpdate = {};
        if (patch.profileIcon !== undefined) {
          payload.profile_icon = patch.profileIcon;
        }
        if (patch.email !== undefined) {
          payload.email = patch.email;
        }
        const sess = await accountClient.updateProfile(
          payload,
          fresh.csrf_token,
        );
        if (version === authGenerationRef.current) {
          applyAccountSession(sess);
          finishAuthLoading();
          if (walletLoadingRef.current || walletRef.current === null) {
            syncedWallet = true;
            await syncWalletForGeneration(version);
          }
        }
      } catch (err) {
        if (version === authGenerationRef.current) {
          finishAuthLoading();
          if (
            !syncedWallet &&
            (walletLoadingRef.current || walletRef.current === null)
          ) {
            await syncWalletForGeneration(version);
          }
        }
        throw err;
      } finally {
        authWorkingCountRef.current = Math.max(
          0,
          authWorkingCountRef.current - 1,
        );
      }
    },
    [applyAccountSession, finishAuthLoading, syncWalletForGeneration],
  );

  const deleteAccount = useCallback(
    async (password: string) => {
      if (authWorkingCountRef.current > 0) {
        throw new Error("Please wait for your account to finish updating.");
      }
      authWorkingCountRef.current += 1;
      const expectedUserId = identityRef.current;
      const version = ++authGenerationRef.current;
      let syncedWallet = false;
      try {
        const fresh = await accountClient.session();
        if (!expectedUserId || fresh.user?.id !== expectedUserId) {
          if (version === authGenerationRef.current) {
            applyAccountSession(fresh);
            finishAuthLoading();
            syncedWallet = true;
            await syncWalletForGeneration(version);
          }
          throw new Error("Your account changed. Please refresh and try again.");
        }
        const sess = await accountClient.deleteAccount(
          password,
          fresh.csrf_token,
        );
        if (version === authGenerationRef.current) {
          applyAccountSession(sess);
          finishAuthLoading();
          syncedWallet = true;
          try {
            const nextWallet = await fetchWallet();
            if (
              version === authGenerationRef.current &&
              identityRef.current === null
            ) {
              setWalletFromServer(nextWallet);
            }
          } catch {
            // Keep cleared wallet if backend is temporarily unreachable
          } finally {
            if (version === authGenerationRef.current) {
              setWalletLoadingState(false);
            }
          }
        }
        if (version === authGenerationRef.current) {
          pushToast({
            title: "Account deleted",
            message: "Your shared Cards account has been permanently removed.",
            icon: "check-circle",
          });
        }
      } catch (err) {
        if (version === authGenerationRef.current) {
          finishAuthLoading();
          if (
            !syncedWallet &&
            (walletLoadingRef.current || walletRef.current === null)
          ) {
            await syncWalletForGeneration(version);
          }
        }
        throw err;
      } finally {
        authWorkingCountRef.current = Math.max(
          0,
          authWorkingCountRef.current - 1,
        );
      }
    },
    [
      applyAccountSession,
      finishAuthLoading,
      pushToast,
      setWalletFromServer,
      setWalletLoadingState,
      syncWalletForGeneration,
    ],
  );

  const updateOptions = useCallback(
    (patch: Partial<UserOptions>) => {
      const next: UserOptions = { ...optionsRef.current, ...patch };
      optionsRef.current = next;
      setOptions(next);

      const expectedUserId = identityRef.current;
      if (!expectedUserId) return;

      const cardBackChanged =
        patch.cardBack !== undefined || patch.cardBackDisplay !== undefined;
      if (cardBackChanged) {
        const cardBackPayload: NonNullable<ProfileUpdate["card_back"]> = {
          game: "blackjack",
        };
        if (patch.cardBack !== undefined) {
          cardBackPayload.design = normalizeCardBack(next.cardBack);
        }
        if (patch.cardBackDisplay !== undefined) {
          cardBackPayload.display =
            next.cardBackDisplay === "host" ? "players" : "uniform";
        }
        void syncAccountOptionPayload(expectedUserId, {
          card_back: cardBackPayload,
        });
      }

      const turnSoundChanged =
        patch.turnSoundEnabled !== undefined ||
        patch.turnSoundChoice !== undefined ||
        patch.turnSoundVolume !== undefined;
      if (turnSoundChanged) {
        const sendTurnSound = () => {
          const latest = optionsRef.current;
          const normalized = normalizeTurnSound({
            sound: latest.turnSoundChoice,
            volume: latest.turnSoundVolume,
          });
          void syncAccountOptionPayload(expectedUserId, {
            turn_sound: {
              game: "blackjack",
              enabled: latest.turnSoundEnabled,
              sound: normalized.sound,
              volume: normalized.volume,
            },
          });
        };

        if (turnSoundSyncTimerRef.current !== null) {
          window.clearTimeout(turnSoundSyncTimerRef.current);
          turnSoundSyncTimerRef.current = null;
        }
        // Debounce rapid volume slider drags to stay well within account rate limits
        if (
          patch.turnSoundVolume !== undefined &&
          patch.turnSoundEnabled === undefined &&
          patch.turnSoundChoice === undefined
        ) {
          turnSoundSyncTimerRef.current = window.setTimeout(() => {
            turnSoundSyncTimerRef.current = null;
            if (identityRef.current === expectedUserId) sendTurnSound();
          }, 250);
        } else {
          sendTurnSound();
        }
      }
    },
    [syncAccountOptionPayload],
  );

  const setSfxVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    setSfxVolumeState(clamped);
    setSfxMuted(clamped === 0);
  }, []);

  const toggleSfxMuted = useCallback(() => {
    setSfxMuted((prev) => {
      if (prev && sfxVolume === 0) setSfxVolumeState(0.5);
      return !prev;
    });
  }, [sfxVolume]);

  const setMusicVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    setMusicVolumeState(clamped);
    setMusicMuted(clamped === 0);
  }, []);

  const toggleMusicMuted = useCallback(() => {
    setMusicMuted((prev) => {
      if (prev && musicVolume === 0) setMusicVolumeState(0.35);
      return !prev;
    });
  }, [musicVolume]);

  const value = useMemo<AppContextValue>(
    () => ({
      user,
      authLoading,
      walletLoading,
      signIn,
      signOut,
      updateProfile,
      deleteAccount,
      refreshAccount,
      wallet,
      refreshWallet,
      setWalletFromServer,
      claimDaily,
      registerNavigationGuard,
      requestGuardedNavigation,
      options,
      updateOptions,
      sfxVolume,
      sfxMuted,
      setSfxVolume,
      toggleSfxMuted,
      musicVolume,
      musicMuted,
      setMusicVolume,
      toggleMusicMuted,
      toasts,
      pushToast,
      dismissToast,
    }),
    [
      user,
      authLoading,
      walletLoading,
      signIn,
      signOut,
      updateProfile,
      deleteAccount,
      refreshAccount,
      wallet,
      refreshWallet,
      setWalletFromServer,
      claimDaily,
      registerNavigationGuard,
      requestGuardedNavigation,
      options,
      updateOptions,
      sfxVolume,
      sfxMuted,
      setSfxVolume,
      toggleSfxMuted,
      musicVolume,
      musicMuted,
      setMusicVolume,
      toggleMusicMuted,
      toasts,
      pushToast,
      dismissToast,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used within AppProvider");
  }
  return ctx;
}
