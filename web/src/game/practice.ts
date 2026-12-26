import type { PlayingCardData, Rank, Suit } from "../lib/mockData";
import { cardPointValue, evaluateHand } from "./engine";
import {
  getBasicStrategyRecommendation,
  type StrategyRecommendation,
  type StrategyTabId,
} from "./strategy";

export type PracticeAction = "hit" | "stand" | "double" | "split";
export type PracticeCategory = StrategyTabId;

export interface PracticeScenario {
  id: string;
  playerCards: [PlayingCardData, PlayingCardData];
  dealerHoleCard: PlayingCardData;
  dealerUpcard: PlayingCardData;
  category: PracticeCategory;
  canSplit: boolean;
  canDouble: true;
  handLabel: string;
  recommendation: StrategyRecommendation;
}

export interface PracticeCategoryRecord {
  answered: number;
  correct: number;
}

export interface PracticePersistedStats {
  totalAnswered: number;
  totalCorrect: number;
  currentStreak: number;
  bestStreak: number;
  byCategory: Record<PracticeCategory, PracticeCategoryRecord>;
}

export const PRACTICE_STATS_KEY = "blackjack.practiceStats.v1";

const SUITS: readonly Suit[] = ["spades", "hearts", "diamonds", "clubs"];
const TEN_RANKS: readonly Rank[] = ["10", "J", "Q", "K"];
const DEALER_COLUMNS: readonly (Rank | "TEN")[] = [
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "TEN",
  "A",
];

let scenarioCounter = 0;

function pick<T>(items: readonly T[], rng: () => number): T {
  return items[Math.floor(rng() * items.length)];
}

function makeCard(
  rank: Rank,
  rng: () => number,
  prefix: string,
  faceDown = false,
): PlayingCardData {
  scenarioCounter += 1;
  return {
    id: `${prefix}-${scenarioCounter}-${rank}`,
    rank,
    suit: pick(SUITS, rng),
    faceDown,
  };
}

function pickDealerRank(rng: () => number): Rank {
  const col = pick(DEALER_COLUMNS, rng);
  return col === "TEN" ? pick(TEN_RANKS, rng) : col;
}

function pickRankForValue(value: number, rng: () => number): Rank {
  if (value === 11) return "A";
  if (value === 10) return pick(TEN_RANKS, rng);
  return String(value) as Rank;
}

function generatePairCards(
  rng: () => number,
): [PlayingCardData, PlayingCardData] {
  const pairValues = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
  const val = pick(pairValues, rng);
  const r1 = pickRankForValue(val, rng);
  const r2 = pickRankForValue(val, rng);
  return [makeCard(r1, rng, "pr-p1"), makeCard(r2, rng, "pr-p2")];
}

function generateSoftCards(
  rng: () => number,
): [PlayingCardData, PlayingCardData] {
  // Soft 13 (A,2) through Soft 20 (A,9)
  const kickerValues = [2, 3, 4, 5, 6, 7, 8, 9] as const;
  const kicker = pickRankForValue(pick(kickerValues, rng), rng);
  const ace = makeCard("A", rng, "pr-sa");
  const other = makeCard(kicker, rng, "pr-sk");
  return rng() < 0.5 ? [ace, other] : [other, ace];
}

function generateHardCards(
  rng: () => number,
): [PlayingCardData, PlayingCardData] {
  // Weight heavily toward decision-rich hard totals (9..17), with occasional 8 & 18..19
  const trickyTotals = [9, 10, 11, 12, 13, 14, 15, 16, 17] as const;
  const otherTotals = [7, 8, 18, 19] as const;
  const target =
    rng() < 0.82 ? pick(trickyTotals, rng) : pick(otherTotals, rng);

  // Find all non-pair, non-Ace 2-card value combos summing to target
  const combos: [number, number][] = [];
  for (let a = 2; a <= 10; a += 1) {
    const b = target - a;
    if (b >= 2 && b <= 10 && b !== a) {
      combos.push([a, b]);
    }
  }
  const [v1, v2] = pick(combos, rng);
  return [
    makeCard(pickRankForValue(v1, rng), rng, "pr-h1"),
    makeCard(pickRankForValue(v2, rng), rng, "pr-h2"),
  ];
}

export function generatePracticeScenario(
  rng: () => number = Math.random,
): PracticeScenario {
  const roll = rng();
  let playerCards: [PlayingCardData, PlayingCardData];
  let category: PracticeCategory;

  if (roll < 0.28) {
    playerCards = generatePairCards(rng);
    category = "pairs";
  } else if (roll < 0.56) {
    playerCards = generateSoftCards(rng);
    category = "soft";
  } else {
    playerCards = generateHardCards(rng);
    category = "hard";
  }

  const dealerUpcard = makeCard(pickDealerRank(rng), rng, "pr-du", false);
  const dealerHoleCard = makeCard(pickDealerRank(rng), rng, "pr-dh", true);

  const canSplit =
    cardPointValue(playerCards[0].rank) === cardPointValue(playerCards[1].rank);

  const recommendation = getBasicStrategyRecommendation(
    playerCards,
    dealerUpcard,
    { canDouble: true, canSplit },
  )!;

  const ev = evaluateHand(playerCards, false);
  const handLabel = canSplit
    ? playerCards[0].rank === "A"
      ? "Pair of Aces"
      : `Pair of ${cardPointValue(playerCards[0].rank)}s`
    : ev.label;

  return {
    id: `drill-${++scenarioCounter}`,
    playerCards,
    dealerHoleCard,
    dealerUpcard,
    category,
    canSplit,
    canDouble: true,
    handLabel,
    recommendation,
  };
}

export function createEmptyPracticeStats(): PracticePersistedStats {
  return {
    totalAnswered: 0,
    totalCorrect: 0,
    currentStreak: 0,
    bestStreak: 0,
    byCategory: {
      hard: { answered: 0, correct: 0 },
      soft: { answered: 0, correct: 0 },
      pairs: { answered: 0, correct: 0 },
    },
  };
}

export function loadPracticeStats(): PracticePersistedStats {
  const fallback = createEmptyPracticeStats();
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(PRACTICE_STATS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PracticePersistedStats>;
    const safeNum = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    const safeCat = (c?: Partial<PracticeCategoryRecord>) => ({
      answered: safeNum(c?.answered),
      correct: safeNum(c?.correct),
    });
    return {
      totalAnswered: safeNum(parsed.totalAnswered),
      totalCorrect: safeNum(parsed.totalCorrect),
      currentStreak: safeNum(parsed.currentStreak),
      bestStreak: safeNum(parsed.bestStreak),
      byCategory: {
        hard: safeCat(parsed.byCategory?.hard),
        soft: safeCat(parsed.byCategory?.soft),
        pairs: safeCat(parsed.byCategory?.pairs),
      },
    };
  } catch {
    return fallback;
  }
}

export function savePracticeStats(stats: PracticePersistedStats): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PRACTICE_STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage errors
  }
}

export function recordPracticeAnswer(
  prev: PracticePersistedStats,
  correct: boolean,
  category: PracticeCategory,
): PracticePersistedStats {
  const nextStreak = correct ? prev.currentStreak + 1 : 0;
  const cat = prev.byCategory[category];
  return {
    totalAnswered: prev.totalAnswered + 1,
    totalCorrect: prev.totalCorrect + (correct ? 1 : 0),
    currentStreak: nextStreak,
    bestStreak: Math.max(prev.bestStreak, nextStreak),
    byCategory: {
      ...prev.byCategory,
      [category]: {
        answered: cat.answered + 1,
        correct: cat.correct + (correct ? 1 : 0),
      },
    },
  };
}

export interface StreakBarModel {
  windowStart: number;
  windowEnd: number;
  fillPercent: number;
  milestones: Array<{
    value: number;
    positionPercent: number;
    reached: boolean;
  }>;
}

/**
 * Computes the green milestone progress bar model in 10-streak increments
 * (50-streak window: 10, 20, 30, 40, 50 -> then 60, 70, 80, 90, 100, etc.).
 */
export function getStreakBarModel(streak: number): StreakBarModel {
  const safeStreak = Math.max(0, Math.floor(streak));
  const step = 10;
  const span = 50;
  const windowStart =
    safeStreak > span ? Math.floor((safeStreak - 1) / span) * span : 0;
  const windowEnd = windowStart + span;
  const fillPercent = Math.max(
    0,
    Math.min(100, ((safeStreak - windowStart) / span) * 100),
  );

  const milestones = Array.from({ length: 5 }, (_, idx) => {
    const value = windowStart + (idx + 1) * step;
    return {
      value,
      positionPercent: ((idx + 1) / 5) * 100,
      reached: safeStreak >= value,
    };
  });

  return { windowStart, windowEnd, fillPercent, milestones };
}

export function formatPracticeAction(action: PracticeAction): string {
  switch (action) {
    case "hit":
      return "Hit";
    case "stand":
      return "Stand";
    case "double":
      return "Double Down";
    case "split":
      return "Split";
  }
}
