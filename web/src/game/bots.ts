import {
  canDoubleHand,
  canSplitHand,
  cardPointValue,
  evaluateHand,
  floorToMinBet,
  MIN_BET,
} from "./engine";
import { dealerRankToUpcardKey, getBasicStrategyRecommendation } from "./strategy";
import type { PlayingCardData, Rank, TableSeat } from "./types";

export interface BotProfile {
  id: string;
  name: string;
  displayName: string;
  iconKey: string;
  startingBankroll: number;
  baseUnit: number;
  botStyle: "steady" | "bold" | "cautious";
}

export const ONLINE_BOT_PROFILES: readonly BotProfile[] = [
  {
    id: "claire",
    name: "claire",
    displayName: "Claire",
    iconKey: "robot",
    startingBankroll: 980,
    baseUnit: 25,
    botStyle: "steady",
  },
  {
    id: "marcus",
    name: "marcus",
    displayName: "Marcus",
    iconKey: "robot",
    startingBankroll: 1420,
    baseUnit: 100,
    botStyle: "bold",
  },
  {
    id: "luna",
    name: "luna",
    displayName: "Luna",
    iconKey: "robot",
    startingBankroll: 2150,
    baseUnit: 50,
    botStyle: "steady",
  },
  {
    id: "theo",
    name: "theo",
    displayName: "Theo",
    iconKey: "robot",
    startingBankroll: 740,
    baseUnit: 25,
    botStyle: "cautious",
  },
  {
    id: "nora",
    name: "nora",
    displayName: "Nora",
    iconKey: "robot",
    startingBankroll: 1680,
    baseUnit: 50,
    botStyle: "steady",
  },
];

export function createDefaultBotSeats(): TableSeat[] {
  return ONLINE_BOT_PROFILES.map((profile) => ({
    id: profile.id,
    name: profile.name,
    displayName: profile.displayName,
    iconKey: profile.iconKey,
    isBot: true,
    bankroll: profile.startingBankroll,
    bet: 0,
    lastBet: profile.baseUnit,
    betLocked: false,
    insuranceBet: 0,
    insuranceDecided: false,
    hands: [],
    activeHandIndex: 0,
    history: [],
    botStyle: profile.botStyle,
  }));
}

/**
 * Standard Hi-Lo card counting tag (Harvey Dubner / Stanford Wong / Don Schlesinger):
 * Low cards (2–6) = +1, Neutral (7–9) = 0, High cards (10–A) = -1.
 */
export function hiLoCardValue(rank: Rank): number {
  if (
    rank === "2" ||
    rank === "3" ||
    rank === "4" ||
    rank === "5" ||
    rank === "6"
  ) {
    return 1;
  }
  if (
    rank === "10" ||
    rank === "J" ||
    rank === "Q" ||
    rank === "K" ||
    rank === "A"
  ) {
    return -1;
  }
  return 0;
}

/**
 * Fair, zero-peeking Hi-Lo True Count of all *visible* cards already dealt/discarded.
 * Because every balanced 52-card deck has Hi-Lo sum 0, the sum of all visible seen cards
 * equals -(sum(undealt shoe) + sum(dealer face-down hole card)).
 */
export function computeHiLoTrueCount(
  shoe: readonly PlayingCardData[],
  hiddenDealerCards: readonly PlayingCardData[] = [],
): number {
  let unseenSum = 0;
  for (const card of shoe) {
    unseenSum += hiLoCardValue(card.rank);
  }
  for (const card of hiddenDealerCards) {
    if (card.faceDown) {
      unseenSum += hiLoCardValue(card.rank);
    }
  }
  const runningCount = unseenSum === 0 ? 0 : -unseenSum;
  const unseenCount = shoe.length + hiddenDealerCards.filter((c) => c.faceDown).length;
  const decksRemaining = Math.max(0.5, unseenCount / 52);
  return runningCount === 0 ? 0 : runningCount / decksRemaining;
}

export function chooseBotWager(
  seat: TableSeat,
  rng: () => number = Math.random,
  trueCount = 0,
): number {
  const bankroll = seat.bankroll;
  if (bankroll < MIN_BET) return 0;

  const profile = ONLINE_BOT_PROFILES.find((p) => p.id === seat.id);
  const unit = profile?.baseUnit ?? 25;
  const roll = rng();

  let multiplier = 1;
  if (seat.botStyle === "bold") {
    // Advantage-play Hi-Lo bet spread (1–4 units proportional to positive True Count)
    if (trueCount >= 4) multiplier = 4;
    else if (trueCount >= 3) multiplier = 3;
    else if (trueCount >= 2) multiplier = 2;
    else if (trueCount >= 1) multiplier = 1.5;
    else multiplier = roll < 0.15 ? 1.5 : 1;
  } else if (seat.botStyle === "cautious") {
    multiplier = trueCount >= 3 ? 1.5 : roll < 0.3 ? 0.5 : 1;
  } else {
    multiplier = trueCount >= 2 ? 2 : roll < 0.15 ? 1.5 : 1;
  }

  const bankrollCapPct =
    seat.botStyle === "bold" ? 0.16 : seat.botStyle === "cautious" ? 0.08 : 0.12;
  const maxSafeBet = Math.max(MIN_BET, floorToMinBet(bankroll * bankrollCapPct));
  const raw = Math.max(MIN_BET, Math.round((unit * multiplier) / 5) * 5);
  return Math.min(raw, maxSafeBet, floorToMinBet(bankroll));
}

/**
 * Don Schlesinger's Illustrious 18 (6-Deck H17 DAS) count-based strategy deviations.
 * Only invoked for advantage-play ("bold") bots when a valid index threshold is crossed.
 */
function getIllustrious18Deviation(
  cards: readonly PlayingCardData[],
  dealerUpcard: PlayingCardData,
  trueCount: number,
  options: { allowDouble: boolean; allowSplit: boolean; bankroll: number; wager: number },
): "hit" | "stand" | "double" | "split" | null {
  const ev = evaluateHand(cards, false);
  const upKey = dealerRankToUpcardKey(dealerUpcard.rank);

  // Pair of 10s vs 5 / 6 at very high true count (Illustrious 18 #2 & #3)
  if (
    options.allowSplit &&
    cards.length === 2 &&
    cardPointValue(cards[0].rank) === 10 &&
    cardPointValue(cards[1].rank) === 10 &&
    options.bankroll >= options.wager * 4
  ) {
    if (upKey === "5" && trueCount >= 5) return "split";
    if (upKey === "6" && trueCount >= 4) return "split";
  }

  if (ev.soft) return null;

  // Hard 16 vs 10 (Illustrious 18 #1: Stand at TC >= 0)
  if (ev.total === 16 && upKey === "10") return trueCount >= 0 ? "stand" : "hit";
  // Hard 15 vs 10 (#4: Stand at TC >= +4)
  if (ev.total === 15 && upKey === "10" && trueCount >= 4) return "stand";
  // Hard 10 vs 10 (#5: Double at TC >= +4)
  if (ev.total === 10 && upKey === "10" && options.allowDouble && trueCount >= 4) {
    return "double";
  }
  // Hard 12 vs 3 (#6: Stand at TC >= +2)
  if (ev.total === 12 && upKey === "3" && trueCount >= 2) return "stand";
  // Hard 12 vs 2 (#7: Stand at TC >= +3)
  if (ev.total === 12 && upKey === "2" && trueCount >= 3) return "stand";
  // Hard 10 vs A (#9: Double at TC >= +4)
  if (ev.total === 10 && upKey === "A" && options.allowDouble && trueCount >= 4) {
    return "double";
  }
  // Hard 9 vs 2 (#10: Double at TC >= +1)
  if (ev.total === 9 && upKey === "2" && options.allowDouble && trueCount >= 1) {
    return "double";
  }
  // Hard 9 vs 7 (#11: Double at TC >= +3)
  if (ev.total === 9 && upKey === "7" && options.allowDouble && trueCount >= 3) {
    return "double";
  }
  // Hard 16 vs 9 (#12: Stand at TC >= +5)
  if (ev.total === 16 && upKey === "9" && trueCount >= 5) return "stand";
  // Hard 13 vs 2 (#13: Hit at TC <= -1)
  if (ev.total === 13 && upKey === "2" && trueCount <= -1) return "hit";
  // Hard 12 vs 4 (#14: Hit at TC < 0)
  if (ev.total === 12 && upKey === "4" && trueCount < 0) return "hit";
  // Hard 12 vs 5 (#15: Hit at TC <= -2)
  if (ev.total === 12 && upKey === "5" && trueCount <= -2) return "hit";
  // Hard 12 vs 6 (#16: Hit at TC <= -1)
  if (ev.total === 12 && upKey === "6" && trueCount <= -1) return "hit";
  // Hard 13 vs 3 (#17: Hit at TC <= -2)
  if (ev.total === 13 && upKey === "3" && trueCount <= -2) return "hit";

  return null;
}

/**
 * Wizard of Odds 6-Deck H17 DAS Basic Strategy + Illustrious 18 (Hi-Lo) Bot Decision Engine.
 * Enforces strict legality and sanity invariants (never hits Hard 17+, never stands on Hard <= 11).
 */
export function chooseBotAction(
  seat: TableSeat,
  dealerUpcard: PlayingCardData | undefined,
  rng: () => number = Math.random,
  options?: { trueCount?: number },
): "hit" | "stand" | "double" | "split" {
  const hand = seat.hands[seat.activeHandIndex];
  if (!hand) return "stand";

  const ev = evaluateHand(hand.cards, hand.isSplit);
  if (ev.total >= 21) return "stand";

  const allowDouble = canDoubleHand(seat, hand);
  const allowSplit = canSplitHand(seat, hand);
  const trueCount = options?.trueCount ?? 0;

  let chosen: "hit" | "stand" | "double" | "split" | null = null;

  // Advantage-play ("bold") bots apply Illustrious 18 Hi-Lo deviations
  if (seat.botStyle === "bold" && dealerUpcard) {
    chosen = getIllustrious18Deviation(hand.cards, dealerUpcard, trueCount, {
      allowDouble,
      allowSplit,
      bankroll: seat.bankroll,
      wager: hand.wager,
    });
  }

  if (!chosen) {
    const rec = getBasicStrategyRecommendation(hand.cards, dealerUpcard, {
      canDouble: allowDouble,
      canSplit: allowSplit,
    });
    chosen = rec?.action ?? (ev.total >= 17 ? "stand" : "hit");
  }

  // Cautious bots occasionally preserve bankroll on borderline soft doubles (A,7 / A,8)
  if (
    seat.botStyle === "cautious" &&
    chosen === "double" &&
    ev.soft &&
    ev.total >= 18 &&
    rng() < 0.25
  ) {
    chosen = "stand";
  }

  // Strict legality & sanity invariants (never make an illegal or absurd play)
  if (chosen === "split" && !allowSplit) {
    chosen = ev.soft ? (ev.total >= 18 ? "stand" : "hit") : ev.total >= 17 ? "stand" : "hit";
  }
  if (chosen === "double" && !allowDouble) {
    chosen = ev.soft && ev.total >= 18 ? "stand" : "hit";
  }
  if (!ev.soft && ev.total >= 17 && chosen === "hit") {
    chosen = "stand";
  }
  if (!ev.soft && ev.total <= 11 && chosen === "stand") {
    chosen = "hit";
  }

  return chosen;
}
