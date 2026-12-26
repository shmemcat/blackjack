import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { AnimatedCurrency } from "../components/AnimatedNumber";
import { Button, ButtonLink } from "../components/Buttons";
import { Card } from "../components/Card";
import { CardFlightLayer } from "../components/CardFlightLayer";
import { FlipCard } from "../components/FlipCard";
import { Icon, ProfileIconSvg } from "../components/Icon";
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
  MIN_BET,
  summarizeSeatSettlement,
} from "../game/engine";
import {
  DEALER_UPCARDS,
  HARD_STRATEGY,
  PAIR_STRATEGY,
  SOFT_STRATEGY,
  type StrategyTabId,
} from "../game/strategy";
import type {
  PastBetEntry,
  PlayerHand,
  PlayingCardData,
  TableSeat,
} from "../game/types";
import { useBlackjackTable } from "../hooks/useBlackjackTable";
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
import type { CreateTableRouteState, TableMode } from "./CreateGame";
import "../styles/table.css";

type QuadrantPopover = "strategy" | "menu";
type TableOverlay = QuadrantPopover | "past-bets" | "rules" | null;
type PeerStatusTone = "default" | "gold" | "success" | "danger" | "muted";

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

const STRATEGY_TABS: readonly { id: StrategyTabId; label: string }[] = [
  { id: "hard", label: "Hard Totals" },
  { id: "soft", label: "Soft Totals" },
  { id: "pairs", label: "Pairs" },
];

const SPARKLE_PATH =
  "M12 0L14.5 9.5L24 12L14.5 14.5L12 24L9.5 14.5L0 12L9.5 9.5Z";

function isQuadrantPopover(overlay: TableOverlay): overlay is QuadrantPopover {
  return overlay === "strategy" || overlay === "menu";
}

function modeDisplayLabel(mode: TableMode): string {
  if (mode === "online") return "Online Table";
  if (mode === "practice") return "Strategy Practice";
  return "Solo vs Dealer";
}

function peerStatusForSeat(
  seat: TableSeat,
  phase: string,
  dealerCards: readonly PlayingCardData[],
): { label: string; tone: PeerStatusTone; title: string } | null {
  if (seat.hands.length === 0) {
    if (phase === "betting" && seat.betLocked && seat.bet > 0) {
      return {
        label: "Bet Locked",
        tone: "muted",
        title: `${seat.displayName} bet ${formatCurrency(seat.bet)}`,
      };
    }
    return null;
  }

  // Wait until at least one card has been dealt before showing a numeric total
  const dealtCards = seat.hands.reduce((sum, h) => sum + h.cards.length, 0);
  if (dealtCards === 0) return null;

  if (phase === "settled") {
    const summary = summarizeSeatSettlement(seat, dealerCards);
    if (!summary) return null;
    if (summary.status === "blackjack") {
      return {
        label: `${formatSignedCurrency(summary.totalNet)} 3:2`,
        tone: "gold",
        title: summary.headline,
      };
    }
    if (summary.totalNet > 0) {
      return {
        label: formatSignedCurrency(summary.totalNet),
        tone: "success",
        title: summary.headline,
      };
    }
    if (summary.totalNet < 0) {
      return {
        label: formatSignedCurrency(summary.totalNet),
        tone: "danger",
        title: summary.headline,
      };
    }
    return {
      label: summary.shortLabel,
      tone: "muted",
      title: summary.headline,
    };
  }

  if (seat.hands.length > 1) {
    const totals = seat.hands.map((h) => {
      const e = evaluateHand(h.cards, h.isSplit);
      return e.isBust ? "Bust" : String(e.total);
    });
    return {
      label: totals.join(" · "),
      tone: "default",
      title: `${seat.displayName} split: ${totals.join(" / ")}`,
    };
  }

  const hand = seat.hands[0];
  const ev = evaluateHand(hand.cards, hand.isSplit);

  if (ev.isBlackjack) {
    return { label: "21!", tone: "gold", title: "Natural 21" };
  }
  if (ev.isBust) {
    return { label: "Bust", tone: "danger", title: `Busted with ${ev.total}` };
  }
  if (hand.isDoubled) {
    return {
      label: `${ev.total} · 2×`,
      tone: "default",
      title: `Doubled to ${ev.total}`,
    };
  }
  return {
    label: ev.label,
    tone: "default",
    title: `${seat.displayName}: ${ev.label}`,
  };
}

function handOutcomeBadge(hand: PlayerHand): {
  label: string;
  tone: "gold" | "success" | "danger" | "muted";
} | null {
  if (!hand.outcome) return null;
  const net = hand.net ?? 0;
  switch (hand.outcome) {
    case "blackjack":
      return {
        label: `${formatSignedCurrency(net)} (3:2)`,
        tone: "gold",
      };
    case "win":
      return {
        label: `${formatSignedCurrency(net)}`,
        tone: "success",
      };
    case "push":
      return { label: "Push", tone: "muted" };
    case "bust":
      return {
        label: `${formatSignedCurrency(net)}`,
        tone: "danger",
      };
    case "loss":
      return {
        label: `${formatSignedCurrency(net)}`,
        tone: "danger",
      };
  }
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
  title,
}: {
  label: string;
  tone?: ScorePillTone;
  variant?: "dealer" | "player" | "peer";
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
    // Peer pills have 9px horizontal padding (+2px border = 20px); score pills have 12px (+2px = 26px)
    const horizontalChrome = variant === "peer" ? 20 : 26;
    setWidthPx(Math.ceil(textWidth) + horizontalChrome);
  }, [open, renderedLabel, variant]);

  const baseClass =
    variant === "peer"
      ? `peer-status-pill peer-status-pill-anim${
          renderedTone !== "default" ? ` peer-status-${renderedTone}` : ""
        }`
      : `score-pill animated-score-pill${
          variant === "dealer" ? " dealer-score-pill" : " player-score-pill"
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
 * Overflow-safe peer card fan: keeps cards at comfortable default overlap until
 * the next drawn/split card would hit the outer edge of the peer slot, then
 * squishes only as much as needed while never covering the top-left rank/suit.
 */
function PeerCardsFan({
  peer,
  phase,
  flyingCardIds,
  statusTone,
  backDesign,
}: {
  peer: TableSeat;
  phase: string;
  flyingCardIds: ReadonlySet<string>;
  statusTone?: string;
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
      const slotWidth = el.parentElement?.clientWidth ?? el.clientWidth;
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
    const target = el.parentElement ?? el;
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
        peer.hands.map((hand) => (
          <div
            key={hand.id}
            className="peer-split-group"
            data-celebrate-hand={hand.id}
          >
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
                  highlight={phase === "settled" && hand.outcome === "blackjack"}
                />
              </div>
            ))}
          </div>
        ))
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
                highlight={phase === "settled" && statusTone === "gold"}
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
  const { options, pushToast, sfxVolume, sfxMuted } = useApp();

  const routeState = (location.state as CreateTableRouteState | null) ?? null;
  const startingBankroll =
    serverRoom?.startingBankroll ?? routeState?.bankroll ?? 1000;

  const table = useBlackjackTable({
    mode: resolvedMode,
    roomCode: serverRoom?.code ?? (code ? code.toUpperCase() : null),
    startingBankroll,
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
    isMyTurn,
    canHit,
    canStand,
    canDouble,
    canSplit,
    needsInsuranceDecision,
    strategyRecommendation,
    connectedPeers,
    shuffling,
    holeCardFlipping,
    peerActionCue,
    flights,
    flyingCardIds,
    wagerPulseKey,
    lastRoundDelta,
    reducedMotion,
    handleFlightComplete,
    addChip,
    clearBet,
    lockBet,
    performAction,
    nextRound,
    rebuy,
  } = table;

  const effectiveMode: TableMode = state.mode;
  const isOnlineMode = effectiveMode === "online";
  const isPracticeMode = effectiveMode === "practice";
  const isSpectating = Boolean(state.spectating);
  const roomCode = isOnlineMode ? (state.roomCode ?? code?.toUpperCase() ?? null) : null;
  const tableCardBack: CardBackId =
    options.cardBackDisplay === "host" && state.hostCardBack
      ? normalizeCardBack(state.hostCardBack)
      : options.cardBack;

  const [activeOverlay, setActiveOverlay] = useState<TableOverlay>(null);
  const [strategyTab, setStrategyTab] = useState<StrategyTabId>("hard");

  const boardRef = useRef<HTMLDivElement>(null);
  const quadrantRef = useRef<HTMLDivElement>(null);
  const popoverPanelRef = useRef<HTMLDivElement>(null);
  const pastBetsBtnRef = useRef<HTMLButtonElement>(null);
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

  // Sync Strategy popover tab to the active hand's category when opened
  useEffect(() => {
    if (activeOverlay === "strategy" && strategyRecommendation) {
      setStrategyTab(strategyRecommendation.tab);
    }
  }, [activeOverlay, strategyRecommendation]);

  function closePopover(restoreFocus = false) {
    const previous = activeOverlay;
    setActiveOverlay(null);
    if (!restoreFocus) return;
    if (previous === "strategy") strategyBtnRef.current?.focus();
    else if (previous === "menu") menuBtnRef.current?.focus();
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
      if (state.phase === "player_turn" && isMyTurn) {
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
      } else if (state.phase === "betting" && !mySeat.betLocked) {
        if (key === "enter" && mySeat.bet >= MIN_BET) {
          e.preventDefault();
          lockBet();
        }
      } else if (state.phase === "settled") {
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
    mySeat.bet,
    mySeat.betLocked,
    performAction,
    lockBet,
    nextRound,
  ]);

  const anyCardInMotion = flyingCardIds.size > 0 || holeCardFlipping;
  const needsRebuy =
    !isSpectating &&
    (state.phase === "betting" || state.phase === "settled") &&
    mySeat.bankroll < MIN_BET;

  const canActMultiplayer =
    isOnlineMode &&
    !isSpectating &&
    !table.loadError &&
    !activeOverlay &&
    !anyCardInMotion &&
    (isMyTurn ||
      needsInsuranceDecision ||
      (state.phase === "betting" && !mySeat.betLocked && !needsRebuy));

  const nudgeDecision = `${state.roomCode ?? ""}:${state.revision}:${state.phase}:${mySeat.activeHandIndex}:${mySeat.hands[mySeat.activeHandIndex]?.cards.length ?? 0}`;
  const nudge = useInactivityNudge(canActMultiplayer, nudgeDecision);

  const showSettledUI = state.phase === "settled" && !anyCardInMotion;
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

  const shoeRemaining = state.shoeRemaining ?? state.shoe.length;
  const shoePercent = Math.round((shoeRemaining / state.shoeTotal) * 100);

  const isPlayerSeatActive =
    !isSpectating &&
    ((state.phase === "betting" && !mySeat.betLocked) ||
      needsInsuranceDecision ||
      isMyTurn);

  const showBetOnSeatBadge =
    (state.phase !== "betting" || mySeat.betLocked) && activeWager > 0;

  const orderedSeats = isOnlineMode ? [mySeat, ...peerSeats] : [mySeat];
  const seatCount = orderedSeats.length;
  const activeTurnCarouselIndex = (() => {
    if (!isOnlineMode) return 0;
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

  const seatHistory = mySeat.history ?? state.history;

  const pastBets: readonly PastBetEntry[] = liveHandEntry
    ? [liveHandEntry, ...seatHistory]
    : seatHistory;

  const handsPlayedCount = seatHistory.length;
  const sessionNet = seatHistory.reduce(
    (sum, entry) => sum + (entry.net ?? 0),
    0,
  );

  const activeStrategyRows =
    strategyTab === "hard"
      ? HARD_STRATEGY
      : strategyTab === "soft"
        ? SOFT_STRATEGY
        : PAIR_STRATEGY;

  const strategyAccuracyPct =
    state.strategyStats.decisions > 0
      ? Math.round(
          (state.strategyStats.optimal / state.strategyStats.decisions) * 100,
        )
      : null;

  const insuranceCost =
    mySeat.hands[0] ? Math.floor(mySeat.hands[0].wager / 2) : 0;
  const isPlayerNaturalOnInsurance =
    state.phase === "insurance" &&
    mySeat.hands.length === 1 &&
    evaluateHand(mySeat.hands[0].cards, false).isBlackjack;

  function togglePopover(target: QuadrantPopover) {
    setActiveOverlay((prev) => (prev === target ? null : target));
  }

  function handleCopyRoomCode() {
    if (!roomCode) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(roomCode).catch(() => {});
    }
    pushToast({
      title: `Room ${roomCode} copied`,
      message:
        "Open this room code in another browser tab to test live multi-seat play!",
      icon: "copy",
    });
  }

  function renderPhaseHint() {
    if (peerActionCue) {
      return peerActionCue.label;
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
        return mobile
          ? "Out of chips — top up to deal."
          : "Out of chips — top up your parlor stack to deal";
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
      if (mobile) {
        return "Place your bet.";
      }
      return (
        <>
          {isOnlineMode ? "Place your bet for the next deal" : "Place your wager"}
          <span className="waiting-ellipsis" aria-hidden="true">
            ...
          </span>
        </>
      );
    }

    if (state.phase === "dealing") {
      if (mobile) {
        return (
          <>
            {shuffling ? "Shuffling" : "Dealing"}
            <span className="waiting-ellipsis" aria-hidden="true">
              ...
            </span>
          </>
        );
      }
      return (
        <>
          {shuffling ? `Shuffling fresh ${state.decks}-deck shoe` : "Dealing cards"}
          <span className="waiting-ellipsis" aria-hidden="true">
            ...
          </span>
        </>
      );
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

    if (state.phase === "player_turn") {
      if (!isMyTurn && activeSeat) {
        return (
          <>
            {activeSeat.displayName}&apos;s turn
            <span className="waiting-ellipsis" aria-hidden="true">
              ...
            </span>
          </>
        );
      }
      if (mySeat.hands.length > 1) {
        return mobile
          ? `Hand ${mySeat.activeHandIndex + 1} of ${mySeat.hands.length}.`
          : `Your turn — Hand ${mySeat.activeHandIndex + 1} of ${mySeat.hands.length}`;
      }
      return mobile ? "Your turn." : "Your turn";
    }

    if (state.phase === "dealer_turn" || !showSettledUI) {
      if (holeCardFlipping || !state.dealer.holeRevealed) {
        return (
          <>
            Dealer reveals hole card
            <span className="waiting-ellipsis" aria-hidden="true">
              ...
            </span>
          </>
        );
      }
      if (dealerDisplay.eval?.isBust) {
        return `Dealer busts with ${dealerDisplay.eval.total}!`;
      }
      if (dealerDisplay.eval?.isBlackjack) {
        return "Dealer reveals Blackjack!";
      }
      return (
        <>
          Dealer reveals {dealerDisplay.label}
          <span className="waiting-ellipsis" aria-hidden="true">
            ...
          </span>
        </>
      );
    }

    if (isSpectating) {
      return state.statusMessage;
    }

    return isOnlineMode
      ? (lastRoundDelta?.headline ?? state.statusMessage)
      : (lastRoundDelta?.soloHeadline ?? state.statusMessage);
  }

  const wagerCircleTone =
    showSettledUI && lastRoundDelta
      ? lastRoundDelta.tone === "gold" || lastRoundDelta.tone === "success"
        ? "wager-circle-win"
        : lastRoundDelta.tone === "danger"
          ? "wager-circle-loss"
          : "wager-circle-filled"
      : activeWager > 0
        ? "wager-circle-filled"
        : "";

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
          <>
            <span className="wager-circle-amount">
              {lastRoundDelta.amount === 0
                ? lastRoundDelta.label === "Insured"
                  ? "$0"
                  : "Push"
                : formatSignedCurrency(lastRoundDelta.amount)}
            </span>
            {lastRoundDelta.label && lastRoundDelta.label !== "Push" && (
              <span className="wager-circle-caption">
                {lastRoundDelta.label}
              </span>
            )}
          </>
        ) : activeWager > 0 ? (
          <>
            <span className="wager-circle-amount">
              {formatCurrency(activeWager)}
            </span>
            <span className="wager-circle-caption">
              {mySeat.hands.length > 1
                ? `${mySeat.hands.length} Hands`
                : mySeat.insuranceBet > 0 && state.phase !== "betting"
                  ? `+${formatCurrency(mySeat.insuranceBet)} Ins.`
                  : mySeat.betLocked && state.phase === "betting"
                    ? "Locked"
                    : "Wager"}
            </span>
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
      <div className="player-hand-stage">
        {state.phase === "betting" ? (
          isOnlineMode || mobile ? (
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
                const handHasFlyingCard = landedHandCards.length < hand.cards.length;
                const ev = evaluateHand(landedHandCards, hand.isSplit);
                const isSplitHand = mySeat.hands.length > 1;
                const isActiveSplitHand =
                  isSplitHand &&
                  isMyTurn &&
                  handIndex === mySeat.activeHandIndex &&
                  hand.status === "active";
                const isInactiveSplitHand =
                  isSplitHand &&
                  isMyTurn &&
                  handIndex !== mySeat.activeHandIndex;
                const isWinner =
                  showSettledUI &&
                  (hand.outcome === "blackjack" || hand.outcome === "win");
                const isNaturalWinner =
                  showSettledUI && hand.outcome === "blackjack";
                const isBusted = ev.isBust;
                const outcomeInfo = showSettledUI ? handOutcomeBadge(hand) : null;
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

                    <div className="hand-meta-row">
                      <AnimatedScorePill
                        variant="player"
                        label={
                          showPlayerHandTotal && landedHandCards.length > 0
                            ? ev.label
                            : ""
                        }
                        tone={
                          isNaturalWinner
                            ? "gold"
                            : isBusted
                              ? "danger"
                              : isMyTurn &&
                                  handIndex === mySeat.activeHandIndex &&
                                  hand.status === "active"
                                ? "active"
                                : "default"
                        }
                      />
                      {hand.isDoubled && !handHasFlyingCard && !showSettledUI && (
                        <span className="score-pill score-pill-gold">2×</span>
                      )}
                      {outcomeInfo && (
                        <span
                          className={`score-pill score-pill-${outcomeInfo.tone}`}
                        >
                          {outcomeInfo.label}
                        </span>
                      )}
                    </div>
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
          active={isPlayerSeatActive}
        />
      </div>

      {!isOnlineMode && coachBannerNode}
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
        data-online={isOnlineMode || undefined}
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

            {isSpectating && (
              <span className="rules-pill table-spectator-pill" role="status">
                Watching · {roomCode ?? state.roomCode ?? "Table"}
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

              {/* Anchored Popup 1: Basic Strategy Tables */}
            {activeOverlay === "strategy" && (
              <div
                ref={popoverPanelRef}
                className="game-menu-panel table-popover-strategy"
                role="dialog"
                aria-labelledby="strategy-popover-title"
              >
                <div className="game-menu-heading">
                  <div>
                    <h2 id="strategy-popover-title">Basic Strategy</h2>
                  </div>
                  <button
                    type="button"
                    className="game-menu-close"
                    aria-label="Close basic strategy"
                    onClick={() => closePopover(true)}
                  >
                    <Icon name="xmark" size={16} />
                  </button>
                </div>

                <div
                  className="strategy-modal-tabs"
                  role="tablist"
                  aria-label="Basic strategy tables"
                >
                  {STRATEGY_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      className="strategy-modal-tab"
                      aria-selected={strategyTab === tab.id}
                      onClick={() => setStrategyTab(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div
                  className="table-strategy-legend"
                  aria-label="Strategy action legend"
                >
                  <span className="table-strategy-key">
                    <span className="table-strat-chip table-strat-H">H</span>{" "}
                    Hit
                  </span>
                  <span className="table-strategy-key">
                    <span className="table-strat-chip table-strat-S">S</span>{" "}
                    Stand
                  </span>
                  <span className="table-strategy-key">
                    <span className="table-strat-chip table-strat-D">D</span>{" "}
                    Double
                  </span>
                  <span className="table-strategy-key">
                    <span className="table-strat-chip table-strat-P">P</span>{" "}
                    Split
                  </span>
                </div>

                <div className="table-strategy-wrap">
                  <table className="table-strategy-grid">
                    <thead>
                      <tr>
                        <th scope="col">Hand</th>
                        {DEALER_UPCARDS.map((upcard) => (
                          <th key={upcard} scope="col">
                            {upcard}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {activeStrategyRows.map((row) => (
                        <tr key={`${strategyTab}-${row.hand}`}>
                          <th scope="row">{row.hand}</th>
                          {row.moves.map((move, idx) => {
                            const isCurrentCell =
                              strategyRecommendation?.tab === strategyTab &&
                              strategyRecommendation?.rowHand === row.hand &&
                              strategyRecommendation?.dealerIndex === idx;
                            return (
                              <td
                                key={`${row.hand}-${DEALER_UPCARDS[idx]}`}
                                className={`table-strat-cell table-strat-${move}${
                                  isCurrentCell
                                    ? " table-strat-cell-current"
                                    : ""
                                }`}
                              >
                                {move}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <p className="fine-print strategy-modal-note">
                  Columns show dealer&apos;s upcard (2–A). <strong>D</strong>{" "}
                  doubles if allowed (else Hit; Stand on A,7–A,8).
                </p>
              </div>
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
                      {modeDisplayLabel(effectiveMode)}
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
                    <dd>{modeDisplayLabel(effectiveMode)}</dd>
                  </div>
                  {isOnlineMode && (
                    <div>
                      <dt>Seats</dt>
                      <dd className="tabular-val">
                        {state.seats.length} / 6 seated ({connectedPeers} live)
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
                      {formatCurrency(displayBankroll)}
                    </dd>
                  </div>
                  <div>
                    <dt>Active Wager</dt>
                    <dd className="tabular-val">
                      {formatCurrency(activeWager)}
                    </dd>
                  </div>
                  {roomCode && (
                    <div className="game-menu-room-row">
                      <dt>Room Code</dt>
                      <dd>
                        <button
                          type="button"
                          className="room-code-pill"
                          onClick={handleCopyRoomCode}
                          title="Copy room code"
                          aria-label={`Copy room code ${roomCode}`}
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

                  {!isSpectating && mySeat.bankroll < 200 && (
                    <button
                      type="button"
                      className="game-menu-action"
                      onClick={() => {
                        rebuy(1000);
                        setActiveOverlay(null);
                      }}
                    >
                      <Icon name="coins" size={15} />
                      <span className="game-menu-action-text">
                        <strong>Add $1,000 Chips</strong>
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="game-menu-action"
                    onClick={() => {
                      setActiveOverlay(null);
                      navigate("/options");
                    }}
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
                  onClick={() => {
                    setActiveOverlay(null);
                    navigate("/play");
                  }}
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
                landedDealer.cards.length > 0 ? dealerDisplay.label : ""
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

          <p
            className={`phase-hint${
              showSettledUI
                ? lastRoundDelta?.tone === "gold"
                  ? " phase-hint-result"
                  : lastRoundDelta?.tone === "success"
                    ? " phase-hint-win"
                    : lastRoundDelta?.tone === "danger"
                      ? " phase-hint-loss"
                      : " phase-hint-push"
                : isMyTurn || needsInsuranceDecision || Boolean(peerActionCue)
                  ? " phase-hint-turn"
                  : ""
            }`}
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {renderPhaseHint()}
          </p>

          {needOwnSeat && (
            <button
              type="button"
              className="mobile-back-seat-btn"
              onClick={() => carousel.view(0)}
            >
              Back to my seat
            </button>
          )}

          {!isOnlineMode && !mobile && wagerCircleNode}
        </div>

        {/* Online Table: Peer Table-Mates + Your Seat in Shared Clockwise Stage */}
        {isOnlineMode ? (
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
                    const landedPeer = showSettledUI
                      ? peer
                      : {
                          ...peer,
                          hands: peer.hands.map((h) => ({
                            ...h,
                            cards: h.cards.filter((c) => !flyingCardIds.has(c.id)),
                          })),
                        };
                    const status = peerStatusForSeat(
                      landedPeer,
                      showSettledUI
                        ? "settled"
                        : state.phase === "settled"
                          ? "dealer_turn"
                          : state.phase,
                      state.dealer.cards,
                    );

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
                                      <span className="wager-circle-amount">
                                        {formatCurrency(peerWager)}
                                      </span>
                                      <span className="wager-circle-caption">
                                        {peer.betLocked ? "Locked" : "Wager"}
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
                                  flyingCardIds={flyingCardIds}
                                  statusTone={status?.tone}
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

                              <AnimatedScorePill
                                variant="peer"
                                label={status?.label ?? ""}
                                tone={status?.tone ?? "muted"}
                                title={status?.title}
                              />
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
                          liveHuman={!peer.isBot}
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
          <div className="action-dock-grid action-dock-spectator-grid">
            <Button
              label="Leave Table"
              variant="secondary"
              className="action-btn"
              onClick={() => navigate("/play")}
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
              <Button
                label="Top Up $1,000"
                className="action-btn"
                onClick={() => rebuy(1000)}
              />
              <Button
                label="Leave Table"
                variant="secondary"
                className="action-btn"
                onClick={() => navigate("/play")}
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
              <Button
                label={isOnlineMode ? "Bet" : "Deal"}
                className="action-btn action-btn-deal"
                disabled={mySeat.bet < MIN_BET || mySeat.betLocked}
                onClick={() => {
                  nudge.reset();
                  lockBet();
                }}
              />
            </div>
          ))}

        {state.phase === "insurance" && (
          <div className="action-dock-grid action-dock-result">
            <Button
              label={
                isPlayerNaturalOnInsurance
                  ? "Even Money"
                  : `Insure ${formatCurrency(insuranceCost)}`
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
            <Button
              label="Split"
              variant="secondary"
              className="action-btn"
              disabled={!canSplit}
              title={
                canSplit
                  ? "Split pair into two hands (P)"
                  : "Available when dealt an equal-value pair"
              }
              onClick={() => {
                nudge.reset();
                performAction("split");
              }}
            />
            <Button
              label="Double"
              variant="secondary"
              className="action-btn"
              disabled={!canDouble}
              title={
                canDouble
                  ? "Double wager for one final card (D)"
                  : "Available on opening two-card hands with enough chips"
              }
              onClick={() => {
                nudge.reset();
                performAction("double");
              }}
            />
            <Button
              label="Stand"
              className="action-btn"
              disabled={!canStand}
              title={
                canStand ? "Hold your total (S)" : "Waiting for your turn"
              }
              onClick={() => {
                nudge.reset();
                performAction("stand");
              }}
            />
            <Button
              label="Hit"
              className="action-btn"
              disabled={!canHit}
              title={canHit ? "Draw one card (H)" : "Waiting for your turn"}
              onClick={() => {
                nudge.reset();
                performAction("hit");
              }}
            />
          </div>
        )}

        {state.phase === "settled" &&
          (needsRebuy ? (
            <div className="action-dock-grid action-dock-result">
              <Button
                label="Top Up $1,000"
                className="action-btn"
                onClick={() => {
                  rebuy(1000);
                  nextRound(false);
                }}
              />
              <Button
                label="Leave Table"
                variant="secondary"
                className="action-btn"
                onClick={() => navigate("/play")}
              />
            </div>
          ) : (
            <div className="action-dock-grid action-dock-result">
              <Button
                label="Next Hand"
                className="action-btn"
                onClick={() => nextRound(false)}
              />
              <Button
                label={`Rebet ${formatCurrency(mySeat.lastBet || 50)}`}
                className="action-btn"
                disabled={(mySeat.lastBet || 50) > mySeat.bankroll}
                onClick={() => nextRound(true)}
              />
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
                  Rolling table history · {modeDisplayLabel(effectiveMode)}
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
                  {formatCurrency(displayBankroll)}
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
                onClick={() => {
                  setActiveOverlay(null);
                  navigate("/rules");
                }}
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
    </section>
  );
}
