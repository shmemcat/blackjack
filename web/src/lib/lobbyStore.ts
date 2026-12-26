import type { DemoUser } from "./mockData";
import { ONLINE_BOT_PROFILES } from "../game/bots";

export interface LobbySeat {
  actorKey: string;
  guestKey?: string;
  userId?: string;
  name: string;
  profileIcon: string;
  isBot: boolean;
  connected: boolean;
}

export interface LobbyRoomState {
  code: string;
  revision: number;
  capacity: number;
  bankroll: number;
  hostActorKey: string;
  seats: LobbySeat[];
  stage: "lobby" | "started";
  fillBots: boolean;
  closed: boolean;
  closedReason?: "host_closed" | "empty";
  createdAt: number;
}

const GUEST_KEY_STORAGE = "blackjack.guestKey.v1";
const GUEST_NAME_STORAGE = "blackjack.guestName.v1";
const LOBBY_PREFIX = "blackjack.lobby.v1.";
const LOBBY_INDEX_KEY = "blackjack.lobbyIndex.v1";

export function getOrCreateGuestKey(): string {
  try {
    const existing = localStorage.getItem(GUEST_KEY_STORAGE);
    if (existing) return existing;
    const token =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const key = `guest:${token}`;
    localStorage.setItem(GUEST_KEY_STORAGE, key);
    return key;
  } catch {
    return "guest:local";
  }
}

export function readStoredGuestName(): string {
  try {
    return localStorage.getItem(GUEST_NAME_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function writeStoredGuestName(name: string): void {
  try {
    localStorage.setItem(GUEST_NAME_STORAGE, name.trim().slice(0, 24));
  } catch {
    // Ignore storage errors
  }
}

export function getCurrentActor(
  user: DemoUser | null,
  guestName?: string,
): {
  actorKey: string;
  guestKey: string;
  userId?: string;
  name: string;
  profileIcon: string;
} {
  const guestKey = getOrCreateGuestKey();
  if (user) {
    return {
      actorKey: `account:${user.id}`,
      guestKey,
      userId: user.id,
      name: user.name,
      profileIcon: user.profileIcon || "crown",
    };
  }
  const cleanName = (guestName ?? readStoredGuestName()).trim() || "Guest";
  return {
    actorKey: guestKey,
    guestKey,
    name: cleanName,
    profileIcon: "user",
  };
}

function readLobbyIndex(): string[] {
  try {
    const raw = localStorage.getItem(LOBBY_INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((c) => typeof c === "string") : [];
  } catch {
    return [];
  }
}

function addToLobbyIndex(code: string): void {
  try {
    const upper = code.toUpperCase();
    const current = readLobbyIndex().filter((c) => c !== upper);
    current.unshift(upper);
    localStorage.setItem(LOBBY_INDEX_KEY, JSON.stringify(current.slice(0, 24)));
  } catch {
    // Ignore storage errors
  }
}

export function loadLobby(code: string): LobbyRoomState | null {
  try {
    const raw = localStorage.getItem(`${LOBBY_PREFIX}${code.toUpperCase()}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LobbyRoomState;
    if (parsed && parsed.code && Array.isArray(parsed.seats)) {
      return parsed;
    }
  } catch {
    // Ignore parse errors
  }
  return null;
}

export function saveLobby(lobby: LobbyRoomState): void {
  try {
    const upper = lobby.code.toUpperCase();
    localStorage.setItem(`${LOBBY_PREFIX}${upper}`, JSON.stringify(lobby));
    addToLobbyIndex(upper);
  } catch {
    // Ignore storage errors
  }
  broadcastLobbyUpdate(lobby);
}

export function createLobbyChannel(code: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(`blackjack.lobby.v1.${code.toUpperCase()}`);
  } catch {
    return null;
  }
}

export function broadcastLobbyUpdate(lobby: LobbyRoomState): void {
  const ch = createLobbyChannel(lobby.code);
  if (!ch) return;
  try {
    ch.postMessage({ kind: "LOBBY_STATE", lobby });
  } finally {
    ch.close();
  }
}

export function createLobbyRoom(options: {
  code: string;
  capacity: number;
  bankroll: number;
  user: DemoUser | null;
  guestName?: string;
}): LobbyRoomState {
  const code = options.code.toUpperCase();
  const actor = getCurrentActor(options.user, options.guestName);
  const lobby: LobbyRoomState = {
    code,
    revision: 1,
    capacity: Math.max(2, Math.min(6, options.capacity)),
    bankroll: options.bankroll,
    hostActorKey: actor.actorKey,
    seats: [
      {
        actorKey: actor.actorKey,
        guestKey: actor.guestKey,
        userId: actor.userId,
        name: actor.name,
        profileIcon: actor.profileIcon,
        isBot: false,
        connected: true,
      },
    ],
    stage: "lobby",
    fillBots: false,
    closed: false,
    createdAt: Date.now(),
  };
  saveLobby(lobby);
  return lobby;
}

/**
 * Mirrors Golf's `runtime.transfer_guest_lobbies(actor, guest_key)`:
 * When a guest signs in on this browser, upgrade any open lobby seats owned by
 * this browser's guest key in-place into the signed-in account (and merge if
 * the account was already seated) so returning to the lobby never creates a
 * duplicate seat.
 */
export function transferGuestLobbies(user: DemoUser): void {
  const guestKey = getOrCreateGuestKey();
  const accountKey = `account:${user.id}`;
  const codes = readLobbyIndex();

  for (const code of codes) {
    const lobby = loadLobby(code);
    if (!lobby || lobby.closed || lobby.stage !== "lobby") continue;

    const guestSeat = lobby.seats.find(
      (s) => !s.isBot && (s.actorKey === guestKey || s.guestKey === guestKey),
    );
    if (!guestSeat) continue;

    const existingAccountSeat = lobby.seats.find(
      (s) => !s.isBot && s.actorKey === accountKey,
    );

    let nextSeats = [...lobby.seats];
    let targetSeat: LobbySeat;

    if (existingAccountSeat && existingAccountSeat !== guestSeat) {
      // Remove duplicate guest seat and keep the single account seat
      nextSeats = nextSeats.filter((s) => s !== guestSeat);
      targetSeat = existingAccountSeat;
    } else {
      targetSeat = guestSeat;
    }

    const updatedSeat: LobbySeat = {
      ...targetSeat,
      actorKey: accountKey,
      guestKey,
      userId: user.id,
      name: user.name,
      profileIcon: user.profileIcon || "crown",
      connected: true,
    };

    nextSeats = nextSeats.map((s) => (s === targetSeat ? updatedSeat : s));

    let nextHostKey = lobby.hostActorKey;
    if (lobby.hostActorKey === guestKey || lobby.hostActorKey === accountKey) {
      nextHostKey = accountKey;
      // Golf keeps the host displayed in seat 0 when claiming/merging
      nextSeats = [
        updatedSeat,
        ...nextSeats.filter((s) => s !== updatedSeat),
      ];
    }

    saveLobby({
      ...lobby,
      revision: lobby.revision + 1,
      hostActorKey: nextHostKey,
      seats: nextSeats,
    });
  }
}

export function joinOrSyncLobbySeat(
  lobby: LobbyRoomState,
  user: DemoUser | null,
  guestName?: string,
): { lobby: LobbyRoomState; seatIndex: number; error?: string } {
  const actor = getCurrentActor(user, guestName);

  // First match by exact actorKey, OR by this browser's guestKey (seamless sign-in upgrade!)
  let existingIndex = lobby.seats.findIndex(
    (s) => !s.isBot && s.actorKey === actor.actorKey,
  );
  if (existingIndex < 0) {
    existingIndex = lobby.seats.findIndex(
      (s) => !s.isBot && s.guestKey === actor.guestKey,
    );
  }

  if (existingIndex >= 0) {
    const existing = lobby.seats[existingIndex];
    const upgraded: LobbySeat = {
      ...existing,
      actorKey: actor.actorKey,
      guestKey: actor.guestKey,
      userId: actor.userId,
      name: user ? user.name : existing.name || actor.name,
      profileIcon: user ? actor.profileIcon || "crown" : existing.profileIcon,
      connected: true,
    };
    const nextSeats = lobby.seats.map((s, idx) =>
      idx === existingIndex ? upgraded : s,
    );
    const nextHost =
      lobby.hostActorKey === existing.actorKey ||
      lobby.hostActorKey === actor.guestKey
        ? actor.actorKey
        : lobby.hostActorKey;

    const changed =
      existing.actorKey !== upgraded.actorKey ||
      existing.name !== upgraded.name ||
      existing.profileIcon !== upgraded.profileIcon ||
      !existing.connected ||
      nextHost !== lobby.hostActorKey;

    const updated: LobbyRoomState = changed
      ? {
          ...lobby,
          revision: lobby.revision + 1,
          hostActorKey: nextHost,
          seats: nextSeats,
        }
      : lobby;
    if (changed) saveLobby(updated);
    return { lobby: updated, seatIndex: existingIndex };
  }

  if (lobby.closed) {
    return { lobby, seatIndex: -1, error: "This lobby is closed." };
  }
  if (lobby.stage === "started") {
    return { lobby, seatIndex: -1, error: "This game has already started." };
  }
  if (lobby.seats.length >= lobby.capacity) {
    return { lobby, seatIndex: -1, error: "This lobby is full." };
  }

  const nextSeat: LobbySeat = {
    actorKey: actor.actorKey,
    guestKey: actor.guestKey,
    userId: actor.userId,
    name: actor.name,
    profileIcon: actor.profileIcon,
    isBot: false,
    connected: true,
  };
  const updated: LobbyRoomState = {
    ...lobby,
    revision: lobby.revision + 1,
    seats: [...lobby.seats, nextSeat],
  };
  saveLobby(updated);
  return { lobby: updated, seatIndex: updated.seats.length - 1 };
}

export function leaveLobbyRoom(
  lobby: LobbyRoomState,
  actorKey: string,
  closeAll = false,
): LobbyRoomState {
  if (closeAll) {
    const closed: LobbyRoomState = {
      ...lobby,
      revision: lobby.revision + 1,
      closed: true,
      closedReason: "host_closed",
    };
    saveLobby(closed);
    return closed;
  }

  const remaining = lobby.seats.filter((s) => s.actorKey !== actorKey);
  if (remaining.length === 0) {
    const emptyClosed: LobbyRoomState = {
      ...lobby,
      revision: lobby.revision + 1,
      seats: [],
      closed: true,
      closedReason: "empty",
    };
    saveLobby(emptyClosed);
    return emptyClosed;
  }

  const nextHost =
    lobby.hostActorKey === actorKey ? remaining[0].actorKey : lobby.hostActorKey;
  const updated: LobbyRoomState = {
    ...lobby,
    revision: lobby.revision + 1,
    hostActorKey: nextHost,
    seats: remaining,
  };
  saveLobby(updated);
  return updated;
}

export function startLobbyRoom(
  lobby: LobbyRoomState,
  fillBots: boolean,
): LobbyRoomState {
  const seats = [...lobby.seats];
  if (fillBots && seats.length < lobby.capacity) {
    const usedNames = new Set(seats.map((s) => s.name.toLowerCase()));
    const availableBots = ONLINE_BOT_PROFILES.filter(
      (b) => !usedNames.has(b.displayName.toLowerCase()),
    );
    let botIdx = 0;
    while (seats.length < lobby.capacity) {
      const profile =
        availableBots[botIdx] ??
        ONLINE_BOT_PROFILES[botIdx % ONLINE_BOT_PROFILES.length];
      botIdx += 1;
      seats.push({
        actorKey: `bot:${profile.id}-${botIdx}`,
        name: profile.displayName,
        profileIcon: profile.iconKey,
        isBot: true,
        connected: true,
      });
    }
  }

  const started: LobbyRoomState = {
    ...lobby,
    revision: lobby.revision + 1,
    seats,
    fillBots,
    stage: "started",
  };
  saveLobby(started);
  return started;
}
