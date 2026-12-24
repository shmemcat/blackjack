import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { Button } from "../components/Buttons";
import { Card } from "../components/Card";
import { Icon, ProfileIconSvg } from "../components/Icon";
import { useApp } from "../context/AppContext";
import type { PlayingCardData, TableScenarioId } from "../lib/mockData";
import type { CreateTableRouteState, TableMode } from "./CreateGame";
import "../styles/table.css";

interface SkeletonHand {
  id: string;
  label: string;
  cards: readonly PlayingCardData[];
  totalLabel: string;
  wager: number;
  active?: boolean;
  winner?: boolean;
  payoutLabel?: string;
}

interface SkeletonState {
  id: TableScenarioId;
  tabLabel: string;
  dealerCards: readonly PlayingCardData[];
  dealerScoreLabel: string;
  hands: readonly SkeletonHand[];
  coachTip: string;
  canSplit: boolean;
  canDouble: boolean;
}

type QuadrantPopover = "strategy" | "menu";
type TableOverlay = QuadrantPopover | "past-bets" | "rules" | null;
type StrategyTabId = "hard" | "soft" | "pairs";
type StratCode = "H" | "S" | "D" | "P";

interface StrategyRow {
  hand: string;
  moves: readonly StratCode[];
}

interface PastBetEntry {
  handNumber: number;
  status: "win" | "blackjack" | "loss" | "push" | "active";
  yourCards: string;
  dealerCards: string;
  bet: number;
  betNote?: string;
  net: number | null;
  outcomeLabel: string;
}

type PeerSeatId = "claire" | "marcus" | "luna" | "theo" | "nora";
type ActiveSeatId = "self" | PeerSeatId;
type PeerStatusTone = "default" | "gold" | "success" | "danger" | "muted";

interface PeerSeatSnapshot {
  id: PeerSeatId;
  name: string;
  displayName: string;
  iconKey: string;
  bankroll: number;
  wager: number;
  showBet: boolean;
  cards: readonly PlayingCardData[];
  statusLabel?: string;
  statusTone?: PeerStatusTone;
  statusTitle?: string;
}

export interface PlayerSeatBadgeProps {
  name: string;
  iconKey?: string;
  bankroll: number;
  wager?: number;
  showBet?: boolean;
  active?: boolean;
  compact?: boolean;
  onClick?: () => void;
  title?: string;
}

export function PlayerSeatBadge({
  name,
  iconKey,
  bankroll,
  wager = 0,
  showBet = false,
  active = false,
  compact = false,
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
        <ProfileIconSvg
          iconKey={iconKey}
          size={compact ? 13 : 15}
          className="player-seat-icon"
        />
        <span className="player-seat-name-text" title={name}>
          {name}
        </span>
      </span>
      <span className="player-seat-meta">
        <strong className="player-seat-bankroll">
          ${bankroll.toLocaleString()}
        </strong>
        {hasVisibleBet && (
          <>
            <span className="player-seat-sep" aria-hidden="true">
              |
            </span>
            <span className="player-seat-bet">
              ${wager.toLocaleString()} bet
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

const ONLINE_PEER_SEATS: Record<TableScenarioId, readonly PeerSeatSnapshot[]> =
  {
    betting: [
      {
        id: "claire",
        name: "claire",
        displayName: "Claire",
        iconKey: "cat",
        bankroll: 980,
        wager: 25,
        showBet: true,
        cards: [],
      },
      {
        id: "marcus",
        name: "marcus",
        displayName: "Marcus",
        iconKey: "owl",
        bankroll: 1420,
        wager: 100,
        showBet: false,
        cards: [],
      },
      {
        id: "luna",
        name: "luna",
        displayName: "Luna",
        iconKey: "moon",
        bankroll: 2150,
        wager: 50,
        showBet: true,
        cards: [],
      },
      {
        id: "theo",
        name: "theo",
        displayName: "Theo",
        iconKey: "mug-hot",
        bankroll: 740,
        wager: 25,
        showBet: true,
        cards: [],
      },
      {
        id: "nora",
        name: "nora",
        displayName: "Nora",
        iconKey: "clover",
        bankroll: 1680,
        wager: 50,
        showBet: false,
        cards: [],
      },
    ],
    playing: [
      {
        id: "claire",
        name: "claire",
        displayName: "Claire",
        iconKey: "cat",
        bankroll: 980,
        wager: 25,
        showBet: true,
        cards: [
          { id: "pl-claire-1", rank: "K", suit: "diamonds" },
          { id: "pl-claire-2", rank: "Q", suit: "clubs" },
        ],
        statusLabel: "20",
        statusTone: "default",
      },
      {
        id: "marcus",
        name: "marcus",
        displayName: "Marcus",
        iconKey: "owl",
        bankroll: 1420,
        wager: 100,
        showBet: true,
        cards: [
          { id: "pl-marcus-1", rank: "A", suit: "clubs" },
          { id: "pl-marcus-2", rank: "6", suit: "diamonds" },
        ],
        statusLabel: "Soft 17",
        statusTone: "default",
      },
      {
        id: "luna",
        name: "luna",
        displayName: "Luna",
        iconKey: "moon",
        bankroll: 2150,
        wager: 50,
        showBet: true,
        cards: [
          { id: "pl-luna-1", rank: "A", suit: "hearts" },
          { id: "pl-luna-2", rank: "J", suit: "spades" },
        ],
        statusLabel: "21!",
        statusTone: "gold",
      },
      {
        id: "theo",
        name: "theo",
        displayName: "Theo",
        iconKey: "mug-hot",
        bankroll: 740,
        wager: 25,
        showBet: true,
        cards: [
          { id: "pl-theo-1", rank: "10", suit: "hearts" },
          { id: "pl-theo-2", rank: "6", suit: "spades" },
          { id: "pl-theo-3", rank: "8", suit: "diamonds" },
        ],
        statusLabel: "Bust",
        statusTone: "danger",
      },
      {
        id: "nora",
        name: "nora",
        displayName: "Nora",
        iconKey: "clover",
        bankroll: 1680,
        wager: 50,
        showBet: true,
        cards: [
          { id: "pl-nora-1", rank: "9", suit: "spades" },
          { id: "pl-nora-2", rank: "10", suit: "clubs" },
        ],
        statusLabel: "19",
        statusTone: "default",
      },
    ],
    split: [
      {
        id: "claire",
        name: "claire",
        displayName: "Claire",
        iconKey: "cat",
        bankroll: 980,
        wager: 25,
        showBet: true,
        cards: [
          { id: "sp-claire-1", rank: "J", suit: "hearts" },
          { id: "sp-claire-2", rank: "9", suit: "diamonds" },
        ],
        statusLabel: "19",
        statusTone: "default",
      },
      {
        id: "marcus",
        name: "marcus",
        displayName: "Marcus",
        iconKey: "owl",
        bankroll: 1320,
        wager: 100,
        showBet: true,
        cards: [
          { id: "sp-marcus-1", rank: "5", suit: "spades" },
          { id: "sp-marcus-2", rank: "6", suit: "diamonds" },
          { id: "sp-marcus-3", rank: "8", suit: "clubs" },
        ],
        statusLabel: "19",
        statusTone: "default",
      },
      {
        id: "luna",
        name: "luna",
        displayName: "Luna",
        iconKey: "moon",
        bankroll: 2150,
        wager: 50,
        showBet: true,
        cards: [
          { id: "sp-luna-1", rank: "A", suit: "diamonds" },
          { id: "sp-luna-2", rank: "7", suit: "clubs" },
        ],
        statusLabel: "Soft 18",
        statusTone: "default",
      },
      {
        id: "theo",
        name: "theo",
        displayName: "Theo",
        iconKey: "mug-hot",
        bankroll: 740,
        wager: 25,
        showBet: true,
        cards: [
          { id: "sp-theo-1", rank: "Q", suit: "spades" },
          { id: "sp-theo-2", rank: "K", suit: "hearts" },
        ],
        statusLabel: "20",
        statusTone: "default",
      },
      {
        id: "nora",
        name: "nora",
        displayName: "Nora",
        iconKey: "clover",
        bankroll: 1680,
        wager: 50,
        showBet: true,
        cards: [
          { id: "sp-nora-1", rank: "9", suit: "clubs" },
          { id: "sp-nora-2", rank: "5", suit: "diamonds" },
          { id: "sp-nora-3", rank: "10", suit: "hearts" },
        ],
        statusLabel: "Bust",
        statusTone: "danger",
      },
    ],
    result: [
      {
        id: "claire",
        name: "claire",
        displayName: "Claire",
        iconKey: "cat",
        bankroll: 1055,
        wager: 50,
        showBet: true,
        cards: [
          { id: "rs-claire-1", rank: "K", suit: "diamonds" },
          { id: "rs-claire-2", rank: "Q", suit: "clubs" },
        ],
        statusLabel: "+$50",
        statusTone: "success",
        statusTitle: "20 · Win +$50",
      },
      {
        id: "marcus",
        name: "marcus",
        displayName: "Marcus",
        iconKey: "owl",
        bankroll: 1670,
        wager: 100,
        showBet: true,
        cards: [
          { id: "rs-marcus-1", rank: "A", suit: "clubs" },
          { id: "rs-marcus-2", rank: "J", suit: "spades" },
        ],
        statusLabel: "+$150 3:2",
        statusTone: "gold",
        statusTitle: "Natural 21 · Paid 3:2",
      },
      {
        id: "luna",
        name: "luna",
        displayName: "Luna",
        iconKey: "moon",
        bankroll: 2200,
        wager: 50,
        showBet: true,
        cards: [
          { id: "rs-luna-1", rank: "9", suit: "hearts" },
          { id: "rs-luna-2", rank: "9", suit: "diamonds" },
        ],
        statusLabel: "Push",
        statusTone: "muted",
        statusTitle: "18 · Push",
      },
      {
        id: "theo",
        name: "theo",
        displayName: "Theo",
        iconKey: "mug-hot",
        bankroll: 715,
        wager: 25,
        showBet: true,
        cards: [
          { id: "rs-theo-1", rank: "10", suit: "hearts" },
          { id: "rs-theo-2", rank: "6", suit: "spades" },
          { id: "rs-theo-3", rank: "8", suit: "diamonds" },
        ],
        statusLabel: "−$25",
        statusTone: "danger",
        statusTitle: "Bust · −$25",
      },
      {
        id: "nora",
        name: "nora",
        displayName: "Nora",
        iconKey: "clover",
        bankroll: 1780,
        wager: 50,
        showBet: true,
        cards: [
          { id: "rs-nora-1", rank: "9", suit: "spades" },
          { id: "rs-nora-2", rank: "10", suit: "clubs" },
        ],
        statusLabel: "+$50",
        statusTone: "success",
        statusTitle: "19 · Win +$50",
      },
    ],
  };

const CHIP_DENOMINATIONS = [5, 25, 100, 500] as const;

const STATE_TABS: readonly { id: TableScenarioId; label: string }[] = [
  { id: "betting", label: "Betting" },
  { id: "playing", label: "Your Turn" },
  { id: "split", label: "Split Hands" },
  { id: "result", label: "Round Result" },
];

const STRATEGY_TABS: readonly { id: StrategyTabId; label: string }[] = [
  { id: "hard", label: "Hard Totals" },
  { id: "soft", label: "Soft Totals" },
  { id: "pairs", label: "Pairs" },
];

const DEALER_UPCARDS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"] as const;

// Accurate 6-Deck H17 (Dealer Hits Soft 17) Basic Strategy
const HARD_STRATEGY: readonly StrategyRow[] = [
  { hand: "18+", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "17", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "16", moves: ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"] },
  { hand: "15", moves: ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"] },
  { hand: "13–14", moves: ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"] },
  { hand: "12", moves: ["H", "H", "S", "S", "S", "H", "H", "H", "H", "H"] },
  { hand: "11", moves: ["D", "D", "D", "D", "D", "D", "D", "D", "D", "D"] },
  { hand: "10", moves: ["D", "D", "D", "D", "D", "D", "D", "D", "H", "H"] },
  { hand: "9", moves: ["H", "D", "D", "D", "D", "H", "H", "H", "H", "H"] },
  { hand: "8 or less", moves: ["H", "H", "H", "H", "H", "H", "H", "H", "H", "H"] },
];

const SOFT_STRATEGY: readonly StrategyRow[] = [
  { hand: "A,9", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "A,8", moves: ["S", "S", "S", "S", "D", "S", "S", "S", "S", "S"] },
  { hand: "A,7", moves: ["D", "D", "D", "D", "D", "S", "S", "H", "H", "H"] },
  { hand: "A,6", moves: ["H", "D", "D", "D", "D", "H", "H", "H", "H", "H"] },
  { hand: "A,4–A,5", moves: ["H", "H", "D", "D", "D", "H", "H", "H", "H", "H"] },
  { hand: "A,2–A,3", moves: ["H", "H", "H", "D", "D", "H", "H", "H", "H", "H"] },
];

const PAIR_STRATEGY: readonly StrategyRow[] = [
  { hand: "A,A", moves: ["P", "P", "P", "P", "P", "P", "P", "P", "P", "P"] },
  { hand: "10,10", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "9,9", moves: ["P", "P", "P", "P", "P", "S", "P", "P", "S", "S"] },
  { hand: "8,8", moves: ["P", "P", "P", "P", "P", "P", "P", "P", "P", "P"] },
  { hand: "7,7", moves: ["P", "P", "P", "P", "P", "P", "H", "H", "H", "H"] },
  { hand: "6,6", moves: ["P", "P", "P", "P", "P", "H", "H", "H", "H", "H"] },
  { hand: "5,5", moves: ["D", "D", "D", "D", "D", "D", "D", "D", "H", "H"] },
  { hand: "4,4", moves: ["H", "H", "H", "P", "P", "H", "H", "H", "H", "H"] },
  { hand: "2,2–3,3", moves: ["P", "P", "P", "P", "P", "P", "H", "H", "H", "H"] },
];

const RECENT_PAST_BETS: readonly PastBetEntry[] = [
  {
    handNumber: 12,
    status: "blackjack",
    yourCards: "A♠ K♥ · 21",
    dealerCards: "10♣ 8♦ · 18",
    bet: 50,
    net: 75,
    outcomeLabel: "Natural 21",
  },
  {
    handNumber: 11,
    status: "win",
    yourCards: "6♣ 5♦ 9♠ · 20",
    dealerCards: "Q♥ 9♣ · 19",
    bet: 100,
    betNote: "Doubled",
    net: 100,
    outcomeLabel: "Win",
  },
  {
    handNumber: 10,
    status: "loss",
    yourCards: "10♦ 6♣ 9♥ · Bust",
    dealerCards: "J♠ 7♦ · 17",
    bet: 50,
    net: -50,
    outcomeLabel: "Loss",
  },
  {
    handNumber: 9,
    status: "push",
    yourCards: "J♣ 8♠ · 18",
    dealerCards: "10♥ 8♣ · 18",
    bet: 50,
    net: 0,
    outcomeLabel: "Push",
  },
];

const BASE_HANDS_PLAYED = 12;

function isValidScenario(value: string | null): value is TableScenarioId {
  return (
    value === "betting" ||
    value === "playing" ||
    value === "split" ||
    value === "result"
  );
}

function isQuadrantPopover(overlay: TableOverlay): overlay is QuadrantPopover {
  return overlay === "strategy" || overlay === "menu";
}

function formatSignedCurrency(amount: number): string {
  if (amount > 0) return `+$${amount.toLocaleString()}`;
  if (amount < 0) return `−$${Math.abs(amount).toLocaleString()}`;
  return "$0";
}

function modeDisplayLabel(mode: TableMode): string {
  if (mode === "online") return "Online Table";
  if (mode === "practice") return "Strategy Practice";
  return "Solo vs Dealer";
}

function buildSkeletonStates(
  activeWager: number,
): Record<TableScenarioId, SkeletonState> {
  const safeBet = activeWager > 0 ? activeWager : 50;
  const blackjackWin = Math.round(safeBet * 1.5);

  return {
    betting: {
      id: "betting",
      tabLabel: "Betting",
      dealerCards: [],
      dealerScoreLabel: "",
      hands: [],
      coachTip:
        "Basic Strategy (6-Deck H17): Keep flat unit wagers around 2–5% of your bankroll for steady, low-variance shoes.",
      canSplit: false,
      canDouble: false,
    },
    playing: {
      id: "playing",
      tabLabel: "Your Turn",
      dealerCards: [
        { id: "d-10s", rank: "10", suit: "spades" },
        { id: "d-hole", rank: "8", suit: "diamonds", faceDown: true },
      ],
      dealerScoreLabel: "Showing 10",
      hands: [
        {
          id: "main",
          label: "Your Hand",
          cards: [
            { id: "p-9h", rank: "9", suit: "hearts" },
            { id: "p-7c", rank: "7", suit: "clubs" },
          ],
          totalLabel: "16",
          wager: safeBet,
          active: true,
        },
      ],
      coachTip:
        "Basic Strategy (6-Deck H17): Hit hard 16 against a dealer 10.",
      canSplit: false,
      canDouble: true,
    },
    split: {
      id: "split",
      tabLabel: "Split Hands",
      dealerCards: [
        { id: "sd-10c", rank: "10", suit: "clubs" },
        { id: "sd-hole", rank: "7", suit: "hearts", faceDown: true },
      ],
      dealerScoreLabel: "Showing 10",
      hands: [
        {
          id: "split-1",
          label: "Hand 1",
          cards: [
            { id: "sp-8s", rank: "8", suit: "spades" },
            { id: "sp-kd", rank: "K", suit: "diamonds" },
          ],
          totalLabel: "18",
          wager: safeBet,
          active: false,
        },
        {
          id: "split-2",
          label: "Hand 2 · Active",
          cards: [
            { id: "sp-8h", rank: "8", suit: "hearts" },
            { id: "sp-3c", rank: "3", suit: "clubs" },
          ],
          totalLabel: "11",
          wager: safeBet,
          active: true,
        },
      ],
      coachTip:
        "Basic Strategy (6-Deck H17): Double Down on hard 11 against dealer 10.",
      canSplit: false,
      canDouble: true,
    },
    result: {
      id: "result",
      tabLabel: "Round Result",
      dealerCards: [
        { id: "rd-10s", rank: "10", suit: "spades" },
        { id: "rd-8d", rank: "8", suit: "diamonds" },
      ],
      dealerScoreLabel: "18",
      hands: [
        {
          id: "main",
          label: "Your Hand",
          cards: [
            { id: "rp-as", rank: "A", suit: "spades" },
            { id: "rp-kh", rank: "K", suit: "hearts" },
          ],
          totalLabel: "Natural 21!",
          wager: safeBet,
          winner: true,
          payoutLabel: `+$${blackjackWin.toLocaleString()} (3:2)`,
        },
      ],
      coachTip:
        "Natural 21 settles immediately at 3:2 whenever the dealer does not also hold Blackjack.",
      canSplit: false,
      canDouble: false,
    },
  };
}

export function TablePage() {
  const { code } = useParams<{ code?: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, options, pushToast } = useApp();

  const routeState = (location.state as CreateTableRouteState | null) ?? null;

  const queryScenario = searchParams.get("scenario");
  const initialScenario: TableScenarioId = isValidScenario(queryScenario)
    ? queryScenario
    : routeState
      ? "betting"
      : "playing";

  const initialTableMode: TableMode = code
    ? "online"
    : (routeState?.mode ??
      (searchParams.get("mode") === "practice" ? "practice" : "solo"));

  const [tableMode, setTableMode] = useState<TableMode>(initialTableMode);

  useEffect(() => {
    setTableMode(initialTableMode);
  }, [initialTableMode]);

  const isOnlineMode = tableMode === "online";
  const isPracticeMode = tableMode === "practice";

  const decks = 6;
  const shoeTotal = 312;
  const shoeRemaining = 248;
  const totalChips = routeState ? routeState.bankroll : 1300;
  const roomCode = code
    ? code.toUpperCase()
    : isOnlineMode
      ? "VELVET"
      : null;

  const [activeStateId, setActiveStateId] =
    useState<TableScenarioId>(initialScenario);
  const [activeTurnSeat, setActiveTurnSeat] = useState<ActiveSeatId>("self");
  const [betAmount, setBetAmount] = useState<number>(50);
  const [lastBetAmount, setLastBetAmount] = useState<number>(50);
  const [betPlaced, setBetPlaced] = useState<boolean>(false);
  const [activeOverlay, setActiveOverlay] = useState<TableOverlay>(null);
  const [strategyTab, setStrategyTab] = useState<StrategyTabId>("hard");

  const quadrantRef = useRef<HTMLDivElement>(null);
  const popoverPanelRef = useRef<HTMLDivElement>(null);
  const pastBetsBtnRef = useRef<HTMLButtonElement>(null);
  const strategyBtnRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);

  const popoverOpen = isQuadrantPopover(activeOverlay);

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

  // Hand & Foot anchored popover viewport/frame max-height clamping (useGameMenuPopover pattern)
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

  const states = buildSkeletonStates(betAmount);
  const current = states[activeStateId];
  const showPlayerHandTotal =
    activeStateId === "result" || options.showHandTotal;

  const safeBet = betAmount > 0 ? betAmount : 50;
  const displayedWager =
    activeStateId === "betting"
      ? betAmount
      : activeStateId === "split"
        ? safeBet * 2
        : safeBet;

  const blackjackWin = Math.round(safeBet * 1.5);
  const displayBankroll =
    activeStateId === "result"
      ? totalChips + blackjackWin
      : Math.max(0, totalChips - displayedWager);

  const shoePercent = Math.round((shoeRemaining / shoeTotal) * 100);

  const peerSeats = ONLINE_PEER_SEATS[activeStateId];
  const isTurnScenario =
    activeStateId === "playing" || activeStateId === "split";
  const canToggleTurnSeats = isOnlineMode && isTurnScenario;
  const effectiveTurnSeat: ActiveSeatId = canToggleTurnSeats
    ? activeTurnSeat
    : "self";
  const isOtherPlayersTurn =
    canToggleTurnSeats && effectiveTurnSeat !== "self";
  const activePeerSeat = isOtherPlayersTurn
    ? (peerSeats.find((seat) => seat.id === effectiveTurnSeat) ?? null)
    : null;

  const showBetOnSeatBadge =
    (activeStateId !== "betting" || betPlaced) && displayedWager > 0;
  const isPlayerSeatActive =
    (isTurnScenario && !isOtherPlayersTurn) ||
    (activeStateId === "betting" && !betPlaced);

  const currentHandEntry: PastBetEntry | null =
    activeStateId === "result"
      ? {
          handNumber: BASE_HANDS_PLAYED + 1,
          status: "blackjack",
          yourCards: "A♠ K♥ · 21",
          dealerCards: "10♠ 8♦ · 18",
          bet: safeBet,
          net: blackjackWin,
          outcomeLabel: "Natural 21",
        }
      : activeStateId === "split"
        ? {
            handNumber: BASE_HANDS_PLAYED + 1,
            status: "active",
            yourCards: "18 · 11 (Split)",
            dealerCards: "10♣ ?",
            bet: safeBet * 2,
            betNote: "2 Hands",
            net: null,
            outcomeLabel: "In Progress",
          }
        : activeStateId === "playing"
          ? {
              handNumber: BASE_HANDS_PLAYED + 1,
              status: "active",
              yourCards: "9♥ 7♣ · 16",
              dealerCards: "10♠ ?",
              bet: safeBet,
              net: null,
              outcomeLabel: "In Progress",
            }
          : null;

  const pastBets: readonly PastBetEntry[] = currentHandEntry
    ? [currentHandEntry, ...RECENT_PAST_BETS]
    : RECENT_PAST_BETS;

  const handsPlayedCount =
    activeStateId === "result" ? BASE_HANDS_PLAYED + 1 : BASE_HANDS_PLAYED;

  const sessionNet = pastBets.reduce(
    (sum, entry) => sum + (entry.net ?? 0),
    0,
  );

  const activeStrategyRows =
    strategyTab === "hard"
      ? HARD_STRATEGY
      : strategyTab === "soft"
        ? SOFT_STRATEGY
        : PAIR_STRATEGY;

  const playerDisplayName = user?.name ?? "Guest";

  function togglePopover(target: QuadrantPopover) {
    setActiveOverlay((prev) => (prev === target ? null : target));
  }

  function handleSelectScenario(nextId: TableScenarioId) {
    setActiveStateId(nextId);
    if (nextId === "betting") {
      setBetPlaced(false);
    }
    if (nextId === "betting" || nextId === "result") {
      setActiveTurnSeat("self");
    }
  }

  function handleSelectPreviewMode(nextMode: "solo" | "online") {
    if (nextMode === "online") {
      setTableMode("online");
    } else {
      setTableMode(initialTableMode === "practice" ? "practice" : "solo");
      setActiveTurnSeat("self");
    }
    if (activeStateId === "betting") {
      setBetPlaced(false);
    }
  }

  function handleAddChip(value: number) {
    if (value > displayBankroll) return;
    setBetPlaced(false);
    setBetAmount((prev) => prev + value);
  }

  function handleClearBet() {
    setBetPlaced(false);
    setBetAmount(0);
  }

  function handleRebet() {
    const target = Math.min(lastBetAmount || 50, totalChips);
    setBetPlaced(false);
    setBetAmount(target);
  }

  function handlePrimaryBetAction() {
    if (betAmount <= 0) return;
    setLastBetAmount(betAmount);
    setBetPlaced(true);
    if (!isOnlineMode) {
      setActiveStateId("playing");
    }
  }

  function handleNextHandFromResult() {
    setBetPlaced(false);
    setActiveStateId("betting");
  }

  function handleRebetFromResult() {
    const target = Math.min(lastBetAmount || 50, totalChips);
    setBetAmount(target);
    setLastBetAmount(target);
    if (isOnlineMode) {
      setBetPlaced(true);
      setActiveStateId("betting");
    } else {
      setBetPlaced(true);
      setActiveStateId("playing");
    }
  }

  function handleCopyRoomCode() {
    if (!roomCode) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(roomCode).catch(() => {});
    }
    pushToast({
      title: `Room ${roomCode} copied`,
      message: "Share this 6-letter code with friends to join the table.",
      icon: "copy",
    });
  }

  function handlePreviewAction(actionLabel: string, detail: string) {
    pushToast({
      title: actionLabel,
      message: detail,
      icon: "cards",
    });
  }

  const wagerStageNode = (
    <div className="wager-stage">
      <div
        className={`wager-circle ${
          activeStateId === "result"
            ? "wager-circle-win"
            : displayedWager > 0
              ? "wager-circle-filled"
              : ""
        }`}
        aria-label={`Current wager $${displayedWager}`}
      >
        {activeStateId === "result" ? (
          <>
            <span className="wager-circle-amount">
              +${blackjackWin.toLocaleString()}
            </span>
            <span className="wager-circle-caption">3:2 Win</span>
          </>
        ) : displayedWager > 0 ? (
          <>
            <span className="wager-circle-amount">
              ${displayedWager.toLocaleString()}
            </span>
            <span className="wager-circle-caption">
              {activeStateId === "split" ? "2 Hands" : "Wager"}
            </span>
          </>
        ) : (
          <span className="wager-circle-caption">Place Bet</span>
        )}
      </div>

      {activeStateId === "betting" && (
        <div
          className="chip-tray"
          role="group"
          aria-label="Parlor chip denominations"
        >
          {CHIP_DENOMINATIONS.map((denom) => (
            <button
              key={denom}
              type="button"
              className={`parlor-chip chip-${denom}`}
              disabled={denom > displayBankroll}
              onClick={() => handleAddChip(denom)}
              aria-label={`Add $${denom} chip`}
            >
              ${denom}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const coachBannerNode = isPracticeMode ? (
    <aside className="coach-banner" aria-label="Strategy practice hint">
      <Icon name="shield-check" size={16} className="coach-banner-icon" />
      <span>{current.coachTip}</span>
    </aside>
  ) : null;

  const playerZoneNode = (
    <section className="player-zone" aria-label="Player hands">
      {isOnlineMode && activeStateId === "betting" && wagerStageNode}

      {current.hands.length > 0 && (
        <div
          className={`hands-row ${
            current.hands.length > 1 ? "hands-row-split" : ""
          }`}
        >
          {current.hands.map((hand) => {
            const isSplitHand = current.hands.length > 1;
            const isActiveSplitHand =
              isSplitHand && hand.active && !isOtherPlayersTurn;
            const isInactiveSplitHand =
              isSplitHand && !hand.active && !isOtherPlayersTurn;
            const hasMeta = showPlayerHandTotal || Boolean(hand.payoutLabel);

            return (
              <div
                key={hand.id}
                className={`hand-panel ${
                  isActiveSplitHand ? "hand-panel-active" : ""
                } ${isInactiveSplitHand ? "hand-panel-inactive" : ""} ${
                  hand.winner ? "hand-panel-winner" : ""
                }`}
                data-active={
                  isSplitHand ? (isActiveSplitHand ? "true" : "false") : undefined
                }
              >
                <div className="card-fan">
                  {hand.cards.map((card) => (
                    <div key={card.id} className="card-fan-item">
                      <Card
                        card={card}
                        size="lg"
                        highlight={hand.winner}
                      />
                    </div>
                  ))}
                </div>

                {hasMeta && (
                  <div className="hand-meta-row">
                    {showPlayerHandTotal && (
                      <span
                        className={`score-pill ${
                          hand.winner
                            ? "score-pill-gold"
                            : hand.active && !isOtherPlayersTurn
                              ? "score-pill-active"
                              : ""
                        }`}
                      >
                        {hand.totalLabel}
                      </span>
                    )}
                    {hand.payoutLabel && (
                      <span className="score-pill score-pill-success">
                        {hand.payoutLabel}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Sister-Site Player Seat Badge (Centered Above Action Dock) */}
      <div className="seats-rail seats-rail-solo" aria-label="Your seat">
        <PlayerSeatBadge
          name={playerDisplayName}
          iconKey={user?.profileIcon}
          bankroll={displayBankroll}
          wager={displayedWager}
          showBet={showBetOnSeatBadge}
          active={isPlayerSeatActive}
          onClick={
            canToggleTurnSeats ? () => setActiveTurnSeat("self") : undefined
          }
          title={canToggleTurnSeats ? "Preview your turn" : undefined}
        />
      </div>

      {!isOnlineMode && coachBannerNode}
    </section>
  );

  return (
    <section className="table-page" aria-label="Blackjack playing table">
      {/* Parlor Table Surface — starts directly beneath the navbar */}
      <div
        className="table-arena"
        data-online={isOnlineMode || undefined}
        data-popover-open={popoverOpen || undefined}
      >
        <div className="table-arena-backdrop" aria-hidden="true" />

        {/* Upper-Right Quadrant Inside the Board (Past Bets + Receipt + Hamburger) */}
        <div
          className="table-arena-top"
          data-popover-open={popoverOpen || undefined}
        >
          {isPracticeMode && (
            <span className="rules-pill table-practice-pill">Practice</span>
          )}

          <div
            className="table-quadrant-controls"
            ref={quadrantRef}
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

            <div className="table-quadrant-icons">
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
                <Icon
                  name="receipt"
                  size={21}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.7}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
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
                <Icon
                  name="bars"
                  size={21}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.7}
                  strokeLinecap="round"
                />
              </button>
            </div>

            {/* Anchored Popup 1: Basic Strategy Tables (Top-anchored, zero backdrop blur) */}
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
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d="m6 6 12 12M6 18 18 6" />
                    </svg>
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
                          {row.moves.map((move, idx) => (
                            <td
                              key={`${row.hand}-${DEALER_UPCARDS[idx]}`}
                              className={`table-strat-cell table-strat-${move}`}
                            >
                              {move}
                            </td>
                          ))}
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

            {/* Anchored Popup 2: Game Menu & Info (Top-anchored beneath Hamburger ☰, zero backdrop blur) */}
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
                      {modeDisplayLabel(tableMode)}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="game-menu-close"
                    aria-label="Close game menu"
                    onClick={() => closePopover(true)}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d="m6 6 12 12M6 18 18 6" />
                    </svg>
                  </button>
                </div>

                <dl className="game-menu-facts">
                  <div>
                    <dt>Mode</dt>
                    <dd>{modeDisplayLabel(tableMode)}</dd>
                  </div>
                  {isOnlineMode && (
                    <div>
                      <dt>Seats</dt>
                      <dd className="tabular-val">6 / 6 seated</dd>
                    </div>
                  )}
                  <div className="game-menu-shoe-row">
                    <div className="game-menu-shoe-top">
                      <dt>Shoe</dt>
                      <dd>
                        {decks}-Deck · {shoeRemaining} / {shoeTotal} left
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
                      ${displayBankroll.toLocaleString()}
                    </dd>
                  </div>
                  <div>
                    <dt>Active Wager</dt>
                    <dd className="tabular-val">
                      ${displayedWager.toLocaleString()}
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

        {/* Dealer Zone */}
        <section className="dealer-zone" aria-label="Dealer hand">
          <div className="seat-header">
            <span className="seat-pill">
              <Icon name="crown-solid" size={12} className="seat-pill-icon" />
              <span className="seat-pill-label">Dealer</span>
            </span>
            {current.dealerCards.length > 0 && current.dealerScoreLabel && (
              <span className="score-pill">{current.dealerScoreLabel}</span>
            )}
          </div>

          {current.dealerCards.length > 0 ? (
            <div className="card-fan">
              {current.dealerCards.map((card) => (
                <div
                  key={card.id}
                  className={
                    card.faceDown
                      ? "card-fan-item card-fan-item-under"
                      : "card-fan-item"
                  }
                >
                  <Card
                    card={card}
                    faceDown={card.faceDown}
                    backDesign={options.cardBack}
                    size="lg"
                  />
                </div>
              ))}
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

        {/* Center Parlor Arc, Typography Watermark, Sister-Site Phase Hint & Wager Stage */}
        <div className="parlor-arc">
          <p className="parlor-watermark" aria-hidden="true">
            BLACKJACK PAYS 3 TO 2 · DEALER HITS SOFT 17
          </p>

          <p
            className={`phase-hint${
              activeStateId === "result"
                ? " phase-hint-result"
                : isTurnScenario && !isOtherPlayersTurn
                  ? " phase-hint-turn"
                  : ""
            }`}
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {activeStateId === "betting" ? (
              <>
                Waiting for wagers
                <span className="waiting-ellipsis" aria-hidden="true">
                  ...
                </span>
              </>
            ) : isOtherPlayersTurn && activePeerSeat ? (
              <>
                {activePeerSeat.displayName}&apos;s turn
                <span className="waiting-ellipsis" aria-hidden="true">
                  ...
                </span>
              </>
            ) : activeStateId === "playing" ? (
              "Your turn"
            ) : activeStateId === "split" ? (
              "Your turn — Hand 2 of 2"
            ) : (
              `Natural Blackjack! Paid 3:2 (+$${blackjackWin.toLocaleString()})`
            )}
          </p>

          {!isOnlineMode && wagerStageNode}
        </div>

        {/* Online 6-Max Table: 5 Table-Mates + Your Seat in Shared Clockwise Stage */}
        {isOnlineMode ? (
          <>
            <div className="online-seats-stage" aria-label="Seated players">
              {peerSeats.map((peer, peerIndex) => {
                const isPeerActive = canToggleTurnSeats
                  ? effectiveTurnSeat === peer.id
                  : activeStateId === "betting" &&
                    betPlaced &&
                    peer.id === "marcus";

                return (
                  <div
                    key={peer.id}
                    className="peer-seat-slot"
                    data-peer-slot={peerIndex}
                    data-active={isPeerActive ? "true" : "false"}
                  >
                    {peer.cards.length > 0 ? (
                      <div
                        className="peer-seat-cards"
                        aria-label={`${peer.displayName}'s cards`}
                      >
                        {peer.cards.map((card) => (
                          <div key={card.id} className="peer-card-item">
                            <Card
                              card={card}
                              size="sm"
                              highlight={
                                activeStateId === "result" &&
                                peer.statusTone === "gold"
                              }
                            />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div
                        className="peer-card-placeholders"
                        aria-hidden="true"
                      >
                        <div className="peer-card-placeholder" />
                        <div className="peer-card-placeholder" />
                      </div>
                    )}

                    {peer.statusLabel && (
                      <span
                        className={`peer-status-pill peer-status-${peer.statusTone ?? "default"}`}
                        title={peer.statusTitle}
                      >
                        {peer.statusLabel}
                      </span>
                    )}

                    <PlayerSeatBadge
                      name={peer.name}
                      iconKey={peer.iconKey}
                      bankroll={peer.bankroll}
                      wager={peer.wager}
                      showBet={peer.showBet}
                      active={isPeerActive}
                      compact
                      onClick={
                        canToggleTurnSeats
                          ? () => setActiveTurnSeat(peer.id)
                          : undefined
                      }
                      title={
                        canToggleTurnSeats
                          ? `Preview ${peer.displayName}'s turn`
                          : undefined
                      }
                    />
                  </div>
                );
              })}

              {playerZoneNode}
            </div>

            {coachBannerNode}
          </>
        ) : (
          playerZoneNode
        )}
      </div>

      {/* Unified Equal-Sized Glossy Beveled Action Dock */}
      <footer className="action-dock" aria-label="Table actions">
        {activeStateId === "betting" && (
          <div className="action-dock-grid action-dock-betting">
            <Button
              label="Clear"
              variant="secondary"
              className="action-btn"
              disabled={betAmount === 0}
              onClick={handleClearBet}
            />
            <Button
              label={`Rebet $${lastBetAmount}`}
              variant="secondary"
              className="action-btn"
              disabled={
                (betAmount === lastBetAmount && !betPlaced) ||
                lastBetAmount > totalChips
              }
              onClick={handleRebet}
            />
            <Button
              label={isOnlineMode ? "Bet" : "Deal"}
              className="action-btn action-btn-deal"
              disabled={betAmount === 0 || (isOnlineMode && betPlaced)}
              onClick={handlePrimaryBetAction}
            />
          </div>
        )}

        {(activeStateId === "playing" || activeStateId === "split") && (
          <div className="action-dock-grid action-dock-turn">
            <Button
              label="Hit"
              className="action-btn"
              disabled={isOtherPlayersTurn}
              onClick={() =>
                handlePreviewAction(
                  "Hit",
                  "Visual skeleton preview — draw one card from the shoe.",
                )
              }
            />
            <Button
              label="Stand"
              className="action-btn"
              disabled={isOtherPlayersTurn}
              onClick={() =>
                handlePreviewAction(
                  "Stand",
                  "Visual skeleton preview — hold current total and pass to dealer.",
                )
              }
            />
            <Button
              label="Double"
              variant="secondary"
              className="action-btn"
              disabled={isOtherPlayersTurn || !current.canDouble}
              onClick={() =>
                handlePreviewAction(
                  "Double Down",
                  `Doubles wager to $${(safeBet * 2).toLocaleString()} for one final card.`,
                )
              }
            />
            <Button
              label="Split"
              variant="secondary"
              className="action-btn"
              disabled={isOtherPlayersTurn || !current.canSplit}
              title={
                isOtherPlayersTurn
                  ? "Waiting for your turn"
                  : current.canSplit
                    ? "Split pair into two hands"
                    : "Available when dealt a pair"
              }
              onClick={() => setActiveStateId("split")}
            />
          </div>
        )}

        {activeStateId === "result" && (
          <div className="action-dock-grid action-dock-result">
            <Button
              label="Next Hand"
              className="action-btn"
              onClick={handleNextHandFromResult}
            />
            <Button
              label={`Rebet $${lastBetAmount}`}
              variant="secondary"
              className="action-btn"
              disabled={lastBetAmount > totalChips}
              onClick={handleRebetFromResult}
            />
          </div>
        )}
      </footer>

      {/* Quiet Low-Profile Preview Switcher Below Action Dock */}
      <div className="table-preview-bar" aria-label="Visual skeleton preview controls">
        <div
          className="state-switcher"
          role="tablist"
          aria-label="Table state preview"
        >
          {STATE_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className="state-switcher-tab"
              aria-selected={activeStateId === tab.id}
              onClick={() => handleSelectScenario(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <span className="preview-bar-sep" aria-hidden="true" />

        <div
          className="mode-switcher"
          role="group"
          aria-label="Table mode preview"
        >
          <button
            type="button"
            className="state-switcher-tab"
            aria-pressed={!isOnlineMode}
            onClick={() => handleSelectPreviewMode("solo")}
          >
            Solo
          </button>
          <button
            type="button"
            className="state-switcher-tab"
            aria-pressed={isOnlineMode}
            onClick={() => handleSelectPreviewMode("online")}
          >
            Online
          </button>
        </div>

        {canToggleTurnSeats && (
          <>
            <span className="preview-bar-sep" aria-hidden="true" />
            <div
              className="turn-switcher"
              role="group"
              aria-label="Active turn preview"
            >
              <span className="preview-bar-label">Active Turn:</span>
              <button
                type="button"
                className="state-switcher-tab"
                aria-pressed={effectiveTurnSeat === "self"}
                onClick={() => setActiveTurnSeat("self")}
              >
                You
              </button>
              <button
                type="button"
                className="state-switcher-tab"
                aria-pressed={effectiveTurnSeat !== "self"}
                onClick={() =>
                  setActiveTurnSeat((prev) =>
                    prev === "self" ? "marcus" : prev,
                  )
                }
              >
                {activePeerSeat ? activePeerSeat.displayName : "Marcus"}
              </button>
            </div>
          </>
        )}
      </div>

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
                  Rolling table history · {modeDisplayLabel(tableMode)}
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
                  ${displayBankroll.toLocaleString()}
                </strong>
              </div>
            </div>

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
                      key={entry.handNumber}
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
                        ${entry.bet.toLocaleString()}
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
                  {decks} Decks ({shoeTotal} cards)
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
                <span className="quick-rules-val">Any 2 cards</span>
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
