import type { PlayingCardData, Rank } from "../lib/mockData";
import { cardPointValue, evaluateHand } from "./engine";

export type StrategyTabId = "hard" | "soft" | "pairs";
export type StratCode = "H" | "S" | "D" | "P";

export interface StrategyRow {
  hand: string;
  moves: readonly StratCode[];
}

export const DEALER_UPCARDS = [
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "A",
] as const;

export type DealerUpcardKey = (typeof DEALER_UPCARDS)[number];

// Accurate 6-Deck H17 (Dealer Hits Soft 17) Basic Strategy
export const HARD_STRATEGY: readonly StrategyRow[] = [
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

export const SOFT_STRATEGY: readonly StrategyRow[] = [
  { hand: "A,9", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "A,8", moves: ["S", "S", "S", "S", "D", "S", "S", "S", "S", "S"] },
  { hand: "A,7", moves: ["D", "D", "D", "D", "D", "S", "S", "H", "H", "H"] },
  { hand: "A,6", moves: ["H", "D", "D", "D", "D", "H", "H", "H", "H", "H"] },
  { hand: "A,4–A,5", moves: ["H", "H", "D", "D", "D", "H", "H", "H", "H", "H"] },
  { hand: "A,2–A,3", moves: ["H", "H", "H", "D", "D", "H", "H", "H", "H", "H"] },
];

export const PAIR_STRATEGY: readonly StrategyRow[] = [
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

export interface StrategyRecommendation {
  action: "hit" | "stand" | "double" | "split";
  code: StratCode;
  tab: StrategyTabId;
  rowHand: string;
  dealerKey: DealerUpcardKey;
  dealerIndex: number;
  tip: string;
}

export function dealerRankToUpcardKey(rank: Rank): DealerUpcardKey {
  if (rank === "A") return "A";
  if (rank === "J" || rank === "Q" || rank === "K" || rank === "10") return "10";
  return rank;
}

function actionLabel(action: "hit" | "stand" | "double" | "split"): string {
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

function resolveMove(
  code: StratCode,
  canDouble: boolean,
  canSplit: boolean,
  fallbackStandOnNoDouble: boolean,
): "hit" | "stand" | "double" | "split" {
  if (code === "P") return canSplit ? "split" : "hit";
  if (code === "D") {
    if (canDouble) return "double";
    return fallbackStandOnNoDouble ? "stand" : "hit";
  }
  return code === "S" ? "stand" : "hit";
}

export function getBasicStrategyRecommendation(
  cards: readonly PlayingCardData[],
  dealerUpcard: PlayingCardData | undefined,
  options: { canDouble: boolean; canSplit: boolean },
): StrategyRecommendation | null {
  if (!dealerUpcard || cards.length < 2) return null;

  const dealerKey = dealerRankToUpcardKey(dealerUpcard.rank);
  const dealerIndex = DEALER_UPCARDS.indexOf(dealerKey);
  if (dealerIndex < 0) return null;

  const evalResult = evaluateHand(cards, false);
  if (evalResult.total >= 21) {
    return {
      action: "stand",
      code: "S",
      tab: "hard",
      rowHand: "18+",
      dealerKey,
      dealerIndex,
      tip: "Basic Strategy (6-Deck · Dealer Hits Soft 17): Stand pat on 21.",
    };
  }

  // 1. Check Pairs first if splittable (2 cards of equal point value)
  if (
    options.canSplit &&
    cards.length === 2 &&
    cardPointValue(cards[0].rank) === cardPointValue(cards[1].rank)
  ) {
    const val = cardPointValue(cards[0].rank);
    let pairRowHand: string | null = null;
    if (val === 11) pairRowHand = "A,A";
    else if (val === 10) pairRowHand = "10,10";
    else if (val === 9) pairRowHand = "9,9";
    else if (val === 8) pairRowHand = "8,8";
    else if (val === 7) pairRowHand = "7,7";
    else if (val === 6) pairRowHand = "6,6";
    else if (val === 5) pairRowHand = "5,5";
    else if (val === 4) pairRowHand = "4,4";
    else if (val === 2 || val === 3) pairRowHand = "2,2–3,3";

    if (pairRowHand) {
      const row = PAIR_STRATEGY.find((r) => r.hand === pairRowHand)!;
      const code = row.moves[dealerIndex];
      const action = resolveMove(code, options.canDouble, true, false);
      const pairLabel =
        val === 11 ? "Aces" : val === 10 ? "10-value pair" : `pair of ${val}s`;
      return {
        action,
        code,
        tab: "pairs",
        rowHand: pairRowHand,
        dealerKey,
        dealerIndex,
        tip: `Basic Strategy (6-Deck · Dealer Hits Soft 17): ${actionLabel(action)} ${pairLabel} against a dealer ${dealerKey}.`,
      };
    }
  }

  // 2. Check Soft Totals (including Soft 12 = A,A when unable to split)
  if (evalResult.soft && evalResult.total === 12) {
    return {
      action: "hit",
      code: "H",
      tab: "soft",
      rowHand: "A,2–A,3",
      dealerKey,
      dealerIndex,
      tip: `Basic Strategy (6-Deck · Dealer Hits Soft 17): Hit Soft 12 (A,A) against a dealer ${dealerKey} when splitting is unavailable.`,
    };
  }

  if (evalResult.soft && evalResult.total >= 13 && evalResult.total <= 20) {
    let softRowHand: string;
    let standIfNoDouble = false;
    if (evalResult.total >= 20) {
      softRowHand = "A,9";
      standIfNoDouble = true;
    } else if (evalResult.total === 19) {
      softRowHand = "A,8";
      standIfNoDouble = true;
    } else if (evalResult.total === 18) {
      softRowHand = "A,7";
      standIfNoDouble = true;
    } else if (evalResult.total === 17) {
      softRowHand = "A,6";
    } else if (evalResult.total >= 15) {
      softRowHand = "A,4–A,5";
    } else {
      softRowHand = "A,2–A,3";
    }

    const row = SOFT_STRATEGY.find((r) => r.hand === softRowHand)!;
    const code = row.moves[dealerIndex];
    const action = resolveMove(
      code,
      options.canDouble,
      false,
      standIfNoDouble,
    );
    return {
      action,
      code,
      tab: "soft",
      rowHand: softRowHand,
      dealerKey,
      dealerIndex,
      tip: `Basic Strategy (6-Deck · Dealer Hits Soft 17): ${actionLabel(action)} Soft ${evalResult.total} against a dealer ${dealerKey}.`,
    };
  }

  // 3. Hard Totals
  let hardRowHand: string;
  if (evalResult.total >= 18) hardRowHand = "18+";
  else if (evalResult.total === 17) hardRowHand = "17";
  else if (evalResult.total === 16) hardRowHand = "16";
  else if (evalResult.total === 15) hardRowHand = "15";
  else if (evalResult.total >= 13) hardRowHand = "13–14";
  else if (evalResult.total === 12) hardRowHand = "12";
  else if (evalResult.total === 11) hardRowHand = "11";
  else if (evalResult.total === 10) hardRowHand = "10";
  else if (evalResult.total === 9) hardRowHand = "9";
  else hardRowHand = "8 or less";

  const row = HARD_STRATEGY.find((r) => r.hand === hardRowHand)!;
  const code = row.moves[dealerIndex];
  const action = resolveMove(code, options.canDouble, false, false);
  return {
    action,
    code,
    tab: "hard",
    rowHand: hardRowHand,
    dealerKey,
    dealerIndex,
    tip: `Basic Strategy (6-Deck · Dealer Hits Soft 17): ${actionLabel(action)} hard ${evalResult.total} against a dealer ${dealerKey}.`,
  };
}
