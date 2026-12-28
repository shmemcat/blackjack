/**
 * Blackjack game API & Socket.IO client matching Golf & Hand & Foot patterns:
 * - Caches game CSRF token from `GET /api/blackjack/session` with generation invalidation.
 * - Sends `X-Blackjack-CSRF` and `X-Blackjack-UTC-Offset` on mutations.
 * - Retries once on `CSRF_INVALID`.
 * - Connects Socket.IO to `/blackjack` namespace via `/blackjack/socket.io`.
 */

import { io, type Socket } from "socket.io-client";
import type {
  PastBetEntry,
  PlayerHand,
  PlayingCardData,
  SpectatorSummary,
  SpectatorUser,
  StrategyStats,
  TableEvent,
  TableMode,
  TablePhase,
} from "../game/types";
export type { SpectatorSummary, SpectatorUser };
import type { PracticePersistedStats } from "../game/practice";
import type { AchievementItem } from "./mockData";

export type ApiLeaderboardCategory =
  | "bankroll"
  | "net_profit"
  | "biggest_hand"
  | "strategy_streak"
  | "achievements";

export interface ApiLeaderboardEntry {
  rank: number;
  username: string;
  profile_icon: string;
  score_label: string;
  bankroll?: number;
  net_profit?: number;
  biggest_hand?: number;
  optimal_streak?: number;
  achievement_count?: number;
  total_achievements?: number;
}

export interface ApiLeaderboardResponse {
  category: ApiLeaderboardCategory;
  monthly: ApiLeaderboardEntry[];
  all_time: ApiLeaderboardEntry[];
}

export interface ApiStatSummary {
  roundsPlayed: number;
  roundsWon: number;
  handsPlayed: number;
  handsWon: number;
  handsLost: number;
  handsPushed: number;
  winRate: string;
  blackjacks: number;
  doublesWon: number;
  splitsWon: number;
  currentStreak: number;
  bestStreak: number;
  bestStrategyStreak: number;
  peakBankrollCents: number;
  peakBankroll: string;
  biggestHandCents?: number;
  biggestHand?: string;
  bestShoeNetCents: number;
  bestShoeNet: string;
  strategyAccuracy: string;
  netProfitCents: number;
  netProfit: string;
}

export interface ApiUserStatistics {
  allTime: ApiStatSummary;
  byPreset: {
    Solo: ApiStatSummary;
    Online: ApiStatSummary;
  };
  practice: PracticePersistedStats;
  achievements: AchievementItem[];
  unlockedCount: number;
  totalAchievements: number;
  achievementScore?: number;
  maxAchievementScore?: number;
}

export interface WalletState {
  balance: number;
  balanceCents: number;
  isGuest: boolean;
  dailyAvailable: boolean;
  dailyAmount: number;
  lastDailyClaimDate: string | null;
}

export interface ServerSeat {
  id: string;
  name: string;
  displayName: string;
  iconKey: string;
  cardBack?: string;
  isBot: boolean;
  left?: boolean;
  waitingForNextRound?: boolean;
  connected: boolean;
  isMine: boolean;
  bankroll: number;
  bet: number;
  lastBet: number;
  betLocked: boolean;
  insuranceBet: number;
  insuranceDecided: boolean;
  hands: PlayerHand[];
  activeHandIndex: number;
  history: PastBetEntry[];
  botStyle?: "steady" | "bold" | "cautious";
}

export interface ServerRoomView {
  id: string;
  code: string;
  mode: TableMode;
  botCount?: number;
  roomCode: string | null;
  status: "lobby" | "playing" | "closed";
  stage: "lobby" | "started";
  capacity: number;
  openSeats?: number;
  startingBankroll: number;
  wallet?: WalletState | null;
  hostCardBack: string;
  isHost: boolean;
  mySeatIndex: number | null;
  mySeatId: string | null;
  spectating: boolean;
  spectators?: SpectatorSummary;
  closed: boolean;
  closedReason?: string | null;
  revision: number;
  phase: TablePhase | "lobby";
  decks: number;
  shoeRemaining: number;
  shoeTotal: number;
  shoeNumber: number;
  cutCardRemaining: number;
  needsShuffle: boolean;
  roundNumber: number;
  dealer: {
    cards: Array<Partial<PlayingCardData> & { id: string; faceDown?: boolean }>;
    holeRevealed: boolean;
  };
  seats: ServerSeat[];
  activeSeatIndex: number;
  dealingStep: number;
  dealQueueLength: number;
  history: PastBetEntry[];
  strategyStats: StrategyStats;
  statusMessage: string;
  lastEvent: TableEvent | null;
  actionTokens: Record<string, string>;
}

export interface UnlockedAchievementNotice {
  id: string;
  name: string;
  description: string;
  icon: string;
  tier?: string;
}

export class BlackjackApiError extends Error {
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
}

export const ACHIEVEMENT_UPDATED_EVENT = "blackjack:achievements-updated";

let cachedCsrf: string | null = null;
let inflightSession: Promise<{
  csrf_token: string;
  accounts_enabled: boolean;
  wallet?: WalletState;
}> | null = null;
let sessionGeneration = 0;

export function invalidateBlackjackSession(): void {
  cachedCsrf = null;
  inflightSession = null;
  sessionGeneration += 1;
}

function utcOffsetHeader(): string {
  return String(new Date().getTimezoneOffset());
}

async function fetchGameSession(): Promise<{
  csrf_token: string;
  accounts_enabled: boolean;
  wallet?: WalletState;
}> {
  const gen = sessionGeneration;
  const run = (async () => {
    const response = await fetch("/api/blackjack/session", {
      credentials: "include",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "X-Blackjack-UTC-Offset": utcOffsetHeader(),
      },
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data.csrf_token !== "string") {
      throw new BlackjackApiError(
        data?.error || "Unable to connect to the Blackjack game server.",
        data?.code || "SESSION_FAILED",
        response.status,
      );
    }
    if (gen === sessionGeneration) {
      cachedCsrf = data.csrf_token;
    }
    return data as {
      csrf_token: string;
      accounts_enabled: boolean;
      wallet?: WalletState;
    };
  })();

  inflightSession = run;
  try {
    const result = await run;
    if (gen !== sessionGeneration) {
      return fetchGameSession();
    }
    return result;
  } finally {
    if (inflightSession === run) {
      inflightSession = null;
    }
  }
}

async function ensureCsrf(): Promise<string> {
  if (cachedCsrf) return cachedCsrf;
  const sess = await (inflightSession ?? fetchGameSession());
  if (cachedCsrf) return cachedCsrf;
  return sess.csrf_token;
}

export async function socketCredentials(refresh = false): Promise<{
  csrf_token: string;
  csrf: string;
}> {
  if (refresh) invalidateBlackjackSession();
  const token = await ensureCsrf();
  return { csrf_token: token, csrf: token };
}

export async function bjGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/blackjack${path}`, {
    credentials: "include",
    cache: "no-store",
    signal,
    headers: {
      Accept: "application/json",
      "X-Blackjack-UTC-Offset": utcOffsetHeader(),
    },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new BlackjackApiError(
      data?.error || "Request failed.",
      data?.code || "REQUEST_FAILED",
      response.status,
      data?.state,
      typeof data?.reason === "string" ? data.reason : undefined,
    );
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new BlackjackApiError(
      "Unexpected response from the Blackjack game server.",
      "INVALID_RESPONSE",
      response.status,
    );
  }
  return data as T;
}

export async function bjPost<T>(
  path: string,
  body: Record<string, unknown> = {},
  attempt = 0,
): Promise<T> {
  const csrf = await ensureCsrf();
  const response = await fetch(`/api/blackjack${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Blackjack-CSRF": csrf,
      "X-Blackjack-UTC-Offset": utcOffsetHeader(),
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (data?.code === "CSRF_INVALID" && attempt === 0) {
      invalidateBlackjackSession();
      return bjPost<T>(path, body, 1);
    }
    throw new BlackjackApiError(
      data?.error || "Request failed.",
      data?.code || "REQUEST_FAILED",
      response.status,
      data?.state,
      typeof data?.reason === "string" ? data.reason : undefined,
    );
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new BlackjackApiError(
      "Unexpected response from the Blackjack game server.",
      "INVALID_RESPONSE",
      response.status,
    );
  }
  return data as T;
}

function isWalletPayload(value: unknown): value is WalletState {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as WalletState).balance === "number" &&
    Number.isFinite((value as WalletState).balance)
  );
}

function isRoomPayload(value: unknown): value is ServerRoomView {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as ServerRoomView).code === "string" &&
    Array.isArray((value as ServerRoomView).seats)
  );
}

function assertWalletPayload(value: unknown): WalletState {
  if (!isWalletPayload(value)) {
    throw new BlackjackApiError(
      "Unexpected wallet response from the Blackjack game server.",
      "INVALID_RESPONSE",
      200,
    );
  }
  return value;
}

function assertRoomPayload(value: unknown): ServerRoomView {
  if (!isRoomPayload(value)) {
    throw new BlackjackApiError(
      "Unexpected table response from the Blackjack game server.",
      "INVALID_RESPONSE",
      200,
    );
  }
  return value;
}

export function newActionId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function syncGameSession() {
  return fetchGameSession();
}

export async function fetchWallet(): Promise<WalletState> {
  const data = await bjGet<{ wallet?: unknown }>("/wallet");
  return assertWalletPayload(data.wallet);
}

export async function claimDailyBonus(
  roomCode?: string,
): Promise<{ wallet: WalletState; room?: ServerRoomView }> {
  const data = await bjPost<{ wallet?: unknown; room?: unknown }>(
    "/wallet/daily",
    roomCode ? { roomCode } : {},
  );
  const wallet = assertWalletPayload(data.wallet);
  const room =
    data.room !== undefined && data.room !== null
      ? assertRoomPayload(data.room)
      : undefined;
  return room ? { wallet, room } : { wallet };
}

export async function createSoloRoom(botCount = 0): Promise<ServerRoomView> {
  const data = await bjPost<{ room?: unknown }>("/solo", {
    botCount,
    requestId: newActionId(),
  });
  return assertRoomPayload(data.room);
}

export async function createOnlineLobby(options: {
  guestName?: string;
} = {}): Promise<ServerRoomView> {
  const data = await bjPost<{ room?: unknown }>("/lobbies", {
    guestName: options.guestName || undefined,
    requestId: newActionId(),
  });
  return assertRoomPayload(data.room);
}

export async function joinOnlineLobby(
  code: string,
  guestName?: string,
): Promise<ServerRoomView> {
  const data = await bjPost<{ room?: unknown }>("/lobbies/join", {
    code: code.toUpperCase(),
    guestName: guestName || undefined,
  });
  return assertRoomPayload(data.room);
}

export async function fetchRoomState(code: string): Promise<ServerRoomView> {
  const data = await bjGet<{ room?: unknown }>(
    `/rooms/${encodeURIComponent(code.toUpperCase())}`,
  );
  return assertRoomPayload(data.room);
}

export async function sendRoomCommand(
  code: string,
  payload: Record<string, unknown>,
): Promise<ServerRoomView> {
  const data = await bjPost<{ room?: unknown }>(
    `/rooms/${encodeURIComponent(code.toUpperCase())}/command`,
    { actionId: newActionId(), ...payload },
  );
  return assertRoomPayload(data.room);
}

export async function fetchLeaderboard(
  category: ApiLeaderboardCategory,
  signal?: AbortSignal,
): Promise<ApiLeaderboardResponse> {
  return bjGet<ApiLeaderboardResponse>(
    `/leaderboard?category=${encodeURIComponent(category)}`,
    signal,
  );
}

export async function fetchUserStats(
  signal?: AbortSignal,
): Promise<ApiUserStatistics> {
  const data = await bjGet<{ statistics?: unknown }>("/stats", signal);
  if (!data.statistics || typeof data.statistics !== "object") {
    throw new BlackjackApiError(
      "Unexpected statistics response from the Blackjack game server.",
      "INVALID_RESPONSE",
      200,
    );
  }
  return data.statistics as ApiUserStatistics;
}

export async function recordServerPracticeAnswer(
  category: "hard" | "soft" | "pairs",
  correct: boolean,
): Promise<{
  practice: PracticePersistedStats;
  newly_unlocked: UnlockedAchievementNotice[];
}> {
  return bjPost("/practice/answer", { category, correct });
}

export async function unlockServerAchievement(
  id: string,
  userId?: string,
): Promise<{ unlocks: string[] }> {
  return bjPost("/achievements", { id, ...(userId ? { userId } : {}) });
}

export function connectBlackjackSocket(options?: {
  onAuthError?: (error: unknown) => void;
}): Socket {
  let forceRefreshCsrf = false;
  const socket = io("/blackjack", {
    path: "/blackjack/socket.io",
    withCredentials: true,
    transports: ["websocket", "polling"],
    auth: (done) => {
      const refresh = forceRefreshCsrf;
      forceRefreshCsrf = false;
      void socketCredentials(refresh)
        .then((credentials) => done(credentials))
        .catch((err) => {
          forceRefreshCsrf = true;
          options?.onAuthError?.(err);
          done({});
        });
    },
  });
  socket.on("connect_error", () => {
    forceRefreshCsrf = true;
    invalidateBlackjackSession();
  });
  return socket;
}
