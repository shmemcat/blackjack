import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { AnimatedCurrency } from "../components/AnimatedNumber";
import { BasicStrategyPopover } from "../components/BasicStrategyPopover";
import { Button, ButtonLink } from "../components/Buttons";
import { Card } from "../components/Card";
import { CardFlightLayer } from "../components/CardFlightLayer";
import { FlipCard } from "../components/FlipCard";
import { ArtistSignatureLink, Icon, ProfileIconSvg } from "../components/Icon";
import { PageTitle } from "../components/PageTitle";
import { StrategyPracticeBoard } from "../components/StrategyPracticeBoard";
import { useApp } from "../context/AppContext";
import {
  CHIP_DENOMINATIONS,
  evaluateDealerVisible,
  evaluateHand,
  formatCardShort,
  formatCurrency,
  formatSignedCurrency,
  getDealerUpcard,
  insuranceCostForWager,
  MIN_BET,
} from "../game/engine";
import {
  getPeerActionCueDurationMs,
  type PeerActionCue,
} from "../game/peerActionCue";
import type {
  PastBetEntry,
  PlayerHand,
  PlayingCardData,
  TableSeat,
  TurnActionVerb,
} from "../game/types";
import {
  QUEUED_ACTION_SWEEP_MS,
  useBlackjackTable,
} from "../hooks/useBlackjackTable";
import { useCardSlideFlip } from "../hooks/useCardSlideFlip";
import { useInactivityNudge } from "../hooks/useInactivityNudge";
import {
  seatOffset,
  useMobileSeatCarousel,
} from "../hooks/useMobileSeatCarousel";
import { useTwentyOneCelebration } from "../hooks/useTwentyOneCelebration";
import { normalizeCardBack, type CardBackId } from "../lib/cardBacks";
import { computeAdaptiveOverlapPx } from "../lib/cardFanLayout";
import type { ServerRoomView } from "../lib/blackjackApi";
import { readStoredGuestName } from "../lib/lobbyStore";
import type { CreateTableRouteState, TableMode } from "./CreateGame";
import "../styles/table.css";

type QuadrantPopover = "strategy" | "menu" | "spectators";
type TableOverlay =
  | QuadrantPopover
  | "past-bets"
  | "rules"
  | "leave-confirm"
  | null;
type PendingLeaveTarget = "play" | "options" | "rules" | "home" | "user";

export interface PlayerSeatBadgeProps {
  name: string;
  iconKey?: string;
  isBot?: boolean;
  bankroll: number;
  wager?: number;
  showBet?: boolean;
  active?: boolean;
  compact?: boolean;
  liveHuman?: boolean;
  onClick?: () => void;
  title?: string;
}

export function PlayerSeatBadge({
  name,
  iconKey,
  isBot = false,
  bankroll,
  wager = 0,
  showBet = false,
  active = false,
  compact = false,
  liveHuman = false,
  onClick,
  title,
}: PlayerSeatBadgeProps) {
  const hasVisibleBet = showBet && wager > 0;
  const badgeClassName = `player-seat-badge${
    compact ? " player-seat-badge-compact" : ""
  }${onClick ? " player-seat-badge-interactive" : ""}`;

  const content = (
    <>
      <span className="player-seat-turn-ring" aria-hidden="true" />
      <span className="player-seat-name">
        {isBot ? (
          <Icon
            name="robot"
            size={compact ? 13 : 15}
            className="player-seat-icon"
          />
        ) : (
          <ProfileIconSvg
            iconKey={iconKey}
            size={compact ? 13 : 15}
            className="player-seat-icon"
          />
        )}
        <span className="player-seat-name-text" title={name}>
          {name}
        </span>
        {liveHuman && (
          <span className="player-seat-live-dot" title="Live player" />
        )}
      </span>
      <span className="player-seat-meta">
        <strong className="player-seat-bankroll">
          <AnimatedCurrency value={bankroll} />
        </strong>
        {hasVisibleBet && (
          <>
            <span className="player-seat-sep" aria-hidden="true">
              |
            </span>
            <span className="player-seat-bet">
              {formatCurrency(wager)} bet
            </span>
          </>
        )}
      </span>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={badgeClassName}
        data-active={active ? "true" : "false"}
        aria-current={active ? "step" : undefined}
        aria-pressed={active}
        title={title}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={badgeClassName}
      data-active={active ? "true" : "false"}
      aria-current={active ? "step" : undefined}
    >
      {content}
    </div>
  );
}

const SPARKLE_PATH =
  "M12 0L14.5 9.5L24 12L14.5 14.5L12 24L9.5 14.5L0 12L9.5 9.5Z";

function SpectatorEyeIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path
        fillRule="evenodd"
        d="M12 4.75C6.5 4.75 2.2 8.2 0.8 11.55C0.65 11.84 0.65 12.16 0.8 12.45C2.2 15.8 6.5 19.25 12 19.25C17.5 19.25 21.8 15.8 23.2 12.45C23.35 12.16 23.35 11.84 23.2 11.55C21.8 8.2 17.5 4.75 12 4.75ZM12 6.8A5.2 5.2 0 1 0 12 17.2A5.2 5.2 0 1 0 12 6.8ZM11.65 8.82A3.2 3.2 0 1 1 8.82 11.65A2 2 0 0 0 11.65 8.82Z"
      />
    </svg>
  );
}

function isQuadrantPopover(overlay: TableOverlay): overlay is QuadrantPopover {
  return (
    overlay === "strategy" || overlay === "menu" || overlay === "spectators"
  );
}

function modeDisplayLabel(mode: TableMode, botCount = 0): string {
  if (mode === "online") return "Online Table";
  if (mode === "practice") return "Strategy Practice";
  if (botCount > 0) return `Versus Bots (${botCount})`;
  return "Solo vs Dealer";
}

function handOutcomeBadge(hand: PlayerHand): {
  label: string;
  tone: "gold" | "success" | "danger" | "muted";
} | null {
  if (!hand.outcome) return null;
  const net = hand.net ?? 0;
  const label = formatSignedCurrency(net);
  switch (hand.outcome) {
    case "blackjack":
      return { label, tone: "gold" };
    case "win":
      return { label, tone: "success" };
    case "push":
      return { label, tone: "muted" };
    case "bust":
    case "loss":
      return { label, tone: "danger" };
  }
}

type InsuranceBadgeInfo = {
  label: string;
  tone: "gold" | "success" | "danger";
};

function insuranceBadgeForSeat(
  seat: TableSeat,
  phase: string,
  showSettledUI: boolean,
  dealerCards: readonly PlayingCardData[],
): InsuranceBadgeInfo | null {
  if (seat.insuranceBet <= 0) return null;

  if (phase === "insurance") {
    return { label: "Insured", tone: "gold" };
  }

  if (!showSettledUI) return null;

  const dealerHasBlackjack = evaluateHand(dealerCards, false).isBlackjack;
  if (dealerHasBlackjack) {
    const net = Math.round(seat.insuranceBet * 2 * 100) / 100;
    return { label: `Ins ${formatSignedCurrency(net)}`, tone: "success" };
  }

  return {
    label: `Ins ${formatSignedCurrency(-seat.insuranceBet)}`,
    tone: "danger",
  };
}

const PEER_SPEECH_LABELS: Record<TurnActionVerb, string> = {
  hit: "Hit!",
  stand: "Stand",
  double: "Double 2×",
  split: "Split!",
};

const QUEUED_ACTION_LABELS: Record<TurnActionVerb, string> = {
  hit: "Hit",
  stand: "Stand",
  double: "Double",
  split: "Split",
};

function PeerActionSpeechTag({
  cue,
  reducedMotion,
  className,
}: {
  cue: PeerActionCue;
  reducedMotion: boolean;
  className?: string;
}) {
  const durationMs = getPeerActionCueDurationMs(cue.action, reducedMotion);
  const label = PEER_SPEECH_LABELS[cue.action];
  return (
    <span
      key={cue.eventId}
      className={`peer-action-speech peer-action-speech-${cue.action}${
        className ? ` ${className}` : ""
      }`}
      data-action={cue.action}
      role="status"
      aria-live="polite"
      style={{ "--peer-speech-ms": `${durationMs}ms` } as CSSProperties}
    >
      <span className="peer-action-speech-dot" aria-hidden="true" />
      <span className="peer-action-speech-label">{label}</span>
    </span>
  );
}

const PHASE_HINT_EXIT_MS = 210;

function AnimatedPhaseHint({
  content,
  toneClass,
  reducedMotion,
}: {
  content: ReactNode | null;
  toneClass: string;
  reducedMotion: boolean;
}) {
  const open = content !== null;
  const [renderedContent, setRenderedContent] = useState<ReactNode | null>(
    content,
  );
  const [renderedToneClass, setRenderedToneClass] = useState(toneClass);

  if (open) {
    if (content !== renderedContent) {
      setRenderedContent(content);
    }
    if (toneClass !== renderedToneClass) {
      setRenderedToneClass(toneClass);
    }
  }

  useEffect(() => {
    if (open || renderedContent === null) return;
    if (reducedMotion) {
      setRenderedContent(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setRenderedContent(null);
    }, PHASE_HINT_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open, renderedContent, reducedMotion]);

  return (
    <p
      className={`phase-hint${renderedToneClass ? ` ${renderedToneClass}` : ""}`}
      data-open={open ? "true" : "false"}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-hidden={!open || undefined}
    >
      <span className="phase-hint-inner">{renderedContent}</span>
    </p>
  );
}

type ScorePillTone =
  | "default"
  | "active"
  | "gold"
  | "success"
  | "danger"
  | "muted";

/**
 * Shared smooth horizontal expand/shrink score pill (zero opacity fade).
 * Used for Dealer, Player, and Online Peer score/status pills so every pill
 * grows cleanly from 0px, resizes smoothly when text changes, and shrinks
 * back into nothing when cleared.
 */
function AnimatedScorePill({
  label,
  tone = "default",
  variant = "player",
  compact = false,
  tight = false,
  title,
}: {
  label: string;
  tone?: ScorePillTone;
  variant?: "dealer" | "player" | "peer";
  compact?: boolean;
  tight?: boolean;
  title?: string;
}) {
  const open = label.length > 0;
  const textRef = useRef<HTMLSpanElement>(null);
  const [renderedLabel, setRenderedLabel] = useState(label);
  const [renderedTone, setRenderedTone] = useState<ScorePillTone>(tone);
  const [widthPx, setWidthPx] = useState(0);

  if (open && label !== renderedLabel) {
    setRenderedLabel(label);
  }
  if (open && tone !== renderedTone) {
    setRenderedTone(tone);
  }

  useLayoutEffect(() => {
    if (!open) {
      setWidthPx(0);
      return;
    }
    const textWidth = textRef.current?.getBoundingClientRect().width ?? 0;
    // Tight compact pills have 7px horizontal padding (+2px border = 16px); compact 9px (20px); standard 12px (26px)
    const horizontalChrome = compact ? (tight ? 16 : 20) : 26;
    setWidthPx(Math.ceil(textWidth) + horizontalChrome);
  }, [open, renderedLabel, compact, tight]);

  const variantClass =
    variant === "dealer"
      ? " dealer-score-pill"
      : variant === "peer"
        ? " peer-score-pill"
        : " player-score-pill";
  const baseClass = `score-pill animated-score-pill${variantClass}${
    compact ? " score-pill-compact" : ""
  }${renderedTone !== "default" ? ` score-pill-${renderedTone}` : ""}`;

  return (
    <span
      className={baseClass}
      data-open={open ? "true" : "false"}
      aria-hidden={!open || undefined}
      title={open ? title : undefined}
      style={{ width: `${widthPx}px` }}
    >
      <span ref={textRef} className="animated-score-pill-text">
        {renderedLabel}
      </span>
    </span>
  );
}

/**
 * Unified under-card pills used for both the local player and all online peers:
 * score pill, separate gold `2×` pill when doubled, separate settled money pill,
 * and separate insurance side-bet pill when insured.
 */
function HandMetaPills({
  hand,
  flyingCardIds,
  showScore,
  showDouble = true,
  showSettledUI,
  isActiveHand,
  insuranceBadge = null,
  variant = "player",
  compact = false,
  fallbackLabel = "",
  fallbackTone = "default",
  fallbackTitle,
}: {
  hand?: PlayerHand;
  flyingCardIds: ReadonlySet<string>;
  showScore: boolean;
  showDouble?: boolean;
  showSettledUI: boolean;
  isActiveHand: boolean;
  insuranceBadge?: InsuranceBadgeInfo | null;
  variant?: "player" | "peer";
  compact?: boolean;
  fallbackLabel?: string;
  fallbackTone?: ScorePillTone;
  fallbackTitle?: string;
}) {
  const landedHandCards = hand
    ? hand.cards.filter((c) => !flyingCardIds.has(c.id))
    : [];
  const handHasFlyingCard = hand
    ? landedHandCards.length < hand.cards.length
    : false;
  const hasLandedCards = landedHandCards.length > 0;
  const ev =
    hasLandedCards && hand ? evaluateHand(landedHandCards, hand.isSplit) : null;
  const isNaturalBlackjack = Boolean(
    ev?.isBlackjack || (showSettledUI && hand?.outcome === "blackjack"),
  );
  const isBusted = Boolean(ev?.isBust);
  const outcomeInfo = hand && showSettledUI ? handOutcomeBadge(hand) : null;

  const isFinalHand = Boolean(
    hand &&
      (showSettledUI ||
        hand.status === "stood" ||
        (hand.isDoubled && !handHasFlyingCard)),
  );
  const formattedScoreLabel = ev
    ? isFinalHand && ev.soft && !ev.isBlackjack && !ev.isBust
      ? String(ev.total)
      : ev.label
    : "";

  const scoreLabel =
    hand && hasLandedCards
      ? showScore
        ? formattedScoreLabel
        : ""
      : fallbackLabel;

  const scoreTone: ScorePillTone =
    hand && hasLandedCards
      ? isNaturalBlackjack
        ? "gold"
        : isBusted
          ? "danger"
          : isActiveHand
            ? "active"
            : "default"
      : fallbackTone;

  const showDoublePill = Boolean(
    showDouble && hand?.isDoubled && !handHasFlyingCard,
  );
  const openPillCount =
    (scoreLabel ? 1 : 0) +
    (showDoublePill ? 1 : 0) +
    (outcomeInfo ? 1 : 0) +
    (insuranceBadge ? 1 : 0);
  const tight = compact && openPillCount >= 3;
  const extraPillClass = compact ? "score-pill score-pill-compact" : "score-pill";

  return (
    <div
      className={`hand-meta-row${compact ? " hand-meta-row-compact" : ""}${
        tight ? " hand-meta-row-tight" : ""
      }`}
    >
      <AnimatedScorePill
        variant={variant}
        compact={compact}
        tight={tight}
        label={scoreLabel}
        tone={scoreTone}
        title={hand && hasLandedCards ? undefined : fallbackTitle}
      />
      {showDoublePill && (
        <span className={`${extraPillClass} score-pill-gold`}>2×</span>
      )}
      {outcomeInfo && (
        <span className={`${extraPillClass} score-pill-${outcomeInfo.tone}`}>
          {outcomeInfo.label}
        </span>
      )}
      {insuranceBadge && (
        <span className={`${extraPillClass} score-pill-${insuranceBadge.tone}`}>
          {insuranceBadge.label}
        </span>
      )}
    </div>
  );
}

/**
 * Overflow-safe peer card fan: keeps cards at comfortable default overlap until
 * the next drawn/split card would hit the outer edge of the peer slot, then
 * squishes only as much as needed while never covering the top-left rank/suit.
 */
function PeerCardsFan({
  peer,
  phase,
  showSettledUI,
  isPeerActive,
  compact,
  insuranceBadge = null,
  flyingCardIds,
  backDesign,
}: {
  peer: TableSeat;
  phase: string;
  showSettledUI: boolean;
  isPeerActive: boolean;
  compact: boolean;
  insuranceBadge?: InsuranceBadgeInfo | null;
  flyingCardIds: ReadonlySet<string>;
  backDesign?: CardBackId;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const peerCards = peer.hands.flatMap((h) => h.cards);
  const isSplit = peer.hands.length > 1;
  const isDoubledSingle = !isSplit && Boolean(peer.hands[0]?.isDoubled);
  const handCountsKey = peer.hands
    .map((h) => `${h.isDoubled ? "d" : "n"}${h.cards.length}`)
    .join(",");

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateOverlap = () => {
      const slotEl = el.closest<HTMLElement>(".peer-seat-slot") ?? el;
      const slotWidth =
        el.parentElement?.clientWidth || slotEl.clientWidth || el.clientWidth;
      const availableWidth = Math.max(0, slotWidth - 6);
      const firstCard = el.querySelector<HTMLElement>(".playing-card");
      const cardW = firstCard?.offsetWidth || (window.innerWidth <= 768 ? 44 : 52);
      // On Double, spread cards wider apart (clamped by availableWidth so they never overflow)
      const defaultOverlap = isDoubledSingle
        ? cardW >= 64
          ? 8
          : cardW <= 46
            ? 8
            : 10
        : cardW >= 64
          ? 20
          : cardW <= 46
            ? 17
            : 22;
      // Preserve top-left rank ("10" + corner inset + 2px breathing room)
      const minStep = cardW >= 64 ? 22 : cardW <= 46 ? 17 : 19;
      const overlapPx = computeAdaptiveOverlapPx({
        availableWidth,
        cardWidth: cardW,
        defaultOverlap,
        minVisibleStep: minStep,
        handCardCounts: peer.hands.map((h) => h.cards.length),
        splitGap: 8,
      });

      el.style.setProperty("--peer-card-overlap", `${overlapPx}px`);
    };

    updateOverlap();
    if (typeof ResizeObserver === "undefined") return;
    const target =
      el.parentElement && el.parentElement.clientWidth > 0
        ? el.parentElement
        : (el.closest<HTMLElement>(".peer-seat-slot") ?? el);
    const observer = new ResizeObserver(updateOverlap);
    observer.observe(target);
    return () => observer.disconnect();
  }, [handCountsKey, isDoubledSingle, peer.hands]);

  return (
    <div
      ref={containerRef}
      className={`peer-seat-cards${isSplit ? " peer-seat-cards-split" : ""}`}
      data-celebrate-hand={!isSplit && peer.hands[0] ? peer.hands[0].id : undefined}
      aria-label={`${peer.displayName}'s cards`}
    >
      {isSplit ? (
        peer.hands.map((hand, handIndex) => {
          const isActiveSplitHand =
            isPeerActive &&
            handIndex === peer.activeHandIndex &&
            hand.status === "active";
          const isInactiveSplitHand =
            isPeerActive && handIndex !== peer.activeHandIndex;
          return (
            <div
              key={hand.id}
              className={`peer-split-hand${
                isInactiveSplitHand ? " peer-split-hand-inactive" : ""
              }`}
            >
              <div className="peer-split-group" data-celebrate-hand={hand.id}>
                {hand.cards.map((card) => (
                  <div
                    key={card.id}
                    className="peer-card-item"
                    data-card-slot={card.id}
                    data-flying={flyingCardIds.has(card.id) ? "true" : undefined}
                  >
                    <Card
                      card={card}
                      backDesign={backDesign}
                      size="sm"
                      highlight={showSettledUI && hand.outcome === "blackjack"}
                    />
                  </div>
                ))}
              </div>
              <HandMetaPills
                hand={hand}
                flyingCardIds={flyingCardIds}
                showScore={!(compact && showSettledUI)}
                showDouble={!(compact && showSettledUI)}
                showSettledUI={showSettledUI}
                isActiveHand={isActiveSplitHand}
                insuranceBadge={
                  !compact && handIndex === 0 ? insuranceBadge : null
                }
                variant="peer"
                compact={compact}
              />
            </div>
          );
        })
      ) : (
        <>
          {peerCards.map((card) => (
            <div
              key={card.id}
              className="peer-card-item"
              data-card-slot={card.id}
              data-flying={flyingCardIds.has(card.id) ? "true" : undefined}
            >
              <Card
                card={card}
                backDesign={backDesign}
                size="sm"
                highlight={
                  showSettledUI && peer.hands[0]?.outcome === "blackjack"
                }
              />
            </div>
          ))}
          {phase === "dealing" && peerCards.length === 1 && (
            <div
              className="peer-card-item peer-card-spacer"
              aria-hidden="true"
            />
          )}
        </>
      )}
    </div>
  );
}

export function TablePage({
  serverRoom,
}: { serverRoom?: ServerRoomView } = {}) {
  const { code } = useParams<{ code?: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();

  const routeState = (location.state as CreateTableRouteState | null) ?? null;
  const initialRoom = serverRoom ?? routeState?.room ?? null;

  const resolvedMode: TableMode = initialRoom
    ? initialRoom.mode
    : routeState?.mode
      ? routeState.mode
      : searchParams.get("mode") === "practice"
        ? "practice"
        : searchParams.get("mode") === "online"
          ? "online"
          : code
            ? "online"
            : "solo";

  if (resolvedMode === "practice") {
    return <StrategyPracticeBoard />;
  }

  return (
    <LiveTableBoard
      resolvedMode={resolvedMode}
      code={initialRoom?.code ?? code}
      serverRoom={initialRoom}
    />
  );
}

function LiveTableBoard({
  resolvedMode,
  code,
  serverRoom,
}: {
  resolvedMode: TableMode;
  code?: string;
  serverRoom: ServerRoomView | null;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    user,
    wallet,
    options,
    pushToast,
    sfxVolume,
    sfxMuted,
    registerNavigationGuard,
  } = useApp();

  const routeState = (location.state as CreateTableRouteState | null) ?? null;
  const startingBankroll =
    serverRoom?.startingBankroll ??
    routeState?.bankroll ??
    wallet?.balance ??
    (user ? 5000 : 1000);
  const initialBotCount =
    serverRoom?.botCount ?? routeState?.botCount ?? 0;

  const table = useBlackjackTable({
    mode: resolvedMode,
    roomCode: serverRoom?.code ?? (code ? code.toUpperCase() : null),
    startingBankroll,
    botCount: initialBotCount,
    serverRoom,
    onRoomCodeAllocated: (allocatedCode) => {
      if (!code) {
        navigate(`/room/${allocatedCode}`, { replace: true });
      }
    },
  });

  const {
    state,
    mySeat,
    peerSeats,
    activeSeat,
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
    holeCardFlipping,
    peerActionCue,
    selfActionCue,
    flights,
    flyingCardIds,
    wagerPulseKey,
    lastRoundDelta,
    reducedMotion,
    handleFlightComplete,
    addChip,
    clearBet,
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
  } = table;

  const effectiveMode: TableMode = state.mode;
  const isOnlineMode = effectiveMode === "online";
  const isPracticeMode = effectiveMode === "practice";
  const botCount = state.botCount ?? state.seats.filter((s) => s.isBot).length;
  const isMultiSeat = isOnlineMode || botCount > 0 || state.seats.length > 1;
  const isSpectating = Boolean(state.spectating);
  const roomCode = isOnlineMode ? (state.roomCode ?? code?.toUpperCase() ?? null) : null;
  const hasOtherHumans =
    isOnlineMode && peerSeats.some((p) => !p.isBot && !p.left);
  const openSeats = state.openSeats ?? 0;
  const walletBalance = wallet?.balance ?? mySeat?.bankroll ?? 0;
  const canClaimDailyHere = Boolean(user && wallet?.dailyAvailable);
  const [dailyBusy, setDailyBusy] = useState(false);
  const [pendingLeaveTarget, setPendingLeaveTarget] =
    useState<PendingLeaveTarget | null>(null);

  const isActiveRoundPhase =
    state.phase === "dealing" ||
    state.phase === "insurance" ||
    state.phase === "player_turn" ||
    state.phase === "dealer_turn";

  const hasActiveHand =
    !isSpectating &&
    !table.loadError &&
    isActiveRoundPhase &&
    mySeat.hands.length > 0;

  useEffect(() => {
    if (!hasActiveHand || !registerNavigationGuard) return;
    return registerNavigationGuard((destination) => {
      const target: PendingLeaveTarget =
        destination === "/"
          ? "home"
          : destination === "/user"
            ? "user"
            : destination === "/options"
              ? "options"
              : destination === "/rules"
                ? "rules"
                : "play";
      clearQueuedAction();
      setPendingLeaveTarget(target);
      setActiveOverlay("leave-confirm");
      return false;
    });
  }, [hasActiveHand, registerNavigationGuard, clearQueuedAction]);

  useEffect(() => {
    if (!hasActiveHand) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [hasActiveHand]);

  const handleLeaveToPlay = () => {
    void leaveTable().finally(() => {
      navigate("/play");
    });
  };

  const requestLeaveTo = (target: PendingLeaveTarget) => {
    if (hasActiveHand) {
      clearQueuedAction();
      setPendingLeaveTarget(target);
      setActiveOverlay("leave-confirm");
      return;
    }
    setActiveOverlay(null);
    if (target === "play") {
      handleLeaveToPlay();
    } else {
      const destination =
        target === "options"
          ? "/options"
          : target === "rules"
            ? "/rules"
            : target === "home"
              ? "/"
              : "/user";
      navigate(destination);
    }
  };

  const confirmLeaveTarget = () => {
    const target = pendingLeaveTarget ?? "play";
    setPendingLeaveTarget(null);
    setActiveOverlay(null);
    const destination =
      target === "options"
        ? "/options"
        : target === "rules"
          ? "/rules"
          : target === "home"
            ? "/"
            : target === "user"
              ? "/user"
              : "/play";
    void leaveTable().finally(() => {
      navigate(destination);
    });
  };

  const cancelLeaveConfirm = () => {
    setPendingLeaveTarget(null);
    setActiveOverlay(null);
  };

  const handleLeaveToSignIn = () => {
    void leaveTable().finally(() => {
      navigate("/user");
    });
  };

  const handleClaimDailyHere = async (advanceSettled = false) => {
    if (!canClaimDailyHere || dailyBusy) return;
    setDailyBusy(true);
    try {
      const ok = await claimDailyAtTable();
      if (ok && advanceSettled && !isSpectating && state.phase === "settled") {
        await nextRound(false);
      }
    } finally {
      setDailyBusy(false);
    }
  };
  const tableCardBack: CardBackId =
    options.cardBackDisplay === "host" && state.hostCardBack
      ? normalizeCardBack(state.hostCardBack)
      : options.cardBack;

  const [activeOverlay, setActiveOverlay] = useState<TableOverlay>(null);

  useEffect(() => {
    if (activeOverlay === "leave-confirm") {
      clearQueuedAction();
    }
  }, [activeOverlay, clearQueuedAction]);
  const boardRef = useRef<HTMLDivElement>(null);
  const quadrantRef = useRef<HTMLDivElement>(null);
  const popoverPanelRef = useRef<HTMLDivElement>(null);
  const pastBetsBtnRef = useRef<HTMLButtonElement>(null);
  const spectatorsBtnRef = useRef<HTMLButtonElement | null>(null);
  const strategyBtnRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);

  const cardLayoutKey = `${state.phase}|${state.dealer.cards
    .map((c) => c.id)
    .join(",")}|${state.seats
    .map((s) =>
      s.hands
        .map(
          (h) =>
            `${h.isDoubled ? "d:" : ""}${h.cards.map((c) => c.id).join(",")}`,
        )
        .join(";"),
    )
    .join("/")}`;

  useCardSlideFlip(boardRef, cardLayoutKey, flyingCardIds, reducedMotion);

  useTwentyOneCelebration({
    state,
    mySeatId: mySeat.id,
    flyingCardIds,
    holeCardFlipping,
    boardRef,
    reducedMotion,
    sfxVolume,
    sfxMuted,
  });

  const popoverOpen = isQuadrantPopover(activeOverlay);

  function closePopover(restoreFocus = false) {
    const previous = activeOverlay;
    setActiveOverlay(null);
    if (!restoreFocus) return;
    if (previous === "strategy") strategyBtnRef.current?.focus();
    else if (previous === "menu") menuBtnRef.current?.focus();
    else if (previous === "spectators") spectatorsBtnRef.current?.focus();
  }

  function closePastBetsModal(restoreFocus = false) {
    setActiveOverlay(null);
    if (restoreFocus) pastBetsBtnRef.current?.focus();
  }

  // Hand & Foot anchored popover viewport/frame max-height clamping
  useLayoutEffect(() => {
    if (!popoverOpen) return;
    const container = quadrantRef.current;
    const content = popoverPanelRef.current;
    if (!container || !content) return;

    const frame = container.closest<HTMLElement>(".site-frame");
    const main = container.closest("main");

    const updateHeight = () => {
      let bottom = window.innerHeight - 16;
      if (frame) {
        const frameStyle = getComputedStyle(frame);
        bottom = Math.min(
          bottom,
          frame.getBoundingClientRect().bottom -
            parseFloat(frameStyle.borderBottomWidth || "0") -
            Math.max(16, parseFloat(frameStyle.paddingBottom || "0")),
        );
      }
      if (main) {
        const mainStyle = getComputedStyle(main);
        if (/auto|scroll|hidden|clip/.test(mainStyle.overflowY)) {
          bottom = Math.min(
            bottom,
            main.getBoundingClientRect().top +
              main.clientTop +
              main.clientHeight -
              Math.max(16, parseFloat(mainStyle.paddingBottom || "0")),
          );
        }
      }
      const available = Math.max(
        180,
        bottom - content.getBoundingClientRect().top,
      );
      content.style.maxHeight = `${available}px`;
    };

    updateHeight();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(updateHeight);
    if (frame) observer?.observe(frame);
    if (main) observer?.observe(main);
    window.addEventListener("resize", updateHeight);
    document.addEventListener("scroll", updateHeight, true);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateHeight);
      document.removeEventListener("scroll", updateHeight, true);
    };
  }, [popoverOpen, activeOverlay]);

  // Overlay Escape & outside click
  useEffect(() => {
    if (!activeOverlay) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (isQuadrantPopover(activeOverlay)) {
          closePopover(true);
        } else if (activeOverlay === "past-bets") {
          closePastBetsModal(true);
        } else if (activeOverlay === "leave-confirm") {
          setPendingLeaveTarget(null);
          setActiveOverlay(null);
        } else {
          setActiveOverlay(null);
        }
      }
    }

    function handlePointerDown(e: PointerEvent) {
      if (
        isQuadrantPopover(activeOverlay) &&
        quadrantRef.current &&
        !quadrantRef.current.contains(e.target as Node)
      ) {
        setActiveOverlay(null);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [activeOverlay]);

  const isWaitingForNextRound =
    !isSpectating && isActiveRoundPhase && Boolean(mySeat.waitingForNextRound);
  const needsRebuy =
    !isSpectating &&
    !isWaitingForNextRound &&
    (state.phase === "betting" || state.phase === "settled") &&
    mySeat.bankroll < MIN_BET;

  // Desktop keyboard shortcuts (H / S / D / P / Enter)
  useEffect(() => {
    if (activeOverlay || isSpectating || table.loadError) return;

    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (
        (key === "enter" || key === " ") &&
        typeof target?.closest === "function" &&
        target.closest("button, a, [role='button'], [role='menuitem'], summary")
      ) {
        return;
      }

      if (state.phase === "player_turn") {
        if (queuedAction) {
          if (key === "escape") {
            e.preventDefault();
            clearQueuedAction();
          }
        } else if (isMyTurn) {
          if (key === "h" && canHit) {
            e.preventDefault();
            performAction("hit");
          } else if (key === "s" && canStand) {
            e.preventDefault();
            performAction("stand");
          } else if (key === "d" && canDouble) {
            e.preventDefault();
            performAction("double");
          } else if (key === "p" && canSplit) {
            e.preventDefault();
            performAction("split");
          }
        } else if (canQueueTurnAction) {
          if (key === "h" && canQueueHit) {
            e.preventDefault();
            queueAction("hit");
          } else if (key === "s" && canQueueStand) {
            e.preventDefault();
            queueAction("stand");
          } else if (key === "d" && canQueueDouble) {
            e.preventDefault();
            queueAction("double");
          } else if (key === "p" && canQueueSplit) {
            e.preventDefault();
            queueAction("split");
          }
        }
      } else if (
        state.phase === "betting" &&
        !mySeat.betLocked &&
        !needsRebuy &&
        !isWaitingForNextRound
      ) {
        if (key === "enter" && mySeat.bet >= MIN_BET) {
          e.preventDefault();
          lockBet();
        }
      } else if (
        state.phase === "settled" &&
        !mySeat.betLocked &&
        !needsRebuy &&
        !isWaitingForNextRound
      ) {
        if (key === "enter") {
          e.preventDefault();
          nextRound(false);
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeOverlay,
    isSpectating,
    table.loadError,
    state.phase,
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
    mySeat.bet,
    mySeat.betLocked,
    needsRebuy,
    isWaitingForNextRound,
    queueAction,
    clearQueuedAction,
    performAction,
    lockBet,
    nextRound,
  ]);

  const anyCardInMotion = flyingCardIds.size > 0 || holeCardFlipping;

  const canActMultiplayer =
    isOnlineMode &&
    hasOtherHumans &&
    !isSpectating &&
    !isWaitingForNextRound &&
    !table.loadError &&
    !activeOverlay &&
    !anyCardInMotion &&
    ((isMyTurn && !queuedAction) ||
      needsInsuranceDecision ||
      (state.phase === "betting" && !mySeat.betLocked && !needsRebuy) ||
      (state.phase === "settled" && !mySeat.betLocked && !needsRebuy));

  const nudgeDecision = `${state.roomCode ?? ""}:${state.roundNumber}:${state.phase}:${mySeat.betLocked ? 1 : 0}:${mySeat.activeHandIndex}:${mySeat.hands.length}:${mySeat.hands[mySeat.activeHandIndex]?.cards.length ?? 0}`;
  const nudge = useInactivityNudge(canActMultiplayer, nudgeDecision);

  const showSettledUI = state.phase === "settled" && !anyCardInMotion;
  const isWaitingForNextHand =
    showSettledUI && !isSpectating && mySeat.betLocked;
  const landedDealer = {
    ...state.dealer,
    holeRevealed: state.dealer.holeRevealed && !holeCardFlipping,
    cards: state.dealer.cards.filter((c) => !flyingCardIds.has(c.id)),
  };
  const dealerDisplay = evaluateDealerVisible(landedDealer);
  const showPlayerHandTotal = showSettledUI || options.showHandTotal;

  // Track dealer hole card reveal transition so the hole card rises from z-index 1 -> 3
  // at the 90deg vertical midpoint of its 520ms 3D flip (landing on top of the left card).
  const [animatedRevealCardId, setAnimatedRevealCardId] = useState<string | null>(
    null,
  );
  const prevHoleRevealedRef = useRef<boolean>(state.dealer.holeRevealed);
  useEffect(() => {
    if (state.dealer.holeRevealed && !prevHoleRevealedRef.current) {
      setAnimatedRevealCardId(state.dealer.cards[0]?.id ?? null);
    } else if (!state.dealer.holeRevealed) {
      setAnimatedRevealCardId(null);
    }
    prevHoleRevealedRef.current = state.dealer.holeRevealed;
  }, [state.dealer.holeRevealed, state.dealer.cards]);

  const activeWager =
    state.phase === "betting"
      ? mySeat.bet
      : mySeat.hands.reduce((sum, h) => sum + h.wager, 0);

  const availableChipsForBetting =
    state.phase === "betting"
      ? Math.max(0, mySeat.bankroll - mySeat.bet)
      : mySeat.bankroll;

  const displayBankroll =
    state.phase === "betting"
      ? Math.max(0, mySeat.bankroll - mySeat.bet)
      : mySeat.bankroll;
  const viewerBankroll = isSpectating ? walletBalance : displayBankroll;
  const viewerWager = isSpectating ? 0 : activeWager;

  const shoeRemaining = state.shoeRemaining ?? state.shoe.length;
  const shoePercent = Math.round((shoeRemaining / state.shoeTotal) * 100);

  const isPlayerSeatActive =
    !isSpectating &&
    ((state.phase === "betting" && !mySeat.betLocked) ||
      needsInsuranceDecision ||
      isMyTurn);
  const isFocusSeatBadgeActive = isSpectating
    ? isFocusSeatTurn
    : isPlayerSeatActive;

  const showBetOnSeatBadge =
    (state.phase !== "betting" || mySeat.betLocked) && activeWager > 0;

  const orderedSeats = isMultiSeat ? [mySeat, ...peerSeats] : [mySeat];
  const seatCount = orderedSeats.length;
  const activeTurnCarouselIndex = (() => {
    if (!isMultiSeat) return 0;
    if (peerActionCue) {
      const idx = orderedSeats.findIndex((s) => s.id === peerActionCue.seatId);
      if (idx >= 0) return idx;
    }
    if (state.phase === "player_turn" && activeSeat) {
      const idx = orderedSeats.findIndex((s) => s.id === activeSeat.id);
      if (idx >= 0) return idx;
    }
    return 0;
  })();
  const carousel = useMobileSeatCarousel(seatCount, activeTurnCarouselIndex);
  const { mobile, cycled, viewedSeat, following } = carousel;
  const spectatorUsers = state.spectators?.users ?? [];
  const spectatorGuestCount = state.spectators?.guestCount ?? 0;
  const totalSpectators = spectatorUsers.length + spectatorGuestCount;
  const showSpectatorsControl = isOnlineMode && !mobile && totalSpectators > 0;

  useEffect(() => {
    if (activeOverlay === "spectators" && !showSpectatorsControl) {
      setActiveOverlay(null);
    }
  }, [activeOverlay, showSpectatorsControl]);
  const mobileLayout = mobile
    ? cycled
      ? "cycle"
      : seatCount === 1
        ? "solo"
        : "overview"
    : undefined;
  const viewedSeatObj = orderedSeats[viewedSeat] ?? mySeat;
  const needOwnSeat =
    !isSpectating && cycled && viewedSeat !== 0 && isPlayerSeatActive;

  // Build live Past Bets list (prepend active round row while cards are in play)
  const liveHandEntry: PastBetEntry | null =
    !isSpectating &&
    state.phase !== "betting" &&
    state.phase !== "settled" &&
    mySeat.hands.length > 0 &&
    mySeat.hands[0].cards.length > 0
      ? {
          id: `live-r${state.roundNumber}`,
          handNumber: state.roundNumber,
          status: "active",
          yourCards:
            mySeat.hands.length > 1
              ? `${mySeat.hands
                  .map((h) => {
                    const ev = evaluateHand(h.cards, h.isSplit);
                    return ev.isBust ? "Bust" : String(ev.total);
                  })
                  .join(" · ")} (Split)`
              : `${mySeat.hands[0].cards.map(formatCardShort).join(" ")} · ${
                  evaluateHand(mySeat.hands[0].cards, false).label
                }`,
          dealerCards: state.dealer.holeRevealed
            ? state.dealer.cards.map(formatCardShort).join(" ")
            : getDealerUpcard(state.dealer)
              ? `? ${formatCardShort(getDealerUpcard(state.dealer)!)}`
              : "—",
          bet: activeWager,
          betNote:
            mySeat.hands.length > 1
              ? `${mySeat.hands.length} Hands`
              : mySeat.hands.some((h) => h.isDoubled)
                ? "Doubled"
                : undefined,
          net: null,
          outcomeLabel: "In Progress",
        }
      : null;

  const seatHistory = isSpectating ? [] : (mySeat.history ?? state.history);

  const pastBets: readonly PastBetEntry[] = liveHandEntry
    ? [liveHandEntry, ...seatHistory]
    : seatHistory;

  const handsPlayedCount = seatHistory.length;
  const sessionNet = seatHistory.reduce(
    (sum, entry) => sum + (entry.net ?? 0),
    0,
  );

  const strategyAccuracyPct =
    state.strategyStats.decisions > 0
      ? Math.round(
          (state.strategyStats.optimal / state.strategyStats.decisions) * 100,
        )
      : null;

  const insuranceCost =
    mySeat.hands[0] ? insuranceCostForWager(mySeat.hands[0].wager) : 0;
  const isPlayerNaturalOnInsurance =
    state.phase === "insurance" &&
    mySeat.hands.length === 1 &&
    evaluateHand(mySeat.hands[0].cards, false).isBlackjack;

  function togglePopover(target: QuadrantPopover) {
    setActiveOverlay((prev) => (prev === target ? null : target));
  }

  function handleCopyRoomLink() {
    if (!roomCode) return;
    const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
    const inviteUrl = `${window.location.origin}${basePath}/game/lobby/${encodeURIComponent(roomCode)}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(inviteUrl).catch(() => {});
    }
    pushToast({
      title: `Room ${roomCode} link copied`,
      message: "Share this link so friends can drop into an open seat anytime.",
      icon: "copy",
    });
  }

  function outOfChipsHint(): string {
    if (canClaimDailyHere) {
      return "Out of chips — claim your Daily $1,000 to keep playing";
    }
    return user
      ? "Out of chips — come back tomorrow for Daily $1,000"
      : "Out of guest chips — sign in for $5,000 + Daily $1,000";
  }

  function renderPhaseHint(): ReactNode | null {
    if (isWaitingForNextRound) {
      return mobile ? "Joining next hand…" : "Seated — you'll be dealt in on the next hand";
    }

    if (state.phase === "betting") {
      if (isSpectating) {
        return mobile ? (
          <>
            Waiting for bets
            <span className="waiting-ellipsis" aria-hidden="true">
              ...
            </span>
          </>
        ) : (
          <>
            Waiting for players to place wagers
            <span className="waiting-ellipsis" aria-hidden="true">
              ...
            </span>
          </>
        );
      }
      if (needsRebuy) {
        return outOfChipsHint();
      }
      if (mySeat.betLocked) {
        return mobile ? (
          <>
            Waiting for bets
            <span className="waiting-ellipsis" aria-hidden="true">
              ...
            </span>
          </>
        ) : (
          <>
            Waiting for other wagers
            <span className="waiting-ellipsis" aria-hidden="true">
              ...
            </span>
          </>
        );
      }
      return null;
    }

    if (state.phase === "insurance") {
      if (!needsInsuranceDecision) return "Waiting for insurance…";
      if (mobile) {
        return isPlayerNaturalOnInsurance
          ? "Dealer shows Ace. Even money?"
          : "Dealer shows Ace. Insurance?";
      }
      return isPlayerNaturalOnInsurance
        ? `Dealer shows Ace — Take Even Money (1:1) or play for 3:2?`
        : `Dealer shows Ace — Take ${formatCurrency(insuranceCost)} Insurance (2:1)?`;
    }

    if (state.phase === "player_turn" && queuedAction) {
      const verbLabel = QUEUED_ACTION_LABELS[queuedAction];
      if (queuedActionSweeping) {
        return mobile
          ? `Playing ${verbLabel}…`
          : `Playing ${verbLabel}… click Undo to cancel`;
      }
      return mobile
        ? `Queued: ${verbLabel}`
        : `Queued: ${verbLabel} — waiting for your turn`;
    }

    if (!showSettledUI) {
      return null;
    }

    if (isWaitingForNextHand) {
      return mobile ? (
        <>
          Waiting for bets
          <span className="waiting-ellipsis" aria-hidden="true">
            ...
          </span>
        </>
      ) : (
        <>
          Waiting for other wagers
          <span className="waiting-ellipsis" aria-hidden="true">
            ...
          </span>
        </>
      );
    }

    if (isSpectating) {
      return "Round complete";
    }

    if (mySeat.hands.length === 0) {
      if (needsRebuy) {
        return outOfChipsHint();
      }
      return "Ready for the next hand";
    }

    return isOnlineMode
      ? (lastRoundDelta?.headline ?? state.statusMessage)
      : (lastRoundDelta?.soloHeadline ?? state.statusMessage);
  }

  const phaseHintContent = renderPhaseHint();
  const phaseHintToneClass =
    showSettledUI && !isWaitingForNextHand
      ? isSpectating || mySeat.hands.length === 0
        ? "phase-hint-push"
        : lastRoundDelta?.tone === "gold"
          ? "phase-hint-result"
          : lastRoundDelta?.tone === "success"
            ? "phase-hint-win"
            : lastRoundDelta?.tone === "danger"
              ? "phase-hint-loss"
              : "phase-hint-push"
      : needsInsuranceDecision || Boolean(state.phase === "player_turn" && queuedAction)
        ? "phase-hint-turn"
        : "";

  const isBetLockedVisual =
    state.phase === "betting" &&
    mySeat.betLocked &&
    activeWager > 0;

  const wagerCircleTone =
    showSettledUI && lastRoundDelta
      ? lastRoundDelta.tone === "gold" || lastRoundDelta.tone === "success"
        ? "wager-circle-win"
        : lastRoundDelta.tone === "danger"
          ? "wager-circle-loss"
          : "wager-circle-filled"
      : isBetLockedVisual
        ? "wager-circle-locked"
        : activeWager > 0
          ? "wager-circle-filled"
          : "";

  const settledChipText =
    showSettledUI && lastRoundDelta
      ? lastRoundDelta.amount === 0
        ? lastRoundDelta.label === "Insured"
          ? "$0"
          : "Push"
        : formatSignedCurrency(lastRoundDelta.amount)
      : "";
  const activeWagerText = activeWager > 0 ? formatCurrency(activeWager) : "";

  const wagerCircleNode = (
    <div className="wager-circle-wrap">
      <div
        key={wagerPulseKey}
        className={`wager-circle ${wagerCircleTone}${
          wagerPulseKey > 0 ? " wager-circle-pulse" : ""
        }`}
        aria-label={`Current wager ${formatCurrency(activeWager)}`}
      >
        {showSettledUI && lastRoundDelta ? (
          <span
            className="wager-circle-amount"
            data-long={settledChipText.length >= 6 ? "true" : undefined}
          >
            {settledChipText}
          </span>
        ) : activeWager > 0 ? (
          <>
            <span
              className="wager-circle-amount"
              data-long={activeWagerText.length >= 6 ? "true" : undefined}
            >
              {activeWagerText}
            </span>
            <span className="wager-circle-caption">Wager</span>
          </>
        ) : (
          <span className="wager-circle-caption">
            {isSpectating ? "Watching" : "Place Bet"}
          </span>
        )}
      </div>
    </div>
  );

  const chipTrayNode =
    !isSpectating && state.phase === "betting" && !mySeat.betLocked && !needsRebuy ? (
      <div
        key="chip-tray"
        className="chip-tray"
        role="group"
        aria-label="Parlor chip denominations"
      >
        {CHIP_DENOMINATIONS.map((denom) => (
          <button
            key={denom}
            type="button"
            className={`parlor-chip chip-${denom}`}
            disabled={denom > availableChipsForBetting}
            onClick={() => {
              nudge.reset();
              addChip(denom);
            }}
            aria-label={`Add $${denom} chip`}
          >
            <span className="parlor-chip-label">${denom}</span>
          </button>
        ))}
      </div>
    ) : null;

  const onlineWagerStageNode = (
    <div key="wager-stage" className="wager-stage">
      {wagerCircleNode}
      {chipTrayNode ??
        (mobile && state.phase === "betting" ? (
          <div className="chip-tray-spacer" aria-hidden="true" />
        ) : null)}
    </div>
  );

  // Live Strategy Practice Coach Banner
  const coachBannerText = (() => {
    if (!isPracticeMode) return null;
    if (strategyRecommendation) {
      return strategyRecommendation.tip;
    }
    if (state.phase === "betting") {
      return "Basic Strategy (6-Deck H17): Keep flat unit wagers around 2–5% of your bankroll for steady, low-variance shoes.";
    }
    if (state.strategyStats.lastFeedback) {
      const fb = state.strategyStats.lastFeedback;
      return fb.correct
        ? `Optimal play! (${strategyAccuracyPct ?? 100}% session accuracy · ${state.strategyStats.currentStreak} streak)`
        : `Tip: ${fb.explanation} (${strategyAccuracyPct ?? 0}% session accuracy)`;
    }
    if (state.phase === "settled") {
      return lastRoundDelta?.headline ?? state.statusMessage;
    }
    return "Basic Strategy (6-Deck H17): Watch the dealer's upcard to guide each decision.";
  })();

  const coachBannerNode =
    isPracticeMode && coachBannerText ? (
      <aside className="coach-banner" aria-label="Strategy practice hint">
        <Icon name="shield-check" size={16} className="coach-banner-icon" />
        <span>{coachBannerText}</span>
      </aside>
    ) : null;

  const playerZoneNode = (
    <section
      className="player-zone"
      aria-label="Player hands"
      data-carousel-seat={cycled ? 0 : undefined}
      data-offscreen={cycled && viewedSeat !== 0 ? "true" : undefined}
      aria-hidden={cycled && viewedSeat !== 0 ? true : undefined}
      ref={(node) => {
        if (node) node.inert = cycled && viewedSeat !== 0;
      }}
      style={
        cycled
          ? ({
              "--seat-offset": seatOffset(0, viewedSeat, seatCount),
            } as CSSProperties)
          : undefined
      }
    >
      {selfActionCue && (
        <PeerActionSpeechTag
          cue={selfActionCue}
          reducedMotion={reducedMotion}
          className="player-action-speech"
        />
      )}
      <div
        className="player-hand-stage"
        data-playing={state.phase !== "betting" ? "true" : undefined}
      >
        {state.phase === "betting" ? (
          isMultiSeat || mobile ? (
            onlineWagerStageNode
          ) : (
            chipTrayNode
          )
        ) : (
          mySeat.hands.length > 0 && (
            <div
              key="hands-row"
              className={`hands-row ${
                mySeat.hands.length > 1 ? "hands-row-split" : ""
              }`}
            >
              {mySeat.hands.map((hand, handIndex) => {
                const landedHandCards = hand.cards.filter(
                  (c) => !flyingCardIds.has(c.id),
                );
                const ev = evaluateHand(landedHandCards, hand.isSplit);
                const isSplitHand = mySeat.hands.length > 1;
                const isActiveHand =
                  isFocusSeatTurn &&
                  handIndex === mySeat.activeHandIndex &&
                  hand.status === "active";
                const isActiveSplitHand = isSplitHand && isActiveHand;
                const isInactiveSplitHand =
                  isSplitHand &&
                  isFocusSeatTurn &&
                  handIndex !== mySeat.activeHandIndex;
                const isWinner =
                  showSettledUI &&
                  (hand.outcome === "blackjack" || hand.outcome === "win");
                const isNaturalWinner =
                  showSettledUI && hand.outcome === "blackjack";
                const isBusted = ev.isBust;
                const needsDealSpacer =
                  state.phase === "dealing" && hand.cards.length === 1;

                return (
                  <div
                    key={hand.id}
                    className={`hand-panel ${
                      isActiveSplitHand ? "hand-panel-active" : ""
                    } ${isInactiveSplitHand ? "hand-panel-inactive" : ""} ${
                      isWinner ? "hand-panel-winner" : ""
                    } ${isBusted && !isWinner ? "hand-panel-busted" : ""}`}
                    data-active={
                      isSplitHand
                        ? isActiveSplitHand
                          ? "true"
                          : "false"
                        : undefined
                    }
                  >
                    <div
                      className={`card-fan${
                        hand.isDoubled ? " card-fan-doubled" : ""
                      }${isNaturalWinner ? " sparkle-container" : ""}`}
                      data-celebrate-hand={hand.id}
                    >
                      {isNaturalWinner && (
                        <>
                          {[0, 1, 2, 3, 4].map((idx) => (
                            <svg
                              key={idx}
                              className="sparkle-svg"
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                            >
                              <path d={SPARKLE_PATH} />
                            </svg>
                          ))}
                        </>
                      )}
                      {hand.cards.map((card) => (
                        <div
                          key={card.id}
                          className="card-fan-item"
                          data-card-slot={card.id}
                          data-flying={
                            flyingCardIds.has(card.id) ? "true" : undefined
                          }
                        >
                          <Card card={card} size="lg" highlight={isWinner} />
                        </div>
                      ))}
                      {needsDealSpacer && (
                        <div
                          className="card-fan-item card-fan-spacer"
                          aria-hidden="true"
                        />
                      )}
                    </div>

                    <HandMetaPills
                      hand={hand}
                      flyingCardIds={flyingCardIds}
                      showScore={showPlayerHandTotal}
                      showSettledUI={showSettledUI}
                      isActiveHand={isActiveHand}
                      insuranceBadge={
                        handIndex === 0
                          ? insuranceBadgeForSeat(
                              mySeat,
                              state.phase,
                              showSettledUI,
                              state.dealer.cards,
                            )
                          : null
                      }
                      variant="player"
                    />
                  </div>
                );
              })}
            </div>
          )
        )}
      </div>

      {/* Sister-Site Player Seat Badge (Centered Above Action Dock) */}
      <div
        className="seats-rail seats-rail-solo"
        aria-label={isSpectating ? `${mySeat.displayName}'s seat` : "Your seat"}
      >
        <PlayerSeatBadge
          name={mySeat.displayName}
          iconKey={mySeat.iconKey}
          bankroll={displayBankroll}
          wager={activeWager}
          showBet={showBetOnSeatBadge}
          active={isFocusSeatBadgeActive}
        />
      </div>

      {!isMultiSeat && coachBannerNode}
    </section>
  );

  if (table.loadError) {
    return (
      <section
        className="page table-error-page"
        aria-label="Blackjack table unavailable"
      >
        <PageTitle title="TABLE UNAVAILABLE" longTitle />
        <div className="page-body table-error-body">
          <p role="alert" className="table-error-message">
            {table.loadError}
          </p>
          <div className="btn-stack table-error-actions">
            <Button label="Try Again" onClick={table.retry} />
            <ButtonLink
              to="/play"
              label="Back to Play"
              variant="secondary"
            />
            <ButtonLink to="/" label="Home" variant="secondary" />
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className="table-page"
      data-mobile-layout={mobileLayout}
      aria-label="Blackjack playing table"
    >
      {/* Parlor Table Surface — starts directly beneath the navbar */}
      <div
        ref={boardRef}
        className="table-arena"
        data-online={isMultiSeat || undefined}
        data-mobile-layout={mobileLayout}
        data-popover-open={popoverOpen || undefined}
      >
        <div className="table-arena-backdrop" aria-hidden="true" />

        {/* Upper-Left Parlor Shoe Anchor + Upper-Right Quadrant Controls */}
        <div
          className="table-arena-top"
          data-popover-open={popoverOpen || undefined}
        >
          <div className="table-top-left">
            <div
              className="table-shoe"
              data-shuffling={shuffling ? "true" : "false"}
              title={`${state.decks}-deck shoe · ${shoeRemaining} of ${state.shoeTotal} cards remaining`}
              aria-label={`Card shoe with ${shoeRemaining} cards remaining`}
            >
              <span className="table-shoe-stack" data-shoe-anchor="true">
                <Card
                  faceDown
                  backDesign={tableCardBack}
                  className="table-shoe-card"
                />
                {shuffling && (
                  <>
                    <span className="table-shoe-shuffle-card" aria-hidden="true">
                      <Card
                        faceDown
                        backDesign={tableCardBack}
                        className="table-shoe-card"
                      />
                    </span>
                    <span className="table-shoe-shuffle-card" aria-hidden="true">
                      <Card
                        faceDown
                        backDesign={tableCardBack}
                        className="table-shoe-card"
                      />
                    </span>
                  </>
                )}
              </span>
              <span className="table-shoe-label">
                Shoe <small>{shoeRemaining}</small>
              </span>
            </div>

            {isOnlineMode && roomCode && (
              <button
                type="button"
                className="rules-pill table-room-code-pill"
                onClick={handleCopyRoomLink}
                title={`Copy invite link for room ${roomCode} (${connectedPeers}/${state.capacity ?? 6} seated)`}
                aria-label={`Copy invite link for room ${roomCode}`}
              >
                <span>{roomCode}</span>
                <span className="table-room-seat-count">
                  {connectedPeers}/{state.capacity ?? 6}
                </span>
                <Icon name="copy" size={11} />
              </button>
            )}

            {isSpectating && (
              <span className="rules-pill table-spectator-pill" role="status">
                Watching
              </span>
            )}

            {isPracticeMode && (
              <span className="rules-pill table-practice-pill">
                Practice
                {strategyAccuracyPct !== null ? ` · ${strategyAccuracyPct}%` : ""}
              </span>
            )}
          </div>

          <div
            className="table-quadrant-controls"
            data-popover-open={popoverOpen || undefined}
          >
            <button
              ref={pastBetsBtnRef}
              type="button"
              className="past-bets-pill"
              data-active={activeOverlay === "past-bets" || undefined}
              aria-label="View past bets"
              aria-haspopup="dialog"
              aria-expanded={activeOverlay === "past-bets"}
              onClick={() =>
                setActiveOverlay((prev) =>
                  prev === "past-bets" ? null : "past-bets",
                )
              }
            >
              <span className="past-bets-pill-full">Past Bets</span>
              <span className="past-bets-pill-short" aria-hidden="true">
                Bets
              </span>
            </button>

            <div className="table-quadrant-icons" ref={quadrantRef}>
              {showSpectatorsControl && (
                <button
                  ref={spectatorsBtnRef}
                  type="button"
                  className="table-spectators-btn"
                  data-active={activeOverlay === "spectators" || undefined}
                  aria-label={
                    totalSpectators === 1
                      ? "1 spectator watching"
                      : `${totalSpectators} spectators watching`
                  }
                  title={`${totalSpectators} watching`}
                  aria-haspopup="dialog"
                  aria-expanded={activeOverlay === "spectators"}
                  onClick={() => togglePopover("spectators")}
                >
                  <SpectatorEyeIcon className="table-spectators-eye" />
                  <span className="table-spectators-count">
                    {totalSpectators}
                  </span>
                </button>
              )}

              <button
                ref={strategyBtnRef}
                type="button"
                className="table-icon-btn"
                data-active={activeOverlay === "strategy" || undefined}
                aria-label="Basic strategy tables"
                title="Basic strategy tables"
                aria-haspopup="dialog"
                aria-expanded={activeOverlay === "strategy"}
                onClick={() => togglePopover("strategy")}
              >
                <Icon name="receipt" size={18} />
              </button>

              <button
                ref={menuBtnRef}
                type="button"
                className="table-icon-btn"
                data-active={activeOverlay === "menu" || undefined}
                aria-label="Game menu and table info"
                title="Game menu"
                aria-haspopup="dialog"
                aria-expanded={activeOverlay === "menu"}
                onClick={() => togglePopover("menu")}
              >
                <Icon name="bars" size={18} />
              </button>

              {/* Anchored Popup 0: Spectators Watching */}
              {showSpectatorsControl && activeOverlay === "spectators" && (
                <div
                  ref={popoverPanelRef}
                  className="game-menu-panel spectator-popover-panel"
                  role="dialog"
                  aria-labelledby="spectators-popover-title"
                >
                  <div className="game-menu-heading spectator-popover-heading">
                    <h2
                      id="spectators-popover-title"
                      className="spectator-popover-title"
                    >
                      <SpectatorEyeIcon className="spectator-popover-title-eye" />
                      <span>Watching ({totalSpectators})</span>
                    </h2>
                    <button
                      type="button"
                      className="game-menu-close"
                      aria-label="Close spectators"
                      onClick={() => closePopover(true)}
                    >
                      <Icon name="xmark" size={16} />
                    </button>
                  </div>

                  <ul className="spectator-popover-list">
                    {spectatorUsers.map((spec, idx) => (
                      <li
                        key={`${spec.name}-${spec.you ? "you" : idx}`}
                        className="spectator-popover-row"
                      >
                        <ProfileIconSvg
                          iconKey={spec.icon}
                          size={15}
                          className="spectator-popover-icon"
                        />
                        <span
                          className="spectator-popover-name"
                          title={spec.name}
                        >
                          {spec.name}
                        </span>
                        {spec.you && (
                          <span className="spectator-you-badge">you</span>
                        )}
                      </li>
                    ))}
                    {spectatorGuestCount > 0 && (
                      <li className="spectator-popover-row spectator-popover-guest-row">
                        <ProfileIconSvg
                          iconKey="user"
                          size={14}
                          className="spectator-popover-guest-icon"
                        />
                        <span className="spectator-popover-guest-label">
                          {spectatorGuestCount === 1
                            ? "1 guest"
                            : `${spectatorGuestCount} guests`}
                        </span>
                      </li>
                    )}
                  </ul>
                </div>
              )}

              {/* Anchored Popup 1: Basic Strategy Tables */}
              {activeOverlay === "strategy" && (
                <BasicStrategyPopover
                  panelRef={popoverPanelRef}
                  recommendation={strategyRecommendation}
                  onClose={() => closePopover(true)}
                />
              )}

            {/* Anchored Popup 2: Game Menu & Info */}
            {activeOverlay === "menu" && (
              <div
                ref={popoverPanelRef}
                className="game-menu-panel table-popover-menu"
                role="dialog"
                aria-labelledby="game-menu-title"
              >
                <div className="game-menu-heading">
                  <div>
                    <h2 id="game-menu-title">Game Menu</h2>
                    <p className="game-menu-subtitle">
                      {modeDisplayLabel(effectiveMode, botCount)}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="game-menu-close"
                    aria-label="Close game menu"
                    onClick={() => closePopover(true)}
                  >
                    <Icon name="xmark" size={16} />
                  </button>
                </div>

                <dl className="game-menu-facts">
                  <div>
                    <dt>Mode</dt>
                    <dd>{modeDisplayLabel(effectiveMode, botCount)}</dd>
                  </div>
                  {isOnlineMode && (
                    <div>
                      <dt>Seats</dt>
                      <dd className="tabular-val">
                        {connectedPeers} / {state.capacity ?? 6} seated
                      </dd>
                    </div>
                  )}
                  <div className="game-menu-shoe-row">
                    <div className="game-menu-shoe-top">
                      <dt>Shoe #{state.shoeNumber}</dt>
                      <dd>
                        {state.decks}-Deck · {shoeRemaining} / {state.shoeTotal}{" "}
                        left
                      </dd>
                    </div>
                    <div className="shoe-track" aria-hidden="true">
                      <div
                        className="shoe-fill"
                        style={{ width: `${shoePercent}%` }}
                      />
                      <span className="shoe-cut-mark" title="Cut card" />
                    </div>
                  </div>
                  <div>
                    <dt>House Rules</dt>
                    <dd>3:2 Natural · Dealer Hits Soft 17</dd>
                  </div>
                  <div>
                    <dt>Bankroll</dt>
                    <dd className="tabular-val">
                      {formatCurrency(viewerBankroll)}
                    </dd>
                  </div>
                  <div>
                    <dt>Active Wager</dt>
                    <dd className="tabular-val">
                      {formatCurrency(viewerWager)}
                    </dd>
                  </div>
                  {roomCode && (
                    <div className="game-menu-room-row">
                      <dt>Room Code</dt>
                      <dd>
                        <button
                          type="button"
                          className="room-code-pill"
                          onClick={handleCopyRoomLink}
                          title={`Copy invite link for room ${roomCode}`}
                          aria-label={`Copy invite link for room ${roomCode}`}
                        >
                          <span>{roomCode}</span>
                          <Icon name="copy" size={11} />
                        </button>
                      </dd>
                    </div>
                  )}
                </dl>

                <hr className="game-menu-hr" />

                <div className="game-menu-actions">
                  <button
                    type="button"
                    className="game-menu-action"
                    onClick={() => setActiveOverlay("rules")}
                  >
                    <Icon name="cards" size={15} />
                    <span className="game-menu-action-text">
                      <strong>Table Rules</strong>
                    </span>
                  </button>

                  {isOnlineMode && state.isHost && hasOtherHumans && (
                    <div className="game-menu-host-players">
                      <span className="game-menu-section-label">Seated Players</span>
                      {peerSeats
                        .filter((p) => !p.isBot && !p.left)
                        .map((peer) => (
                          <div key={peer.id} className="game-menu-peer-row">
                            <span className="game-menu-peer-name">
                              {peer.displayName}
                            </span>
                            <button
                              type="button"
                              className="game-menu-kick-btn"
                              onClick={() => {
                                void removePlayer(peer.id);
                              }}
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                    </div>
                  )}

                  <button
                    type="button"
                    className="game-menu-action"
                    onClick={() => requestLeaveTo("options")}
                  >
                    <Icon name="gear" size={15} />
                    <span className="game-menu-action-text">
                      <strong>Options</strong>
                    </span>
                  </button>
                </div>

                <hr className="game-menu-hr" />

                <Button
                  label="Leave Table"
                  variant="secondary"
                  fullWidth
                  className="game-menu-leave"
                  onClick={() => requestLeaveTo("play")}
                />
              </div>
            )}
            </div>
          </div>
        </div>

        {/* Dealer Zone */}
        <section className="dealer-zone" aria-label="Dealer hand">
          <div className="seat-header dealer-seat-header">
            <span className="seat-pill">
              <Icon name="crown-solid" size={12} className="seat-pill-icon" />
              <span className="seat-pill-label">Dealer</span>
            </span>
            <AnimatedScorePill
              variant="dealer"
              label={
                landedDealer.cards.length > 0
                  ? showSettledUI &&
                    dealerDisplay.eval &&
                    dealerDisplay.eval.soft &&
                    !dealerDisplay.eval.isBlackjack &&
                    !dealerDisplay.eval.isBust
                    ? String(dealerDisplay.eval.total)
                    : dealerDisplay.label
                  : ""
              }
              tone={
                dealerDisplay.eval?.isBust
                  ? "danger"
                  : dealerDisplay.eval?.isBlackjack
                    ? "gold"
                    : "default"
              }
            />
          </div>

          {state.dealer.cards.length > 0 ? (
            <div
              className="card-fan"
              data-celebrate-hand={`dealer-r${state.roundNumber}`}
            >
              {(() => {
                // Visual order: face-up upcard on the LEFT (and ON TOP, z-index 2),
                // face-down hole card on the RIGHT (UNDERNEATH, z-index 1), then any hits.
                // Engine still deals hole card first (cards[0]) and upcard second (cards[1]).
                const cards = state.dealer.cards;
                if (cards.length === 1 && state.phase === "dealing") {
                  const holeCard = cards[0];
                  return (
                    <>
                      <div
                        className="card-fan-item card-fan-spacer"
                        aria-hidden="true"
                      />
                      <div
                        key={holeCard.id}
                        className="card-fan-item card-fan-item-under"
                        data-card-slot={holeCard.id}
                        data-flying={
                          flyingCardIds.has(holeCard.id) ? "true" : undefined
                        }
                      >
                        <FlipCard
                          card={holeCard}
                          faceUp={state.dealer.holeRevealed}
                          backDesign={tableCardBack}
                          size="lg"
                          className="bj-flip-card-reverse"
                        />
                      </div>
                    </>
                  );
                }

                const orderedDealer: Array<{
                  card: PlayingCardData;
                  isHole: boolean;
                  hitIndex: number;
                }> =
                  cards.length >= 2
                    ? [
                        { card: cards[1], isHole: false, hitIndex: -1 },
                        { card: cards[0], isHole: true, hitIndex: -1 },
                        ...cards.slice(2).map((c, idx) => ({
                          card: c,
                          isHole: false,
                          hitIndex: idx,
                        })),
                      ]
                    : [{ card: cards[0], isHole: true, hitIndex: -1 }];

                return orderedDealer.map(({ card, isHole, hitIndex }) => {
                  const holeClass = isHole
                    ? !state.dealer.holeRevealed
                      ? "card-fan-item card-fan-item-under"
                      : animatedRevealCardId === card.id
                        ? "card-fan-item card-fan-item-hole-flipping"
                        : "card-fan-item card-fan-item-hole-top"
                    : "card-fan-item";

                  return (
                    <div
                      key={card.id}
                      className={holeClass}
                      style={
                        hitIndex >= 0 ? { zIndex: 4 + hitIndex } : undefined
                      }
                      data-card-slot={card.id}
                      data-flying={
                        flyingCardIds.has(card.id) ? "true" : undefined
                      }
                    >
                      {isHole ? (
                        <FlipCard
                          card={card}
                          faceUp={state.dealer.holeRevealed}
                          backDesign={tableCardBack}
                          size="lg"
                          className="bj-flip-card-reverse"
                        />
                      ) : (
                        <Card
                          card={card}
                          faceDown={card.faceDown}
                          backDesign={tableCardBack}
                          size="lg"
                        />
                      )}
                    </div>
                  );
                });
              })()}
            </div>
          ) : (
            <div className="card-placeholder-row" aria-hidden="true">
              <div className="card-placeholder-slot">
                <Icon name="crown-light" size={26} />
              </div>
              <div className="card-placeholder-slot">
                <Icon name="spade" size={22} />
              </div>
            </div>
          )}
        </section>

        {/* Center Parlor Arc, Watermark, Sister-Site Phase Hint & Wager Stage */}
        <div className="parlor-arc">
          <p className="parlor-watermark" aria-hidden="true">
            BLACKJACK PAYS 3 TO 2 · DEALER HITS SOFT 17
          </p>

          <AnimatedPhaseHint
            content={phaseHintContent}
            toneClass={phaseHintToneClass}
            reducedMotion={reducedMotion}
          />

          {needOwnSeat && (
            <button
              type="button"
              className="mobile-back-seat-btn"
              onClick={() => carousel.view(0)}
            >
              Back to my seat
            </button>
          )}

          {!isMultiSeat && !mobile && wagerCircleNode}
        </div>

        {/* Multi-Seat Table (Online or Versus Bots): Peer Table-Mates + Your Seat */}
        {isMultiSeat ? (
          <>
            <div className="mobile-carousel-wrap" data-cycled={cycled || undefined}>
              {cycled && (
                <span
                  key={`${state.roundNumber}-${activeTurnCarouselIndex}`}
                  className="bj-turn-edge"
                  data-pulse={state.phase === "player_turn" ? "true" : undefined}
                  aria-hidden="true"
                />
              )}
              <div
                className="mobile-carousel-viewport"
                role={cycled ? "region" : undefined}
                aria-label={
                  cycled
                    ? "Player seats. Swipe or use arrow keys to browse."
                    : undefined
                }
                aria-roledescription={cycled ? "carousel" : undefined}
                tabIndex={cycled ? 0 : undefined}
                {...(cycled ? carousel.swipe : {})}
              >
                <div
                  className="online-seats-stage"
                  data-peer-count={peerSeats.length}
                  data-viewed-seat={cycled ? viewedSeat : undefined}
                  aria-label="Seated players"
                >
                  {peerSeats.map((peer, peerIndex) => {
                    const carouselIdx = peerIndex + 1;
                    const isPeerActive = peerActionCue
                      ? peerActionCue.seatId === peer.id
                      : state.phase === "player_turn" && activeSeat?.id === peer.id;
                    const peerCards = peer.hands.flatMap((h) => h.cards);
                    const peerWager =
                      state.phase === "betting"
                        ? peer.bet
                        : peer.hands.reduce((sum, h) => sum + h.wager, 0);
                    const peerBankroll =
                      state.phase === "betting"
                        ? Math.max(0, peer.bankroll - peer.bet)
                        : peer.bankroll;
                    const isPeerSplit = peer.hands.length > 1;
                    const peerSingleHand = !isPeerSplit ? peer.hands[0] : undefined;
                    const peerInsuranceBadge = insuranceBadgeForSeat(
                      peer,
                      state.phase,
                      showSettledUI,
                      state.dealer.cards,
                    );
                    const peerBetLockedLabel =
                      isActiveRoundPhase && peer.waitingForNextRound
                        ? "Next Hand"
                        : peer.left
                          ? "Left"
                          : state.phase === "betting" && peer.betLocked && peer.bet > 0
                            ? "Bet Locked"
                            : "";
                    const peerBetLockedTitle =
                      isActiveRoundPhase && peer.waitingForNextRound
                        ? `${peer.displayName} joins on the next hand`
                        : peer.left
                          ? `${peer.displayName} left — settling hand`
                          : peerBetLockedLabel
                            ? `${peer.displayName} bet ${formatCurrency(peer.bet)}`
                            : undefined;

                    const peerCue =
                      peerActionCue && peerActionCue.seatId === peer.id
                        ? peerActionCue
                        : null;

                    return (
                      <div
                        key={peer.id}
                        className="peer-seat-slot"
                        data-peer-slot={peerIndex}
                        data-carousel-seat={cycled ? carouselIdx : undefined}
                        data-offscreen={
                          cycled && viewedSeat !== carouselIdx ? "true" : undefined
                        }
                        aria-hidden={
                          cycled && viewedSeat !== carouselIdx ? true : undefined
                        }
                        ref={(node) => {
                          if (node) node.inert = cycled && viewedSeat !== carouselIdx;
                        }}
                        style={
                          cycled
                            ? ({
                                "--seat-offset": seatOffset(
                                  carouselIdx,
                                  viewedSeat,
                                  seatCount,
                                ),
                              } as CSSProperties)
                            : undefined
                        }
                        data-active={isPeerActive ? "true" : "false"}
                      >
                        {peerCue && (
                          <PeerActionSpeechTag
                            cue={peerCue}
                            reducedMotion={reducedMotion}
                          />
                        )}
                        <div className="peer-seat-stage-content">
                          {mobile && state.phase === "betting" ? (
                            <div className="wager-stage peer-wager-stage">
                              <div className="wager-circle-wrap">
                                <div
                                  className={`wager-circle${
                                    peerWager > 0 ? " wager-circle-filled" : ""
                                  }`}
                                  aria-label={`${peer.displayName}'s wager ${formatCurrency(peerWager)}`}
                                >
                                  {peerWager > 0 ? (
                                    <>
                                      <span
                                        className="wager-circle-amount"
                                        data-long={
                                          formatCurrency(peerWager).length >= 6
                                            ? "true"
                                            : undefined
                                        }
                                      >
                                        {formatCurrency(peerWager)}
                                      </span>
                                      <span className="wager-circle-caption">
                                        Wager
                                      </span>
                                    </>
                                  ) : (
                                    <span className="wager-circle-caption">
                                      Bet
                                    </span>
                                  )}
                                </div>
                              </div>
                              {cycled && (
                                <div
                                  className="chip-tray-spacer"
                                  aria-hidden="true"
                                />
                              )}
                            </div>
                          ) : (
                            <>
                              {peerCards.length > 0 ? (
                                <PeerCardsFan
                                  peer={peer}
                                  phase={state.phase}
                                  showSettledUI={showSettledUI}
                                  isPeerActive={isPeerActive}
                                  compact={!cycled}
                                  insuranceBadge={peerInsuranceBadge}
                                  flyingCardIds={flyingCardIds}
                                  backDesign={tableCardBack}
                                />
                              ) : (
                                <div
                                  className="peer-card-placeholders"
                                  aria-hidden="true"
                                >
                                  <div className="peer-card-placeholder" />
                                  <div className="peer-card-placeholder" />
                                </div>
                              )}

                              {!isPeerSplit && (
                                <HandMetaPills
                                  hand={peerSingleHand}
                                  flyingCardIds={flyingCardIds}
                                  showScore
                                  showSettledUI={showSettledUI}
                                  isActiveHand={Boolean(
                                    isPeerActive &&
                                      peer.activeHandIndex === 0 &&
                                      peerSingleHand?.status === "active",
                                  )}
                                  insuranceBadge={peerInsuranceBadge}
                                  variant="peer"
                                  compact={!cycled}
                                  fallbackLabel={peerBetLockedLabel}
                                  fallbackTone="muted"
                                  fallbackTitle={peerBetLockedTitle}
                                />
                              )}
                            </>
                          )}
                        </div>

                        <PlayerSeatBadge
                          name={peer.displayName}
                          iconKey={peer.iconKey}
                          isBot={peer.isBot}
                          bankroll={peerBankroll}
                          wager={peerWager}
                          showBet={
                            peerWager > 0 &&
                            (state.phase !== "betting" || peer.betLocked)
                          }
                          active={isPeerActive}
                          compact={!cycled}
                          liveHuman={!peer.isBot && !peer.left}
                        />
                      </div>
                    );
                  })}

                  {playerZoneNode}
                </div>
              </div>

              {cycled && (
                <>
                  <button
                    type="button"
                    className="bj-carousel-arrow bj-carousel-prev"
                    aria-label={`Previous seat: ${
                      orderedSeats[(viewedSeat + seatCount - 1) % seatCount]
                        .displayName
                    }`}
                    onClick={() => carousel.move(-1)}
                  >
                    <Icon name="chevron-left" size={16} />
                  </button>
                  <button
                    type="button"
                    className="bj-carousel-arrow bj-carousel-next"
                    aria-label={`Next seat: ${
                      orderedSeats[(viewedSeat + 1) % seatCount].displayName
                    }`}
                    onClick={() => carousel.move(1)}
                  >
                    <Icon name="chevron-right" size={16} />
                  </button>
                </>
              )}
            </div>

            {cycled && (
              <div className="bj-carousel-footer">
                <div
                  className="bj-carousel-dots"
                  role="group"
                  aria-label="Choose a player seat"
                >
                  {orderedSeats.map((seat, idx) => (
                    <button
                      key={seat.id}
                      type="button"
                      aria-label={`View ${
                        idx === 0 && !isSpectating
                          ? "your"
                          : `${seat.displayName}'s`
                      } seat${
                        idx === activeTurnCarouselIndex &&
                        state.phase === "player_turn"
                          ? ", current turn"
                          : ""
                      }`}
                      aria-pressed={idx === viewedSeat}
                      data-turn={
                        idx === activeTurnCarouselIndex &&
                        (state.phase === "player_turn" ||
                          (idx === 0 && isPlayerSeatActive))
                          ? "true"
                          : undefined
                      }
                      onClick={() => carousel.view(idx)}
                    >
                      <span />
                    </button>
                  ))}
                </div>
                <span className="bj-carousel-caption">
                  {viewedSeat === 0 && !isSpectating
                    ? "Your seat"
                    : viewedSeatObj.displayName}{" "}
                  · {viewedSeat + 1} / {seatCount}
                </span>
                <button
                  type="button"
                  className="bj-auto-follow"
                  aria-pressed={following}
                  onClick={carousel.toggleFollowing}
                >
                  <span className="bj-follow-check" aria-hidden="true">
                    <Icon name="check" size={11} />
                  </span>
                  <span>Auto-follow</span>
                </button>
              </div>
            )}

            {coachBannerNode}
          </>
        ) : (
          playerZoneNode
        )}

        <ArtistSignatureLink />

        {/* Live Shoe-to-Slot Card Flight Overlay (mounted last so child fan overlaps settle first) */}
        <CardFlightLayer
          flights={flights}
          boardRef={boardRef}
          backDesign={tableCardBack}
          reducedMotion={reducedMotion}
          onFlightComplete={handleFlightComplete}
        />
      </div>

      {/* Unified Equal-Sized Glossy Beveled Action Dock */}
      {isSpectating ? (
        <footer className="action-dock action-dock-spectator" aria-label="Spectator controls">
          <div className="action-dock-grid action-dock-result">
            {isOnlineMode && openSeats > 0 && walletBalance >= MIN_BET && (
              <Button
                label="Take Seat"
                className="action-btn"
                onClick={() => {
                  void takeSeat(
                    user ? undefined : readStoredGuestName() || undefined,
                  );
                }}
              />
            )}
            {isOnlineMode &&
              openSeats > 0 &&
              walletBalance < MIN_BET &&
              canClaimDailyHere && (
                <Button
                  label={dailyBusy ? "Claiming…" : "Daily $1,000"}
                  variant="gold"
                  className="action-btn"
                  disabled={dailyBusy}
                  onClick={() => {
                    void handleClaimDailyHere(false);
                  }}
                />
              )}
            {isOnlineMode &&
              openSeats > 0 &&
              walletBalance < MIN_BET &&
              !user && (
                <Button
                  label="Sign In"
                  className="action-btn"
                  onClick={handleLeaveToSignIn}
                />
              )}
            <Button
              label="Leave Table"
              variant="secondary"
              className="action-btn"
              onClick={handleLeaveToPlay}
            />
          </div>
        </footer>
      ) : (
      <footer
        className={`action-dock${nudge.nudgeActive ? " inactivity-shake" : ""}`}
        aria-label="Table actions"
      >
        {state.phase === "betting" &&
          (needsRebuy ? (
            <div className="action-dock-grid action-dock-result">
              {canClaimDailyHere ? (
                <Button
                  label={dailyBusy ? "Claiming…" : "Daily $1,000"}
                  variant="gold"
                  className="action-btn"
                  disabled={dailyBusy}
                  onClick={() => {
                    void handleClaimDailyHere(false);
                  }}
                />
              ) : hasOtherHumans ? (
                <Button
                  label="Watch Table"
                  className="action-btn"
                  onClick={() => {
                    void watchTable();
                  }}
                />
              ) : !user ? (
                <Button
                  label="Sign In"
                  className="action-btn"
                  onClick={handleLeaveToSignIn}
                />
              ) : null}
              <Button
                label="Leave Table"
                variant="secondary"
                className="action-btn"
                onClick={handleLeaveToPlay}
              />
            </div>
          ) : (
            <div className="action-dock-grid action-dock-betting">
              <Button
                label="Clear"
                variant="secondary"
                className="action-btn"
                disabled={mySeat.bet === 0 || mySeat.betLocked}
                onClick={() => {
                  nudge.reset();
                  clearBet();
                }}
              />
              {mySeat.betLocked ? (
                <Button
                  label="Undo"
                  variant="secondary"
                  className="action-btn action-btn-undo"
                  onClick={() => {
                    nudge.reset();
                    unlockBet();
                  }}
                />
              ) : (
                <Button
                  label={isOnlineMode && hasOtherHumans ? "Bet" : "Deal"}
                  className="action-btn action-btn-deal"
                  disabled={mySeat.bet < MIN_BET}
                  onClick={() => {
                    nudge.reset();
                    lockBet();
                  }}
                />
              )}
            </div>
          ))}

        {state.phase === "insurance" && (
          <div className="action-dock-grid action-dock-result">
            <Button
              label={
                isPlayerNaturalOnInsurance
                  ? "Even Money"
                  : insuranceCost > 0
                    ? `Insure ${formatCurrency(insuranceCost)}`
                    : "Insurance"
              }
              className="action-btn"
              disabled={!needsInsuranceDecision}
              onClick={() => {
                nudge.reset();
                performAction("insurance_take");
              }}
            />
            <Button
              label={isPlayerNaturalOnInsurance ? "Play for 3:2" : "No Insurance"}
              variant="secondary"
              className="action-btn"
              disabled={!needsInsuranceDecision}
              onClick={() => {
                nudge.reset();
                performAction("insurance_decline");
              }}
            />
          </div>
        )}

        {(state.phase === "dealing" ||
          state.phase === "player_turn" ||
          state.phase === "dealer_turn") && (
          <div className="action-dock-grid action-dock-turn">
            {(
              [
                {
                  verb: "split" as const,
                  label: "Split",
                  shortcut: "P",
                  liveVariant: "secondary" as const,
                  canLive: canSplit,
                  canQueue: canQueueSplit,
                  liveTitle: "Split pair into two hands (P)",
                  unavailableTitle:
                    "Available when dealt an equal-value pair",
                },
                {
                  verb: "double" as const,
                  label: "Double",
                  shortcut: "D",
                  liveVariant: "secondary" as const,
                  canLive: canDouble,
                  canQueue: canQueueDouble,
                  liveTitle: "Double wager for one final card (D)",
                  unavailableTitle:
                    "Available on opening two-card hands with enough chips",
                },
                {
                  verb: "stand" as const,
                  label: "Stand",
                  shortcut: "S",
                  liveVariant: "primary" as const,
                  canLive: canStand,
                  canQueue: canQueueStand,
                  liveTitle: "Hold your total (S)",
                  unavailableTitle: "Waiting for your turn",
                },
                {
                  verb: "hit" as const,
                  label: "Hit",
                  shortcut: "H",
                  liveVariant: "primary" as const,
                  canLive: canHit,
                  canQueue: canQueueHit,
                  liveTitle: "Draw one card (H)",
                  unavailableTitle: "Waiting for your turn",
                },
              ] as const
            ).map((btn) => {
              const isThisQueued = queuedAction === btn.verb;
              const isOtherQueued =
                queuedAction !== null && queuedAction !== btn.verb;
              const isPreAct = canQueueTurnAction && !queuedAction;

              if (isThisQueued) {
                return (
                  <Button
                    key={btn.verb}
                    variant="primary"
                    className={`action-btn action-btn-queued-undo${
                      queuedActionSweeping ? " action-btn-sweeping" : ""
                    }`}
                    aria-pressed="true"
                    data-queued-action={btn.verb}
                    data-sweeping={queuedActionSweeping ? "true" : undefined}
                    title={
                      queuedActionSweeping
                        ? `Cancel queued ${btn.label} (Esc)`
                        : `Undo queued ${btn.label} (Esc)`
                    }
                    onClick={() => {
                      nudge.reset();
                      clearQueuedAction();
                    }}
                  >
                    {queuedActionSweeping && (
                      <span
                        className="action-btn-sweep-fill"
                        style={
                          {
                            "--queue-sweep-ms": `${QUEUED_ACTION_SWEEP_MS}ms`,
                          } as CSSProperties
                        }
                        aria-hidden="true"
                      />
                    )}
                    <span className="btn-label">Undo {btn.label}</span>
                  </Button>
                );
              }

              if (isOtherQueued) {
                return (
                  <Button
                    key={btn.verb}
                    label={btn.label}
                    variant="secondary"
                    className="action-btn action-btn-preact"
                    disabled
                    title={`Undo queued ${QUEUED_ACTION_LABELS[queuedAction]} to choose another action`}
                  />
                );
              }

              if (isPreAct) {
                return (
                  <Button
                    key={btn.verb}
                    variant="secondary"
                    className="action-btn action-btn-preact"
                    disabled={!btn.canQueue}
                    data-preact="true"
                    title={
                      btn.canQueue
                        ? `Queue ${btn.label} for your turn (${btn.shortcut})`
                        : btn.unavailableTitle
                    }
                    onClick={() => {
                      nudge.reset();
                      queueAction(btn.verb);
                    }}
                  >
                    <span className="btn-label action-btn-preact-label">
                      <span
                        className="action-btn-queue-dot"
                        aria-hidden="true"
                      />
                      {btn.label}
                    </span>
                  </Button>
                );
              }

              return (
                <Button
                  key={btn.verb}
                  label={btn.label}
                  variant={btn.liveVariant}
                  className="action-btn"
                  disabled={!btn.canLive}
                  title={btn.canLive ? btn.liveTitle : btn.unavailableTitle}
                  onClick={() => {
                    nudge.reset();
                    performAction(btn.verb);
                  }}
                />
              );
            })}
          </div>
        )}

        {state.phase === "settled" &&
          (needsRebuy ? (
            <div className="action-dock-grid action-dock-result">
              {canClaimDailyHere ? (
                <Button
                  label={dailyBusy ? "Claiming…" : "Daily $1,000"}
                  variant="gold"
                  className="action-btn"
                  disabled={dailyBusy}
                  onClick={() => {
                    void handleClaimDailyHere(true);
                  }}
                />
              ) : hasOtherHumans ? (
                <Button
                  label="Watch Table"
                  className="action-btn"
                  onClick={() => {
                    void watchTable();
                  }}
                />
              ) : !user ? (
                <Button
                  label="Sign In"
                  className="action-btn"
                  onClick={handleLeaveToSignIn}
                />
              ) : null}
              <Button
                label="Leave Table"
                variant="secondary"
                className="action-btn"
                onClick={handleLeaveToPlay}
              />
            </div>
          ) : (
            <div className="action-dock-grid action-dock-result">
              <Button
                label="Next Hand"
                className="action-btn"
                disabled={mySeat.betLocked}
                onClick={() => {
                  nudge.reset();
                  void nextRound(false);
                }}
              />
              {mySeat.hands.length > 0 &&
                (mySeat.betLocked ? (
                  <Button
                    label="Undo"
                    variant="secondary"
                    className="action-btn action-btn-undo"
                    onClick={() => {
                      nudge.reset();
                      unlockBet();
                    }}
                  />
                ) : (
                  <Button
                    label={`Rebet ${formatCurrency(mySeat.lastBet || 50)}`}
                    className="action-btn"
                    disabled={(mySeat.lastBet || 50) > mySeat.bankroll}
                    onClick={() => {
                      nudge.reset();
                      void nextRound(true);
                    }}
                  />
                ))}
            </div>
          ))}
      </footer>
      )}

      {/* Centered Blurred-Backdrop Past Bets Modal (Rolling Play History) */}
      {activeOverlay === "past-bets" && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="past-bets-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePastBetsModal(true);
          }}
        >
          <div className="modal-card modal-card-wide past-bets-modal">
            <div className="modal-header">
              <div>
                <h2 id="past-bets-modal-title">Past Bets</h2>
                <p className="past-bets-subtitle">
                  Rolling table history · {modeDisplayLabel(effectiveMode, botCount)}
                </p>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                aria-label="Close past bets"
                onClick={() => closePastBetsModal(true)}
              >
                <Icon name="xmark" size={16} />
              </button>
            </div>

            <div className="past-bets-summary-strip">
              <div className="past-bets-summary-stat">
                <span className="past-bets-summary-label">Hands</span>
                <strong className="past-bets-summary-val">
                  {handsPlayedCount}
                </strong>
              </div>
              <div className="past-bets-summary-stat">
                <span className="past-bets-summary-label">Session Net</span>
                <strong
                  className={`past-bets-summary-val ${
                    sessionNet > 0
                      ? "val-positive"
                      : sessionNet < 0
                        ? "val-negative"
                        : ""
                  }`}
                >
                  {formatSignedCurrency(sessionNet)}
                </strong>
              </div>
              <div className="past-bets-summary-stat">
                <span className="past-bets-summary-label">Bankroll</span>
                <strong className="past-bets-summary-val">
                  {formatCurrency(viewerBankroll)}
                </strong>
              </div>
            </div>

            {pastBets.length === 0 ? (
              <p className="past-bets-empty">
                No completed hands yet. Place your wager and deal to start your
                session log.
              </p>
            ) : (
              <div className="past-bets-table-wrap">
                <table className="past-bets-table">
                  <thead>
                    <tr>
                      <th scope="col">Hand</th>
                      <th scope="col">Your Cards</th>
                      <th scope="col">Dealer</th>
                      <th scope="col" className="num-col">
                        Bet
                      </th>
                      <th scope="col" className="num-col">
                        Outcome
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pastBets.map((entry) => (
                      <tr
                        key={entry.id}
                        className={
                          entry.status === "active"
                            ? "past-bets-row-active"
                            : undefined
                        }
                      >
                        <th scope="row" className="past-bets-col-hand-num">
                          #{entry.handNumber}
                          {entry.status === "active" && (
                            <span className="past-bets-live-tag">Live</span>
                          )}
                        </th>
                        <td className="past-bets-col-cards">
                          {entry.yourCards}
                        </td>
                        <td className="past-bets-col-cards">
                          {entry.dealerCards}
                        </td>
                        <td className="num-col past-bets-col-bet">
                          {formatCurrency(entry.bet)}
                          {entry.betNote && (
                            <span className="past-bets-bet-note">
                              {entry.betNote}
                            </span>
                          )}
                        </td>
                        <td className="num-col past-bets-col-outcome">
                          {entry.net !== null ? (
                            <span
                              className={`past-bets-outcome-pill past-bets-outcome-${entry.status}`}
                            >
                              <strong>{formatSignedCurrency(entry.net)}</strong>
                              <span>{entry.outcomeLabel}</span>
                            </span>
                          ) : (
                            <span className="past-bets-outcome-pill past-bets-outcome-active">
                              {entry.outcomeLabel}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="past-bets-modal-footer">
              <Button
                label="Close"
                variant="secondary"
                size="compact"
                onClick={() => closePastBetsModal(true)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Quick Table Rules Modal */}
      {activeOverlay === "rules" && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="quick-rules-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveOverlay(null);
          }}
        >
          <div className="modal-card">
            <div className="modal-header">
              <h2 id="quick-rules-title">Table Rules</h2>
              <button
                type="button"
                className="modal-close-btn"
                aria-label="Close rules"
                onClick={() => setActiveOverlay(null)}
              >
                <Icon name="xmark" size={16} />
              </button>
            </div>

            <ul className="quick-rules-list">
              <li className="quick-rules-item">
                <span className="quick-rules-key">Shoe</span>
                <span className="quick-rules-val">
                  {state.decks} Decks ({state.shoeTotal} cards)
                </span>
              </li>
              <li className="quick-rules-item">
                <span className="quick-rules-key">Natural Blackjack</span>
                <span className="quick-rules-val">Pays 3 to 2</span>
              </li>
              <li className="quick-rules-item">
                <span className="quick-rules-key">Dealer 17 Rule</span>
                <span className="quick-rules-val">
                  Stands Hard 17 · Hits Soft 17 (H17)
                </span>
              </li>
              <li className="quick-rules-item">
                <span className="quick-rules-key">Double Down</span>
                <span className="quick-rules-val">Any 2 cards (DAS allowed)</span>
              </li>
              <li className="quick-rules-item">
                <span className="quick-rules-key">Insurance</span>
                <span className="quick-rules-val">
                  Pays 2 to 1 on Dealer Ace
                </span>
              </li>
            </ul>

            <div className="btn-stack quick-rules-actions">
              <Button
                label="Full Rules"
                onClick={() => requestLeaveTo("rules")}
              />
              <Button
                label="Done"
                variant="secondary"
                onClick={() => setActiveOverlay(null)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Mid-Hand Leave / Navigation Confirmation Modal */}
      {activeOverlay === "leave-confirm" && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="leave-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) cancelLeaveConfirm();
          }}
        >
          <div className="modal-card">
            <div className="modal-header">
              <h2 id="leave-confirm-title">Leave Active Hand?</h2>
              <button
                type="button"
                className="modal-close-btn"
                aria-label="Cancel leaving table"
                onClick={cancelLeaveConfirm}
              >
                <Icon name="xmark" size={16} />
              </button>
            </div>

            <p className="leave-confirm-copy">
              {isOnlineMode
                ? "You have an active wager on the table. Leaving now will give up your seat and automatically stand your hand."
                : "You have an active wager on the table. Leaving now will automatically stand your hand, settle the round, and close this table."}
            </p>

            <div className="btn-stack quick-rules-actions">
              <Button
                label="Stay at Table"
                onClick={cancelLeaveConfirm}
              />
              <Button
                label={
                  pendingLeaveTarget === "options"
                    ? "Leave & Open Options"
                    : pendingLeaveTarget === "rules"
                      ? "Leave & View Rules"
                      : pendingLeaveTarget === "home"
                        ? "Leave & Go Home"
                        : pendingLeaveTarget === "user"
                          ? "Leave & View Account"
                          : "Leave Table"
                }
                variant="secondary"
                onClick={confirmLeaveTarget}
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
