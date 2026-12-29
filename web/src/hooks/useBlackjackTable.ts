import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  canDoubleHand,
  canSplitHand,
  canTakeInsurance,
  createInitialTableState,
  DEFAULT_DECKS,
  getDealerUpcard,
  MIN_BET,
  summarizeSeatSettlement,
} from "../game/engine";
import { getBasicStrategyRecommendation } from "../game/strategy";
import {
  getPeerActionCueDurationMs,
  getPeerActionCueFromEvent,
  getSelfActionCueFromEvent,
  type PeerActionCue,
} from "../game/peerActionCue";
import type {
  PlayerActionType,
  PlayingCardData,
  TableEvent,
  TableMode,
  TablePhase,
  TableSeat,
  TableState,
  TurnActionVerb,
} from "../game/types";
import type { ActiveCardFlight } from "../components/CardFlightLayer";
import { useReducedMotion } from "../lib/motionPreference";
import {
  ACHIEVEMENT_UPDATED_EVENT,
  BlackjackApiError,
  connectBlackjackSocket,
  createSoloRoom,
  fetchRoomState,
  sendRoomCommand,
  type ServerRoomView,
  type UnlockedAchievementNotice,
} from "../lib/blackjackApi";
import { resumeOnWake } from "../lib/socketResume";
import { playTableSound } from "../lib/soundEffects";
import { createTurnSoundPlayer } from "../lib/turnSound";
import { useApp } from "../context/AppContext";

const CARD_FLIGHT_MS = 520;
const SPLIT_CARD_STAGGER_MS = 55;
const UNMOUNT_LEAVE_DELAY_MS = 80;
export const QUEUED_ACTION_SWEEP_MS = 650;

// Tracks deferred unmount leaves so React StrictMode double-mounts don't prematurely leave a room.
const pendingUnmountLeaves = new Map<string, number>();

export function cancelPendingUnmountLeavesForTests(): void {
  for (const timer of pendingUnmountLeaves.values()) {
    window.clearTimeout(timer);
  }
  pendingUnmountLeaves.clear();
}

function terminalRoomErrorMessage(
  code?: string,
  reason?: string,
  fallback?: string,
): string | null {
  if (
    code !== "NOT_SEATED" &&
    code !== "ACCOUNT_DELETED" &&
    code !== "ROOM_CLOSED" &&
    code !== "NOT_FOUND"
  ) {
    return null;
  }
  if (code === "ACCOUNT_DELETED" || reason === "account_deleted") {
    return "This account has been deleted.";
  }
  if (code === "ROOM_CLOSED" || reason === "room_closed") {
    return "This table has closed.";
  }
  if (code === "NOT_FOUND") {
    return fallback || "This table has closed.";
  }
  if (reason === "removed_by_host") {
    return "The host removed you from this table.";
  }
  return fallback || "You are no longer seated at this table.";
}

function getFlightsFromEvent(
  evt: TableEvent | null,
  mySeatId: string,
  reducedMotion: boolean,
): ActiveCardFlight[] {
  if (reducedMotion || !evt) return [];
  if (
    evt.kind !== "deal_card" &&
    evt.kind !== "hit_card" &&
    evt.kind !== "dealer_hit" &&
    evt.kind !== "bust" &&
    evt.kind !== "split"
  ) {
    return [];
  }

  const cardEntries =
    evt.cards && evt.cards.length > 0
      ? evt.cards
      : evt.card && evt.cardId
        ? [
            {
              cardId: evt.cardId,
              card: evt.card,
              handId: evt.handId,
              faceDown: evt.faceDown,
            },
          ]
        : [];

  if (cardEntries.length === 0) return [];

  const isPeer =
    evt.seatId !== undefined &&
    evt.seatId !== "dealer" &&
    evt.seatId !== mySeatId;

  return cardEntries.map((entry, idx) => ({
    id: entry.cardId,
    card: entry.card,
    faceDown: Boolean(entry.faceDown),
    size: isPeer ? "sm" : "lg",
    durationMs: CARD_FLIGHT_MS,
    delayMs: idx * SPLIT_CARD_STAGGER_MS,
  }));
}

function serverViewToTableState(view: ServerRoomView): TableState {
  const phase: TablePhase =
    view.phase === "lobby" ? "betting" : view.phase;
  const seats: TableSeat[] = view.seats.map((s) => ({
    id: s.id,
    name: s.name,
    displayName: s.displayName,
    iconKey: s.iconKey,
    isBot: s.isBot,
    left: s.left,
    waitingForNextRound: s.waitingForNextRound,
    bankroll: s.bankroll,
    bet: s.bet,
    lastBet: s.lastBet,
    betLocked: s.betLocked,
    insuranceBet: s.insuranceBet,
    insuranceDecided: s.insuranceDecided,
    hands: s.hands,
    activeHandIndex: s.activeHandIndex,
    history: s.history ?? [],
    botStyle: s.botStyle,
  }));

  const dealerCards: PlayingCardData[] = view.dealer.cards.map((c) => ({
    id: c.id,
    rank: (c.rank ?? "A") as PlayingCardData["rank"],
    suit: (c.suit ?? "spades") as PlayingCardData["suit"],
    faceDown: Boolean(c.faceDown || !c.rank || !c.suit),
  }));

  return {
    id: view.id,
    mode: view.mode,
    botCount: view.botCount ?? seats.filter((s) => s.isBot).length,
    capacity: view.capacity,
    openSeats: view.openSeats ?? 0,
    isHost: view.isHost,
    roomCode: view.code,
    revision: view.revision,
    phase,
    decks: view.decks,
    shoe: [],
    shoeRemaining: view.shoeRemaining,
    shoeTotal: view.shoeTotal,
    shoeNumber: view.shoeNumber,
    cutCardRemaining: view.cutCardRemaining,
    needsShuffle: view.needsShuffle,
    roundNumber: view.roundNumber,
    spectating: view.spectating,
    spectators: view.spectators,
    closed: view.closed,
    hostCardBack: view.hostCardBack,
    actionTokens: view.actionTokens,
    dealer: {
      cards: dealerCards,
      holeRevealed: view.dealer.holeRevealed,
    },
    seats,
    activeSeatIndex: view.activeSeatIndex,
    dealingStep: view.dealingStep,
    dealQueue: [],
    history: view.history ?? [],
    strategyStats: view.strategyStats,
    statusMessage: view.statusMessage,
    lastEvent: view.lastEvent,
  };
}

function buildPlaceholderState(
  mode: TableMode,
  roomCode: string | null,
  playerName: string,
  iconKey: string,
  bankroll: number,
): TableState {
  const defaultBet = Math.min(50, bankroll >= 50 ? 50 : MIN_BET);
  const seat: TableSeat = {
    id: "self",
    name: playerName.toLowerCase().replace(/\s+/g, "") || "guest",
    displayName: playerName || "Guest",
    iconKey: iconKey || "user",
    isBot: false,
    bankroll,
    bet: defaultBet,
    lastBet: defaultBet,
    betLocked: false,
    insuranceBet: 0,
    insuranceDecided: false,
    hands: [],
    activeHandIndex: 0,
    history: [],
  };
  const initial = createInitialTableState({
    id: `${mode}-${roomCode ?? "pending"}`,
    mode,
    roomCode,
    seats: [seat],
    decks: DEFAULT_DECKS,
  });
  return {
    ...initial,
    shoeRemaining: initial.shoe.length,
    statusMessage: "Connecting to table…",
  };
}

interface UseBlackjackTableOptions {
  mode: TableMode;
  roomCode: string | null;
  startingBankroll: number;
  botCount?: number;
  serverRoom?: ServerRoomView | null;
  onRoomCodeAllocated?: (code: string) => void;
}

export function useBlackjackTable({
  mode,
  roomCode,
  startingBankroll,
  botCount = 0,
  serverRoom,
  onRoomCodeAllocated,
}: UseBlackjackTableOptions) {
  const {
    user,
    options,
    sfxVolume,
    sfxMuted,
    pushToast,
    setWalletFromServer,
    refreshWallet,
    claimDaily,
  } = useApp();
  const reducedMotion = useReducedMotion();
  const playerName = user?.name ?? "Guest";
  const playerIcon = user?.profileIcon ?? "user";

  const [activeCode, setActiveCode] = useState<string | null>(
    serverRoom?.code ?? roomCode ?? null,
  );
  const [roomReady, setRoomReady] = useState<boolean>(Boolean(serverRoom));
  const [mySeatId, setMySeatId] = useState<string>(
    serverRoom?.mySeatId ?? serverRoom?.seats[0]?.id ?? "self",
  );
  const [loading, setLoading] = useState<boolean>(!serverRoom);
  const [loadError, setLoadError] = useState<string>("");
  const [retryCount, setRetryCount] = useState<number>(0);
  const [shuffling, setShuffling] = useState<boolean>(false);
  const [holeCardFlipping, setHoleCardFlipping] = useState<boolean>(false);
  const [peerActionCue, setPeerActionCue] = useState<PeerActionCue | null>(
    null,
  );
  const [selfActionCue, setSelfActionCue] = useState<PeerActionCue | null>(
    null,
  );
  const [flights, setFlights] = useState<ActiveCardFlight[]>([]);
  const [wagerPulseKey, setWagerPulseKey] = useState<number>(0);
  const [queuedAction, setQueuedAction] = useState<TurnActionVerb | null>(null);
  const [queuedActionSweeping, setQueuedActionSweeping] =
    useState<boolean>(false);

  const holeFlipTimerRef = useRef<number | null>(null);
  const peerActionTimerRef = useRef<number | null>(null);
  const selfActionTimerRef = useRef<number | null>(null);
  const shuffleSoundTimerRef = useRef<number | null>(null);
  const shuffleEndTimerRef = useRef<number | null>(null);
  const queueSweepTimerRef = useRef<number | null>(null);
  const completedFlightIdsRef = useRef<Set<string>>(new Set());

  const [state, setState] = useState<TableState>(() =>
    serverRoom
      ? serverViewToTableState(serverRoom)
      : buildPlaceholderState(
          mode,
          roomCode,
          playerName,
          playerIcon,
          startingBankroll,
        ),
  );

  const stateRef = useRef(state);
  stateRef.current = state;
  const activeCodeRef = useRef(activeCode);
  activeCodeRef.current = activeCode;
  const mySeatIdRef = useRef(mySeatId);
  mySeatIdRef.current = mySeatId;
  const isMountedRef = useRef(true);
  const hasExplicitlyLeftRef = useRef(false);
  const loadedRoomRef = useRef(Boolean(serverRoom));
  const terminateRoomConnectionRef = useRef<(() => void) | null>(null);
  const onRoomCodeAllocatedRef = useRef(onRoomCodeAllocated);
  onRoomCodeAllocatedRef.current = onRoomCodeAllocated;
  const turnSoundPlayerRef = useRef(createTurnSoundPlayer());
  const seenEventIdRef = useRef<string | null>(state.lastEvent?.id ?? null);
  const prevIsMyTurnRef = useRef<boolean>(false);

  const applyServerView = useCallback(
    (view: ServerRoomView) => {
      if (
        stateRef.current.roomCode?.toUpperCase() === view.code.toUpperCase() &&
        stateRef.current.revision > view.revision
      ) {
        return;
      }
      activeCodeRef.current = view.code;
      loadedRoomRef.current = true;
      setActiveCode(view.code);
      setRoomReady(true);
      if (view.mySeatId) {
        mySeatIdRef.current = view.mySeatId;
        setMySeatId(view.mySeatId);
      } else if (view.seats[0]) {
        mySeatIdRef.current = view.seats[0].id;
        setMySeatId(view.seats[0].id);
      }
      if (view.wallet) {
        setWalletFromServer(view.wallet);
      }
      const nextState = serverViewToTableState(view);
      stateRef.current = nextState;
      setState((prev) => {
        if (
          prev.roomCode?.toUpperCase() === view.code.toUpperCase() &&
          prev.revision > view.revision
        ) {
          return prev;
        }
        return nextState;
      });
      setLoading(false);
      setLoadError("");
    },
    [setWalletFromServer],
  );

  // Clean up timers on unmount
  useEffect(() => {
    isMountedRef.current = true;
    const player = turnSoundPlayerRef.current;
    return () => {
      isMountedRef.current = false;
      player.stop();
      if (holeFlipTimerRef.current !== null) {
        window.clearTimeout(holeFlipTimerRef.current);
      }
      if (peerActionTimerRef.current !== null) {
        window.clearTimeout(peerActionTimerRef.current);
      }
      if (selfActionTimerRef.current !== null) {
        window.clearTimeout(selfActionTimerRef.current);
      }
      if (shuffleSoundTimerRef.current !== null) {
        window.clearTimeout(shuffleSoundTimerRef.current);
      }
      if (shuffleEndTimerRef.current !== null) {
        window.clearTimeout(shuffleEndTimerRef.current);
      }
      if (queueSweepTimerRef.current !== null) {
        window.clearTimeout(queueSweepTimerRef.current);
      }
    };
  }, []);

  // Cancel any deferred unmount leave if this room remounts (e.g., React StrictMode),
  // and auto-leave on real SPA navigation away from the table.
  useEffect(() => {
    const code = activeCode?.toUpperCase();
    if (!code) return;
    const pending = pendingUnmountLeaves.get(code);
    if (pending !== undefined) {
      window.clearTimeout(pending);
      pendingUnmountLeaves.delete(code);
    }
    return () => {
      if (
        hasExplicitlyLeftRef.current ||
        !loadedRoomRef.current ||
        stateRef.current.spectating
      ) {
        return;
      }
      const timer = window.setTimeout(() => {
        pendingUnmountLeaves.delete(code);
        void sendRoomCommand(code, { action: "leave" })
          .then((res) => {
            if (res?.wallet) setWalletFromServer(res.wallet);
            else void refreshWallet();
          })
          .catch(() => {
            void refreshWallet();
          });
      }, UNMOUNT_LEAVE_DELAY_MS);
      pendingUnmountLeaves.set(code, timer);
    };
  }, [activeCode, refreshWallet, setWalletFromServer]);

  // Bootstrap: load existing server room by code, or create a fresh Solo/Bots server room
  useEffect(() => {
    let active = true;
    const requestedCode = serverRoom?.code ?? roomCode;
    const serverRoomIsStale = Boolean(
      serverRoom &&
        stateRef.current.roomCode?.toUpperCase() ===
          serverRoom.code.toUpperCase() &&
        stateRef.current.revision > serverRoom.revision,
    );

    if (serverRoom && retryCount === 0 && !serverRoomIsStale) {
      applyServerView(serverRoom);
      return;
    }

    if (
      retryCount === 0 &&
      requestedCode &&
      loadedRoomRef.current &&
      activeCodeRef.current?.toUpperCase() === requestedCode.toUpperCase()
    ) {
      return;
    }

    async function bootstrap() {
      setRoomReady(false);
      loadedRoomRef.current = false;
      setLoading(true);
      setLoadError("");
      try {
        if (requestedCode) {
          const view = await fetchRoomState(requestedCode);
          if (active) applyServerView(view);
        } else {
          const created = await createSoloRoom(botCount);
          if (active) {
            applyServerView(created);
            onRoomCodeAllocatedRef.current?.(created.code);
          }
        }
      } catch (err) {
        if (!active) return;
        terminateRoomConnectionRef.current?.();
        loadedRoomRef.current = false;
        setRoomReady(false);
        const terminalMsg =
          err instanceof BlackjackApiError
            ? terminalRoomErrorMessage(err.code, err.reason, err.message)
            : null;
        setLoadError(
          terminalMsg ??
            (err instanceof Error
              ? err.message
              : "Could not load this Blackjack table."),
        );
        setLoading(false);
        if (terminalMsg) {
          void refreshWallet();
        }
      }
    }

    void bootstrap();
    return () => {
      active = false;
    };
  }, [
    roomCode,
    serverRoom,
    botCount,
    retryCount,
    applyServerView,
    refreshWallet,
  ]);

  // Live Socket.IO subscription with wake resilience & 3s HTTP polling fallback
  useEffect(() => {
    if (!activeCode || !roomReady) return;
    const code = activeCode.toUpperCase();
    let alive = true;
    let removed = false;
    let socketConnected = false;
    let socketLive = false;
    let reconnectTimer: number | undefined;
    let pollingInFlight = false;

    const socket = connectBlackjackSocket({
      onAuthError: () => {
        socketLive = false;
      },
    });

    let pollInterval: number | undefined;

    const stopConnection = () => {
      removed = true;
      socketLive = false;
      socketConnected = false;
      loadedRoomRef.current = false;
      if (pollInterval !== undefined) {
        window.clearInterval(pollInterval);
        pollInterval = undefined;
      }
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      socket.disconnect();
    };
    terminateRoomConnectionRef.current = stopConnection;

    const pollRoom = async () => {
      if (!alive || removed || pollingInFlight) return;
      pollingInFlight = true;
      try {
        const fresh = await fetchRoomState(code);
        if (alive && !removed) applyServerView(fresh);
      } catch (err) {
        if (!alive || removed) return;
        if (err instanceof BlackjackApiError) {
          const terminalMsg = terminalRoomErrorMessage(
            err.code,
            err.reason,
            err.message,
          );
          if (terminalMsg) {
            stopConnection();
            setLoadError(terminalMsg);
            void refreshWallet();
          }
        }
      } finally {
        pollingInFlight = false;
      }
    };

    pollInterval = window.setInterval(() => {
      if (!socketLive && !removed) {
        void pollRoom();
      }
    }, 3000);

    const joinRoom = () => {
      if (!alive || removed) return;
      socket.emit(
        "blackjack:join",
        { code },
        (ack?: {
          room?: ServerRoomView;
          error?: string;
          code?: string;
          reason?: string;
        }) => {
          if (!alive || removed) return;
          if (ack?.room) {
            socketLive = true;
            applyServerView(ack.room);
          } else {
            const terminalMsg = terminalRoomErrorMessage(
              ack?.code,
              ack?.reason,
              ack?.error,
            );
            if (terminalMsg) {
              stopConnection();
              setLoadError(terminalMsg);
              void refreshWallet();
            } else {
              socketLive = false;
            }
          }
        },
      );
    };

    socket.on("connect", () => {
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      socketConnected = true;
      joinRoom();
    });
    socket.on("disconnect", () => {
      socketConnected = false;
      socketLive = false;
    });
    socket.on("connect_error", () => {
      socketConnected = false;
      socketLive = false;
      if (alive && !removed && !socket.active && reconnectTimer === undefined) {
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = undefined;
          if (alive && !removed) socket.connect();
        }, 2000);
      }
    });
    socket.on("blackjack:state", (incoming: ServerRoomView) => {
      if (!alive || removed || incoming.code !== code) return;
      applyServerView(incoming);
    });
    socket.on(
      "blackjack:achievements",
      (payload?: { achievements?: UnlockedAchievementNotice[] }) => {
        if (!alive) return;
        const list = payload?.achievements ?? [];
        if (!list.length) return;
        window.dispatchEvent(new CustomEvent(ACHIEVEMENT_UPDATED_EVENT));
        for (const ach of list) {
          pushToast({
            title: `Achievement Unlocked: ${ach.name}`,
            message: ach.description,
            icon: "trophy",
            achievementId: ach.tier ? `${ach.id}_${ach.tier}` : ach.id,
          });
        }
      },
    );
    socket.on(
      "blackjack:removed",
      (info?: { code?: string; reason?: string }) => {
        if (!alive || (info?.code && info.code !== code)) return;
        if (
          info?.reason === "removed_by_host" ||
          info?.reason === "account_deleted" ||
          info?.reason === "room_closed"
        ) {
          stopConnection();
          setLoadError(
            info.reason === "account_deleted"
              ? "This account has been deleted."
              : info.reason === "room_closed"
                ? "This table has closed."
                : "The host removed you from this table.",
          );
        }
        void refreshWallet();
      },
    );

    if (socket.connected) {
      socketConnected = true;
      joinRoom();
    }

    const stopWake = resumeOnWake(
      () => {
        if (!alive || removed) return;
        socketLive = false;
        socket.disconnect();
        socket.connect();
        void pollRoom();
      },
      () => {
        if (!alive || removed) return;
        if (socketConnected && socket.connected) joinRoom();
        else socket.connect();
        void pollRoom();
      },
    );

    return () => {
      if (terminateRoomConnectionRef.current === stopConnection) {
        terminateRoomConnectionRef.current = null;
      }
      alive = false;
      socketConnected = false;
      socketLive = false;
      if (pollInterval !== undefined) window.clearInterval(pollInterval);
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      stopWake();
      socket.emit("blackjack:leave", { code });
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [activeCode, roomReady, retryCount, applyServerView, pushToast, refreshWallet]);

  // Authoritative server command sender with automatic 409 STALE_STATE reconciliation
  const sendCommand = useCallback(
    async (action: string, extra: Record<string, unknown> = {}): Promise<boolean> => {
      const code = activeCodeRef.current;
      if (!code) return false;
      const cur = stateRef.current;
      const token = cur.actionTokens?.[action];
      try {
        const updated = await sendRoomCommand(code, {
          action,
          revision: cur.revision,
          ...(token ? { actionToken: token } : {}),
          ...extra,
        });
        applyServerView(updated);
        return true;
      } catch (err) {
        if (err instanceof BlackjackApiError) {
          const terminalMsg = terminalRoomErrorMessage(
            err.code,
            err.reason,
            err.message,
          );
          if (terminalMsg) {
            terminateRoomConnectionRef.current?.();
            loadedRoomRef.current = false;
            setLoadError(terminalMsg);
            void refreshWallet();
            return false;
          }
          if (err.state) {
            applyServerView(err.state);
            return false;
          }
        }
        if (err instanceof Error) {
          pushToast({
            title: "Action unavailable",
            message: err.message,
            icon: "triangle-exclamation",
          });
        }
        return false;
      }
    },
    [applyServerView, pushToast, refreshWallet],
  );

  // =========================================================================
  // Visual & Audio Event Reactions (Flights, Shuffle Flutter, SFX, Turn Chime)
  // =========================================================================
  const handleFlightComplete = useCallback((flightId: string) => {
    completedFlightIdsRef.current.add(flightId);
    if (completedFlightIdsRef.current.size > 64) {
      const oldest = completedFlightIdsRef.current.values().next().value;
      if (oldest) completedFlightIdsRef.current.delete(oldest);
    }
    setFlights((prev) => prev.filter((item) => item.id !== flightId));
  }, []);

  useEffect(() => {
    const evt = state.lastEvent;
    if (!evt || evt.id === seenEventIdRef.current) return;
    seenEventIdRef.current = evt.id;

    const focusSeatId =
      (state.seats.find((s) => s.id === mySeatId) ?? state.seats[0])?.id ??
      mySeatId;

    const nextCue = getPeerActionCueFromEvent(
      evt,
      focusSeatId,
      state.seats.length > 1 ? "online" : state.mode,
    );
    if (nextCue) {
      if (peerActionTimerRef.current !== null) {
        window.clearTimeout(peerActionTimerRef.current);
      }
      setPeerActionCue(nextCue);
      peerActionTimerRef.current = window.setTimeout(() => {
        peerActionTimerRef.current = null;
        setPeerActionCue(null);
      }, getPeerActionCueDurationMs(nextCue.action, reducedMotion));
    } else if (evt.kind === "dealer_flip" || evt.kind === "dealer_hit") {
      if (peerActionTimerRef.current !== null) {
        window.clearTimeout(peerActionTimerRef.current);
        peerActionTimerRef.current = null;
      }
      setPeerActionCue(null);
    }

    const nextSelfCue = getSelfActionCueFromEvent(evt, focusSeatId);
    if (nextSelfCue) {
      if (selfActionTimerRef.current !== null) {
        window.clearTimeout(selfActionTimerRef.current);
      }
      setSelfActionCue(nextSelfCue);
      selfActionTimerRef.current = window.setTimeout(() => {
        selfActionTimerRef.current = null;
        setSelfActionCue(null);
      }, getPeerActionCueDurationMs(nextSelfCue.action, reducedMotion));
    }

    if (evt.kind === "stand") return;

    if (evt.kind === "shuffle") {
      if (shuffleSoundTimerRef.current !== null) {
        window.clearTimeout(shuffleSoundTimerRef.current);
        shuffleSoundTimerRef.current = null;
      }
      if (shuffleEndTimerRef.current !== null) {
        window.clearTimeout(shuffleEndTimerRef.current);
        shuffleEndTimerRef.current = null;
      }
      if (reducedMotion) {
        playTableSound("shuffle", sfxVolume, sfxMuted);
      } else {
        setShuffling(true);
        shuffleSoundTimerRef.current = window.setTimeout(() => {
          shuffleSoundTimerRef.current = null;
          playTableSound("shuffle", sfxVolume, sfxMuted);
        }, 150);
        shuffleEndTimerRef.current = window.setTimeout(() => {
          shuffleEndTimerRef.current = null;
          setShuffling(false);
        }, 1520);
      }
      return;
    }

    if (evt.kind === "chip_bet") {
      if (evt.amount) {
        playTableSound("chip", sfxVolume, sfxMuted);
        if (evt.seatId === mySeatId) {
          setWagerPulseKey((k) => k + 1);
        }
      }
      return;
    }

    if (
      evt.kind === "deal_card" ||
      evt.kind === "hit_card" ||
      evt.kind === "dealer_hit" ||
      evt.kind === "bust" ||
      evt.kind === "split"
    ) {
      const hasCards =
        (evt.cards && evt.cards.length > 0) || Boolean(evt.card && evt.cardId);
      if (hasCards) {
        playTableSound("deal", sfxVolume, sfxMuted);
        const nextFlights = getFlightsFromEvent(
          evt,
          mySeatId,
          reducedMotion,
        ).filter((f) => !completedFlightIdsRef.current.has(f.id));
        if (nextFlights.length > 0) {
          setFlights((prev) => {
            const existingIds = new Set(prev.map((item) => item.id));
            const unique = nextFlights.filter((f) => !existingIds.has(f.id));
            return unique.length > 0 ? [...prev.slice(-14), ...unique] : prev;
          });
        }
      }
      return;
    }

    if (evt.kind === "insurance_lost") {
      const me = state.seats.find((s) => s.id === mySeatId);
      if (me && me.insuranceBet > 0) {
        pushToast({
          title: "No Dealer Blackjack",
          message: "Insurance bet collected — play continues.",
          icon: "shield-check",
        });
      }
      return;
    }

    if (evt.kind === "dealer_flip") {
      playTableSound("flip", sfxVolume, sfxMuted);
      if (!reducedMotion) {
        setHoleCardFlipping(true);
        if (holeFlipTimerRef.current !== null) {
          window.clearTimeout(holeFlipTimerRef.current);
        }
        holeFlipTimerRef.current = window.setTimeout(() => {
          holeFlipTimerRef.current = null;
          setHoleCardFlipping(false);
        }, 560);
      }
      return;
    }

    if (evt.kind === "blackjack" || evt.kind === "settle") {
      const me = state.seats.find((s) => s.id === mySeatId);
      if (me && me.hands.length > 0) {
        const summary = summarizeSeatSettlement(me, state.dealer.cards);
        if (summary) {
          if (summary.status === "blackjack" || summary.totalNet > 0) {
            playTableSound("win", sfxVolume, sfxMuted);
          } else if (summary.totalNet < 0) {
            playTableSound("loss", sfxVolume, sfxMuted);
          } else {
            playTableSound("push", sfxVolume, sfxMuted);
          }
        }
      }
      window.dispatchEvent(new CustomEvent(ACHIEVEMENT_UPDATED_EVENT));
    }
  }, [
    state.lastEvent,
    state.seats,
    state.dealer.cards,
    state.mode,
    mySeatId,
    sfxVolume,
    sfxMuted,
    reducedMotion,
    pushToast,
  ]);

  useEffect(() => {
    if (
      state.phase !== "player_turn" &&
      state.phase !== "dealer_turn" &&
      peerActionCue !== null
    ) {
      if (peerActionTimerRef.current !== null) {
        window.clearTimeout(peerActionTimerRef.current);
        peerActionTimerRef.current = null;
      }
      setPeerActionCue(null);
    }
  }, [state.phase, peerActionCue]);

  useEffect(() => {
    if (state.phase === "betting" && selfActionCue !== null) {
      if (selfActionTimerRef.current !== null) {
        window.clearTimeout(selfActionTimerRef.current);
        selfActionTimerRef.current = null;
      }
      setSelfActionCue(null);
    }
  }, [state.phase, selfActionCue]);

  const focusSeatId =
    (state.seats.find((s) => s.id === mySeatId) ?? state.seats[0])?.id ??
    mySeatId;
  const unseenLastEvent =
    state.lastEvent && state.lastEvent.id !== seenEventIdRef.current
      ? state.lastEvent
      : null;
  const pendingPeerActionCue = getPeerActionCueFromEvent(
    unseenLastEvent,
    focusSeatId,
    state.seats.length > 1 ? "online" : state.mode,
  );
  const activePeerActionCue =
    state.phase === "player_turn" ||
    (state.phase === "dealer_turn" && !state.dealer.holeRevealed)
      ? (pendingPeerActionCue ?? peerActionCue)
      : null;

  const pendingSelfActionCue = getSelfActionCueFromEvent(
    unseenLastEvent,
    focusSeatId,
  );
  const activeSelfActionCue =
    state.phase !== "betting"
      ? (pendingSelfActionCue ?? selfActionCue)
      : null;

  const activeSeat = state.seats[state.activeSeatIndex] ?? null;
  const isSpectating = Boolean(state.spectating);
  const isFocusSeatTurn =
    state.phase === "player_turn" &&
    activeSeat?.id === focusSeatId &&
    !activePeerActionCue;
  const isMyTurn =
    !isSpectating &&
    state.phase === "player_turn" &&
    activeSeat?.id === mySeatId &&
    !activePeerActionCue;

  useEffect(() => {
    const becameMyTurn = isMyTurn && !prevIsMyTurnRef.current;
    prevIsMyTurnRef.current = isMyTurn;
    if (becameMyTurn && options.turnSoundEnabled) {
      turnSoundPlayerRef.current.play(
        options.turnSoundChoice,
        options.turnSoundVolume,
      );
    }
  }, [
    isMyTurn,
    options.turnSoundEnabled,
    options.turnSoundChoice,
    options.turnSoundVolume,
  ]);

  const mySeat =
    state.seats.find((s) => s.id === mySeatId) ?? state.seats[0];

  const mySettlement = useMemo(() => {
    if (state.phase !== "settled" || !mySeat) return null;
    return summarizeSeatSettlement(mySeat, state.dealer.cards);
  }, [state.phase, mySeat, state.dealer.cards]);

  const lastRoundDelta = useMemo(() => {
    if (!mySettlement) return null;
    return {
      key: state.roundNumber,
      amount: mySettlement.totalNet,
      tone: mySettlement.tone,
      label: mySettlement.shortLabel,
      headline: mySettlement.headline,
      soloHeadline: mySettlement.soloHeadline,
    };
  }, [mySettlement, state.roundNumber]);

  const peerSeats = useMemo(() => {
    if (!mySeat) return state.seats;
    const myIdx = state.seats.findIndex((s) => s.id === mySeat.id);
    if (myIdx < 0) return state.seats.filter((s) => s.id !== mySeat.id);
    const ordered: TableSeat[] = [];
    for (let offset = 1; offset < state.seats.length; offset += 1) {
      ordered.push(state.seats[(myIdx + offset) % state.seats.length]);
    }
    return ordered;
  }, [state.seats, mySeat]);

  const activeHand =
    mySeat?.hands[mySeat.activeHandIndex] ?? mySeat?.hands[0] ?? null;

  const canHit = isMyTurn && activeHand?.status === "active";
  const canStand = isMyTurn && activeHand?.status === "active";
  const canDouble =
    isMyTurn && Boolean(mySeat && activeHand && canDoubleHand(mySeat, activeHand));
  const canSplit =
    isMyTurn && Boolean(mySeat && activeHand && canSplitHand(mySeat, activeHand));
  const canQueueTurnAction =
    !loadError &&
    !isSpectating &&
    state.phase === "player_turn" &&
    Boolean(activeSeat && activeSeat.id !== mySeatId) &&
    !mySeat?.waitingForNextRound &&
    !mySeat?.left &&
    Boolean(
      activeHand &&
        activeHand.status === "active" &&
        activeHand.cards.length >= 2,
    );
  const canQueueHit = canQueueTurnAction;
  const canQueueStand = canQueueTurnAction;
  const canQueueDouble =
    canQueueTurnAction &&
    Boolean(mySeat && activeHand && canDoubleHand(mySeat, activeHand));
  const canQueueSplit =
    canQueueTurnAction &&
    Boolean(mySeat && activeHand && canSplitHand(mySeat, activeHand));
  const needsInsuranceDecision =
    !isSpectating &&
    state.phase === "insurance" &&
    Boolean(mySeat && canTakeInsurance(mySeat, state));

  const clearQueuedAction = useCallback(() => {
    if (queueSweepTimerRef.current !== null) {
      window.clearTimeout(queueSweepTimerRef.current);
      queueSweepTimerRef.current = null;
    }
    setQueuedActionSweeping(false);
    setQueuedAction(null);
  }, []);

  const queueAction = useCallback(
    (action: TurnActionVerb) => {
      if (!canQueueTurnAction) return;
      if (action === "double" && !canQueueDouble) return;
      if (action === "split" && !canQueueSplit) return;
      if (queueSweepTimerRef.current !== null) {
        window.clearTimeout(queueSweepTimerRef.current);
        queueSweepTimerRef.current = null;
      }
      setQueuedActionSweeping(false);
      setQueuedAction(action);
    },
    [canQueueTurnAction, canQueueDouble, canQueueSplit],
  );

  const queueContextKey = `${state.roomCode ?? ""}:${state.roundNumber}:${activeHand?.id ?? ""}`;
  useEffect(() => {
    clearQueuedAction();
  }, [queueContextKey, clearQueuedAction]);

  useEffect(() => {
    if (!queuedAction) return;

    const stillLegal =
      !loadError &&
      !isSpectating &&
      state.phase === "player_turn" &&
      !mySeat?.waitingForNextRound &&
      !mySeat?.left &&
      Boolean(activeHand && activeHand.status === "active") &&
      (queuedAction === "hit" ||
        queuedAction === "stand" ||
        (queuedAction === "double" &&
          Boolean(mySeat && activeHand && canDoubleHand(mySeat, activeHand))) ||
        (queuedAction === "split" &&
          Boolean(mySeat && activeHand && canSplitHand(mySeat, activeHand))));

    if (!stillLegal) {
      clearQueuedAction();
      return;
    }

    if (!isMyTurn) {
      if (queueSweepTimerRef.current !== null) {
        window.clearTimeout(queueSweepTimerRef.current);
        queueSweepTimerRef.current = null;
      }
      if (queuedActionSweeping) {
        setQueuedActionSweeping(false);
      }
      return;
    }

    if (queueSweepTimerRef.current !== null) return;
    setQueuedActionSweeping(true);
    const actionToFire = queuedAction;
    queueSweepTimerRef.current = window.setTimeout(() => {
      queueSweepTimerRef.current = null;
      setQueuedActionSweeping(false);
      setQueuedAction(null);
      void sendCommand(actionToFire);
    }, QUEUED_ACTION_SWEEP_MS);
  }, [
    queuedAction,
    queuedActionSweeping,
    loadError,
    isSpectating,
    state.phase,
    mySeat,
    activeHand,
    isMyTurn,
    clearQueuedAction,
    sendCommand,
  ]);

  const strategyRecommendation = useMemo(() => {
    if (state.phase !== "player_turn" || !isMyTurn || !activeHand) return null;
    return getBasicStrategyRecommendation(
      activeHand.cards,
      getDealerUpcard(state.dealer),
      { canDouble, canSplit },
    );
  }, [state.phase, isMyTurn, activeHand, state.dealer, canDouble, canSplit]);

  const isHoleCardFlipping =
    holeCardFlipping ||
    (!reducedMotion &&
      state.lastEvent?.kind === "dealer_flip" &&
      state.lastEvent.id !== seenEventIdRef.current);

  const pendingFlights = getFlightsFromEvent(
    unseenLastEvent,
    mySeatId,
    reducedMotion,
  ).filter((f) => !completedFlightIdsRef.current.has(f.id));

  const allFlights = useMemo(() => {
    if (pendingFlights.length === 0) return flights;
    const existingIds = new Set(flights.map((f) => f.id));
    const extras = pendingFlights.filter((f) => !existingIds.has(f.id));
    return extras.length > 0 ? [...flights, ...extras] : flights;
  }, [flights, pendingFlights]);

  const flyingCardIds = useMemo(
    () => new Set(allFlights.map((f) => f.id)),
    [allFlights],
  );

  const connectedPeers = useMemo(
    () => state.seats.filter((s) => !s.isBot && !s.left).length,
    [state.seats],
  );

  // Action handlers exposed to TablePage
  const addChip = useCallback(
    (amount: number) => {
      void sendCommand("add_chip", { amount });
    },
    [sendCommand],
  );

  const clearBet = useCallback(() => {
    void sendCommand("clear_bet");
  }, [sendCommand]);

  const rebet = useCallback(() => {
    void sendCommand("rebet", { amount: mySeat?.lastBet || 50 });
  }, [sendCommand, mySeat?.lastBet]);

  const lockBet = useCallback(() => {
    void sendCommand("lock_bet");
  }, [sendCommand]);

  const unlockBet = useCallback(() => {
    void sendCommand("unlock_bet");
  }, [sendCommand]);

  const performAction = useCallback(
    (action: PlayerActionType) => {
      clearQueuedAction();
      void sendCommand(action);
    },
    [clearQueuedAction, sendCommand],
  );

  const nextRound = useCallback(
    (autoRebet = false): Promise<boolean> => {
      return sendCommand("next_round", { autoRebet });
    },
    [sendCommand],
  );

  const leaveTable = useCallback(async (): Promise<void> => {
    clearQueuedAction();
    hasExplicitlyLeftRef.current = true;
    const code = activeCodeRef.current?.toUpperCase();
    if (!code) return;
    const pending = pendingUnmountLeaves.get(code);
    if (pending !== undefined) {
      window.clearTimeout(pending);
      pendingUnmountLeaves.delete(code);
    }
    if (stateRef.current.spectating || !loadedRoomRef.current) {
      void refreshWallet();
      return;
    }
    try {
      const updated = await sendRoomCommand(code, { action: "leave" });
      if (updated?.wallet) {
        setWalletFromServer(updated.wallet);
      } else {
        await refreshWallet();
      }
    } catch {
      await refreshWallet();
    }
  }, [clearQueuedAction, refreshWallet, setWalletFromServer]);

  const watchTable = useCallback((): Promise<boolean> => {
    return sendCommand("watch_table");
  }, [sendCommand]);

  const takeSeat = useCallback(
    (guestName?: string): Promise<boolean> => {
      return sendCommand("take_seat", guestName ? { guestName } : {});
    },
    [sendCommand],
  );

  const removePlayer = useCallback(
    (seatId: string): Promise<boolean> => {
      return sendCommand("remove_player", { seatId });
    },
    [sendCommand],
  );

  const claimDailyAtTable = useCallback(
    async (advanceSettled = false): Promise<boolean> => {
      const code = activeCodeRef.current ?? undefined;
      const res = await claimDaily(code);
      if (!res) return false;
      if (res.room) {
        applyServerView(res.room);
      }
      const liveState = stateRef.current;
      const liveSeat = liveState.seats.find(
        (s) => s.id === mySeatIdRef.current,
      );
      if (
        advanceSettled &&
        isMountedRef.current &&
        loadedRoomRef.current &&
        !hasExplicitlyLeftRef.current &&
        (!code || Boolean(res.room)) &&
        !liveState.closed &&
        !liveState.spectating &&
        liveState.phase === "settled" &&
        !liveSeat?.left &&
        !liveSeat?.betLocked
      ) {
        await nextRound(false);
      }
      return true;
    },
    [claimDaily, applyServerView, nextRound],
  );

  const retry = useCallback(() => {
    setRoomReady(false);
    loadedRoomRef.current = false;
    setLoadError("");
    setRetryCount((n) => n + 1);
  }, []);

  return {
    state,
    loading,
    loadError,
    retry,
    mySeat,
    peerSeats,
    activeSeat,
    activeHand,
    isFocusSeatTurn,
    isMyTurn,
    canHit,
    canStand,
    canDouble,
    canSplit,
    canQueueTurnAction,
    canQueueHit,
    canQueueStand,
    canQueueDouble,
    canQueueSplit,
    queuedAction,
    queuedActionSweeping,
    needsInsuranceDecision,
    strategyRecommendation,
    connectedPeers,
    shuffling,
    holeCardFlipping: isHoleCardFlipping,
    peerActionCue: activePeerActionCue,
    selfActionCue: activeSelfActionCue,
    flights: allFlights,
    flyingCardIds,
    wagerPulseKey,
    lastRoundDelta,
    reducedMotion,
    handleFlightComplete,
    addChip,
    clearBet,
    rebet,
    lockBet,
    unlockBet,
    queueAction,
    clearQueuedAction,
    performAction,
    nextRound,
    leaveTable,
    watchTable,
    takeSeat,
    removePlayer,
    claimDailyAtTable,
  };
}
