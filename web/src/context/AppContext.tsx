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
import { normalizeCardBack } from "../lib/cardBacks";
import {
  DEFAULT_DEMO_USER,
  DEFAULT_USER_OPTIONS,
  SAMPLE_IN_PROGRESS_GAMES,
  type DemoUser,
  type SavedGame,
  type UserOptions,
} from "../lib/mockData";
import {
  requestMusicPlayback,
  shuffleMusicRotation,
} from "../lib/musicPlayback";
import { TURN_SOUNDS } from "../lib/turnSound";

export interface ToastMessage {
  id: string;
  title: string;
  message?: string;
  icon?: IconName;
}

const OPTIONS_KEY = "blackjack.options.v1";
const USER_KEY = "blackjack.demoUser.v1";
const MOTION_KEY = "blackjack.motionOverride.v1";
const SFX_VOL_KEY = "blackjack.sfx-volume.v1";
const SFX_MUTED_KEY = "blackjack.sfx-muted.v1";
const MUSIC_VOL_KEY = "blackjack.music-volume.v1";
const MUSIC_MUTED_KEY = "blackjack.music-muted.v1";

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
          : parsed.cardBackDisplay === "mine"
            ? "mine"
            : DEFAULT_USER_OPTIONS.cardBackDisplay;
      const showHandTotal =
        typeof parsed.showHandTotal === "boolean"
          ? parsed.showHandTotal
          : DEFAULT_USER_OPTIONS.showHandTotal;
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

function loadStoredUser(): DemoUser | null {
  try {
    const raw = sessionStorage.getItem(USER_KEY);
    if (raw) return JSON.parse(raw) as DemoUser;
  } catch {
    // Ignore storage errors
  }
  return null;
}

export interface AppContextValue {
  user: DemoUser | null;
  signIn: (username?: string) => void;
  signOut: () => void;
  updateProfile: (
    patch: Partial<Pick<DemoUser, "profileIcon" | "email" | "emailVerified">>,
  ) => void;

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

  savedGames: SavedGame[];
  concedeSavedGame: (id: string) => void;
  restoreSampleGames: () => void;

  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, "id">) => void;
  dismissToast: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<DemoUser | null>(loadStoredUser);
  const [options, setOptions] = useState<UserOptions>(loadStoredOptions);

  const [sfxVolume, setSfxVolumeState] = useState(() =>
    readNumberStorage(SFX_VOL_KEY, 0.7),
  );
  const [sfxMuted, setSfxMuted] = useState(() =>
    readBoolStorage(SFX_MUTED_KEY, false),
  );
  const [musicVolume, setMusicVolumeState] = useState(() =>
    readNumberStorage(MUSIC_VOL_KEY, 0.25),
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
  }, [musicVolume, musicMuted]);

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

  const [savedGames, setSavedGames] = useState<SavedGame[]>([
    ...SAMPLE_IN_PROGRESS_GAMES,
  ]);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastCounter = useRef(0);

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
    try {
      if (user) {
        sessionStorage.setItem(USER_KEY, JSON.stringify(user));
      } else {
        sessionStorage.removeItem(USER_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, [user]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastMessage, "id">) => {
      const id = `toast-${++toastCounter.current}`;
      setToasts((prev) => [...prev, { ...toast, id }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 3600);
    },
    [],
  );

  const signIn = useCallback(
    (username?: string) => {
      const trimmed = username?.trim();
      const nextUser: DemoUser = {
        ...DEFAULT_DEMO_USER,
        name: trimmed || DEFAULT_DEMO_USER.name,
      };
      setUser(nextUser);
      pushToast({
        title: `Welcome, ${nextUser.name}`,
        message: "Signed into the Velvet Espresso salon preview.",
        icon: "crown-solid",
      });
    },
    [pushToast],
  );

  const signOut = useCallback(() => {
    setUser(null);
    pushToast({
      title: "Signed out",
      message: "You are now browsing as Guest.",
      icon: "user",
    });
  }, [pushToast]);

  const updateProfile = useCallback(
    (
      patch: Partial<Pick<DemoUser, "profileIcon" | "email" | "emailVerified">>,
    ) => {
      setUser((prev) => (prev ? { ...prev, ...patch } : prev));
    },
    [],
  );

  const updateOptions = useCallback((patch: Partial<UserOptions>) => {
    setOptions((prev) => ({ ...prev, ...patch }));
  }, []);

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

  const concedeSavedGame = useCallback(
    (id: string) => {
      setSavedGames((prev) => prev.filter((g) => g.id !== id));
      pushToast({
        title: "Table conceded",
        message: "Removed from your in-progress tables.",
        icon: "check-circle",
      });
    },
    [pushToast],
  );

  const restoreSampleGames = useCallback(() => {
    setSavedGames([...SAMPLE_IN_PROGRESS_GAMES]);
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      user,
      signIn,
      signOut,
      updateProfile,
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
      savedGames,
      concedeSavedGame,
      restoreSampleGames,
      toasts,
      pushToast,
      dismissToast,
    }),
    [
      user,
      signIn,
      signOut,
      updateProfile,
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
      savedGames,
      concedeSavedGame,
      restoreSampleGames,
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
