import type {
  DealerState,
  HandEvaluation,
  HandOutcome,
  PastBetEntry,
  PlayerHand,
  PlayingCardData,
  Rank,
  Suit,
  TableEvent,
  TableMode,
  TableSeat,
  TableState,
} from "./types";

export const DEFAULT_DECKS = 6;
export const CARDS_PER_DECK = 52;
export const DEFAULT_SHOE_TOTAL = DEFAULT_DECKS * CARDS_PER_DECK; // 312
export const DEFAULT_CUT_CARD_REMAINING = Math.round(DEFAULT_SHOE_TOTAL * 0.22); // 69 cards (matches 22% visual cut mark)
export const MIN_BET = 5;
export const MAX_SPLIT_HANDS = 3;
export const CHIP_DENOMINATIONS = [5, 25, 100, 500] as const;

const SUITS: readonly Suit[] = ["spades", "hearts", "diamonds", "clubs"];
const RANKS: readonly Rank[] = [
  "A",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "J",
  "Q",
  "K",
];

const SUIT_SYMBOLS: Record<Suit, string> = {
  spades: "♠",
  hearts: "♥",
  diamonds: "♦",
  clubs: "♣",
};

let eventCounter = 0;

export function nextEventId(prefix = "evt"): string {
  eventCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${eventCounter}`;
}

export function cardPointValue(rank: Rank): number {
  if (rank === "A") return 11;
  if (rank === "K" || rank === "Q" || rank === "J" || rank === "10") return 10;
  return Number(rank);
}

export function formatCardShort(card: PlayingCardData): string {
  return `${card.rank}${SUIT_SYMBOLS[card.suit]}`;
}

export function formatCurrency(amount: number): string {
  const abs = Math.abs(amount);
  const hasCents = Math.abs(abs - Math.round(abs)) > 0.001;
  const formatted = abs.toLocaleString(undefined, {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  });
  return amount < 0 ? `−$${formatted}` : `$${formatted}`;
}

export function floorToMinBet(amount: number): number {
  if (!Number.isFinite(amount) || amount < MIN_BET) return 0;
  return Math.floor(amount / MIN_BET) * MIN_BET;
}

export function formatSignedCurrency(amount: number): string {
  if (amount > 0) return `+${formatCurrency(amount)}`;
  if (amount < 0) return formatCurrency(amount);
  return "$0";
}

export function createShoe(
  decks = DEFAULT_DECKS,
  shoeNumber = 1,
  rng: () => number = Math.random,
): PlayingCardData[] {
  const cards: PlayingCardData[] = [];
  let idx = 0;
  for (let d = 0; d < decks; d += 1) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        idx += 1;
        cards.push({
          id: `s${shoeNumber}-d${d}-${idx}-${rank}-${suit}`,
          rank,
          suit,
        });
      }
    }
  }
  // Fisher-Yates shuffle
  for (let i = cards.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

export function evaluateHand(
  cards: readonly PlayingCardData[],
  isSplit = false,
): HandEvaluation {
  let total = 0;
  let acesAsEleven = 0;

  for (const card of cards) {
    if (card.rank === "A") {
      total += 11;
      acesAsEleven += 1;
    } else {
      total += cardPointValue(card.rank);
    }
  }

  while (total > 21 && acesAsEleven > 0) {
    total -= 10;
    acesAsEleven -= 1;
  }

  const soft = acesAsEleven > 0 && total <= 21;
  const isBust = total > 21;
  const isBlackjack = !isSplit && cards.length === 2 && total === 21;

  let label: string;
  if (isBlackjack) {
    label = "21!";
  } else if (isBust) {
    label = `Bust (${total})`;
  } else if (total === 21) {
    label = "21";
  } else if (soft) {
    label = `Soft ${total}`;
  } else {
    label = String(total);
  }

  return { total, soft, isBlackjack, isBust, label };
}

export function getDealerUpcard(
  dealer: DealerState,
): PlayingCardData | undefined {
  if (dealer.cards.length === 0) return undefined;
  if (dealer.cards.length >= 2) return dealer.cards[1];
  return dealer.cards[0].faceDown ? undefined : dealer.cards[0];
}

export function evaluateDealerVisible(dealer: DealerState): {
  label: string;
  eval: HandEvaluation | null;
} {
  if (dealer.cards.length === 0) return { label: "", eval: null };
  if (!dealer.holeRevealed) {
    const upcard = getDealerUpcard(dealer);
    if (!upcard) return { label: "", eval: null };
    const upLabel = upcard.rank === "A" ? "A" : String(cardPointValue(upcard.rank));
    return { label: `Showing ${upLabel}`, eval: null };
  }
  const ev = evaluateHand(dealer.cards, false);
  return {
    label: ev.isBlackjack
      ? "Blackjack!"
      : ev.isBust
        ? `Bust (${ev.total})`
        : ev.soft && ev.total < 21
          ? `Soft ${ev.total}`
          : String(ev.total),
    eval: ev,
  };
}

/** Dealer H17 rule: hits on 16 or less AND hits on Soft 17; stands on Hard 17+. */
export function dealerShouldHit(cards: readonly PlayingCardData[]): boolean {
  const ev = evaluateHand(cards, false);
  if (ev.isBust) return false;
  if (ev.total < 17) return true;
  if (ev.total === 17 && ev.soft) return true;
  return false;
}

export function canDoubleHand(seat: TableSeat, hand: PlayerHand): boolean {
  if (hand.status !== "active") return false;
  if (hand.cards.length !== 2) return false;
  if (seat.bankroll < hand.wager) return false;
  return true;
}

export function canSplitHand(seat: TableSeat, hand: PlayerHand): boolean {
  if (hand.status !== "active") return false;
  if (hand.cards.length !== 2) return false;
  if (seat.hands.length >= MAX_SPLIT_HANDS) return false;
  if (seat.bankroll < hand.wager) return false;
  return (
    cardPointValue(hand.cards[0].rank) === cardPointValue(hand.cards[1].rank)
  );
}

export function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function insuranceCostForWager(wager: number): number {
  return roundMoney(wager / 2);
}

export function canTakeInsurance(seat: TableSeat, state: TableState): boolean {
  if (state.phase !== "insurance") return false;
  if (seat.insuranceDecided || seat.hands.length === 0) return false;
  const maxInsurance = insuranceCostForWager(seat.hands[0].wager);
  return maxInsurance >= 1 && seat.bankroll >= maxInsurance;
}

export function drawFromShoe(
  state: TableState,
  rng: () => number = Math.random,
): { card: PlayingCardData; shoe: PlayingCardData[]; shoeNumber: number; needsShuffle: boolean } {
  let shoe = state.shoe;
  let shoeNumber = state.shoeNumber;
  if (shoe.length === 0) {
    shoeNumber += 1;
    shoe = createShoe(state.decks, shoeNumber, rng);
  }
  const [card, ...rest] = shoe;
  const needsShuffle = state.needsShuffle || rest.length <= state.cutCardRemaining;
  return { card, shoe: rest, shoeNumber, needsShuffle };
}

export function settleHandAgainstDealer(
  hand: PlayerHand,
  dealerEval: HandEvaluation,
): { outcome: HandOutcome; payout: number; net: number } {
  const playerEval = evaluateHand(hand.cards, hand.isSplit);

  if (playerEval.isBust) {
    return { outcome: "bust", payout: 0, net: -hand.wager };
  }

  if (playerEval.isBlackjack && !dealerEval.isBlackjack) {
    const winAmount = Math.round(hand.wager * 1.5 * 100) / 100;
    return {
      outcome: "blackjack",
      payout: hand.wager + winAmount,
      net: winAmount,
    };
  }

  if (dealerEval.isBlackjack && !playerEval.isBlackjack) {
    return { outcome: "loss", payout: 0, net: -hand.wager };
  }

  if (playerEval.isBlackjack && dealerEval.isBlackjack) {
    return { outcome: "push", payout: hand.wager, net: 0 };
  }

  if (dealerEval.isBust || playerEval.total > dealerEval.total) {
    return { outcome: "win", payout: hand.wager * 2, net: hand.wager };
  }

  if (playerEval.total === dealerEval.total) {
    return { outcome: "push", payout: hand.wager, net: 0 };
  }

  return { outcome: "loss", payout: 0, net: -hand.wager };
}

export function createInitialTableState(options: {
  id: string;
  mode: TableMode;
  roomCode: string | null;
  seats: TableSeat[];
  decks?: number;
  rng?: () => number;
}): TableState {
  const decks = options.decks ?? DEFAULT_DECKS;
  const shoeTotal = decks * CARDS_PER_DECK;
  const cutCardRemaining = Math.round(shoeTotal * 0.22);
  const shoe = createShoe(decks, 1, options.rng);

  return {
    id: options.id,
    mode: options.mode,
    roomCode: options.roomCode,
    revision: 1,
    phase: "betting",
    decks,
    shoe,
    shoeTotal,
    shoeNumber: 1,
    cutCardRemaining,
    needsShuffle: false,
    roundNumber: 0,
    dealer: {
      cards: [],
      holeRevealed: false,
    },
    seats: options.seats,
    activeSeatIndex: 0,
    dealingStep: 0,
    dealQueue: [],
    history: [],
    strategyStats: {
      decisions: 0,
      optimal: 0,
      currentStreak: 0,
      bestStreak: 0,
      lastFeedback: null,
    },
    statusMessage: "Place your wager to begin",
    lastEvent: null,
  };
}

/** Start dealing a round once active seats have placed wagers. */
export function beginDealRound(
  state: TableState,
  rng: () => number = Math.random,
): TableState {
  const bettingSeats = state.seats.filter((s) => s.bet > 0);
  if (bettingSeats.length === 0) return state;

  let shoe = state.shoe;
  let shoeNumber = state.shoeNumber;
  let needsShuffle = state.needsShuffle;
  let shuffleEvent: TableEvent | null = null;

  if (needsShuffle || shoe.length < Math.max(24, bettingSeats.length * 6 + 6)) {
    shoeNumber += 1;
    shoe = createShoe(state.decks, shoeNumber, rng);
    needsShuffle = false;
    shuffleEvent = {
      id: nextEventId("shuffle"),
      kind: "shuffle",
      label: `Fresh ${state.decks}-deck shoe shuffled`,
      timestamp: Date.now(),
    };
  }

  const nextRoundNumber = state.roundNumber + 1;

  // Deduct wagers into opening hands (only seats with at least MIN_BET participate)
  const seats: TableSeat[] = state.seats.map((seat) => {
    const wager = floorToMinBet(Math.min(seat.bet, seat.bankroll));
    if (wager < MIN_BET) {
      return {
        ...seat,
        bet: 0,
        betLocked: false,
        insuranceBet: 0,
        insuranceDecided: true,
        hands: [],
        activeHandIndex: 0,
      };
    }
    return {
      ...seat,
      bankroll: Math.round((seat.bankroll - wager) * 100) / 100,
      bet: wager,
      lastBet: wager,
      betLocked: true,
      insuranceBet: 0,
      insuranceDecided: false,
      hands: [
        {
          id: `r${nextRoundNumber}-${seat.id}-h1`,
          cards: [],
          wager,
          status: "active",
          isSplit: false,
          isDoubled: false,
        },
      ],
      activeHandIndex: 0,
    };
  });

  // Round-robin deal order: pass 1 to every active seat + dealer (face-down hole card),
  // pass 2 to every active seat + dealer (face-up upcard on top)
  const dealQueue: TableState["dealQueue"] = [];
  for (let pass = 0; pass < 2; pass += 1) {
    for (const seat of seats) {
      if (seat.hands.length > 0) {
        dealQueue.push({ target: "seat", seatId: seat.id });
      }
    }
    dealQueue.push({ target: "dealer", faceDown: pass === 0 });
  }

  return {
    ...state,
    revision: state.revision + 1,
    phase: "dealing",
    shoe,
    shoeNumber,
    needsShuffle,
    roundNumber: nextRoundNumber,
    dealer: { cards: [], holeRevealed: false },
    seats,
    activeSeatIndex: 0,
    dealingStep: 0,
    dealQueue,
    statusMessage: shuffleEvent
      ? `Shuffling fresh ${state.decks}-deck shoe…`
      : "Dealing cards…",
    lastEvent: shuffleEvent,
  };
}

/** Deal one card from the dealQueue during the dealing phase. */
export function advanceDealStep(
  state: TableState,
  rng: () => number = Math.random,
): TableState {
  if (state.phase !== "dealing") return state;

  const step = state.dealQueue[state.dealingStep];
  if (!step) {
    return finishInitialDeal(state);
  }

  const drawn = drawFromShoe(state, rng);
  let dealer = state.dealer;
  let seats = state.seats;
  let event: TableEvent;

  if (step.target === "dealer") {
    const dealtCard: PlayingCardData = step.faceDown
      ? { ...drawn.card, faceDown: true }
      : { ...drawn.card, faceDown: false };
    dealer = {
      ...dealer,
      cards: [...dealer.cards, dealtCard],
    };
    event = {
      id: nextEventId("deal"),
      kind: "deal_card",
      seatId: "dealer",
      cardId: dealtCard.id,
      card: dealtCard,
      faceDown: Boolean(step.faceDown),
      timestamp: Date.now(),
    };
  } else {
    let targetHandId: string | undefined;
    seats = seats.map((seat) => {
      if (seat.id !== step.seatId || seat.hands.length === 0) return seat;
      const hand = seat.hands[0];
      targetHandId = hand.id;
      const nextCards = [...hand.cards, drawn.card];
      return {
        ...seat,
        hands: [{ ...hand, cards: nextCards }],
      };
    });
    event = {
      id: nextEventId("deal"),
      kind: "deal_card",
      seatId: step.seatId,
      handId: targetHandId,
      cardId: drawn.card.id,
      card: drawn.card,
      faceDown: false,
      timestamp: Date.now(),
    };
  }

  const nextStepIndex = state.dealingStep + 1;
  return {
    ...state,
    revision: state.revision + 1,
    shoe: drawn.shoe,
    shoeNumber: drawn.shoeNumber,
    needsShuffle: drawn.needsShuffle,
    dealer,
    seats,
    dealingStep: nextStepIndex,
    lastEvent: event,
  };
}

/** Finalize opening deal: mark natural Blackjacks, offer Insurance on Dealer Ace, or peek/start turns. */
export function finishInitialDeal(state: TableState): TableState {
  // Mark natural 21s on seated hands
  const seats = state.seats.map((seat) => {
    if (seat.hands.length === 0) return seat;
    const hand = seat.hands[0];
    const ev = evaluateHand(hand.cards, false);
    if (ev.isBlackjack) {
      return {
        ...seat,
        hands: [{ ...hand, status: "blackjack" as const }],
      };
    }
    return seat;
  });

  const dealerUpcard = getDealerUpcard(state.dealer);
  const dealerEval = evaluateHand(state.dealer.cards, false);

  // Offer Insurance when dealer shows an Ace (for any human seat that can afford it)
  if (dealerUpcard?.rank === "A") {
    const anyHumanCanInsure = seats.some(
      (s) =>
        !s.isBot &&
        s.hands.length > 0 &&
        insuranceCostForWager(s.hands[0].wager) >= 1 &&
        s.bankroll >= insuranceCostForWager(s.hands[0].wager),
    );
    if (anyHumanCanInsure) {
      return {
        ...state,
        revision: state.revision + 1,
        phase: "insurance",
        seats: seats.map((s) => {
          const canInsure =
            !s.isBot &&
            s.hands.length > 0 &&
            insuranceCostForWager(s.hands[0].wager) >= 1 &&
            s.bankroll >= insuranceCostForWager(s.hands[0].wager);
          return canInsure ? s : { ...s, insuranceDecided: true };
        }),
        statusMessage: "Dealer shows Ace — Insurance pays 2:1",
      };
    }
  }

  return resolveDealerPeekOrBeginTurns({
    ...state,
    seats,
  }, dealerEval.isBlackjack);
}

export function resolveInsuranceDecision(
  state: TableState,
  seatId: string,
  take: boolean,
): TableState {
  if (state.phase !== "insurance") return state;

  let changed = false;
  let placed = false;
  const seats = state.seats.map((seat) => {
    if (seat.id !== seatId || seat.insuranceDecided || seat.hands.length === 0) {
      return seat;
    }
    changed = true;
    const maxIns = insuranceCostForWager(seat.hands[0].wager);
    if (take && maxIns >= 1 && seat.bankroll >= maxIns) {
      placed = true;
      return {
        ...seat,
        bankroll: roundMoney(seat.bankroll - maxIns),
        insuranceBet: maxIns,
        insuranceDecided: true,
      };
    }
    return {
      ...seat,
      insuranceBet: 0,
      insuranceDecided: true,
    };
  });

  if (!changed) return state;

  const allDecided = seats.every(
    (s) => s.hands.length === 0 || s.insuranceDecided,
  );
  const next: TableState = {
    ...state,
    revision: state.revision + 1,
    seats,
    lastEvent: {
      id: nextEventId("ins"),
      kind: "insurance",
      seatId,
      label: placed ? "Insurance placed" : "Insurance declined",
      timestamp: Date.now(),
    },
  };

  if (!allDecided) return next;

  const dealerEval = evaluateHand(next.dealer.cards, false);
  return resolveDealerPeekOrBeginTurns(next, dealerEval.isBlackjack);
}

function resolveDealerPeekOrBeginTurns(
  state: TableState,
  dealerHasBlackjack: boolean,
): TableState {
  // Settle insurance bets immediately upon peek
  let seats = state.seats.map((seat) => {
    if (seat.insuranceBet <= 0) return seat;
    if (dealerHasBlackjack) {
      // Insurance pays 2:1 (returns 3x insurance bet: original + 2x win)
      return {
        ...seat,
        bankroll:
          Math.round((seat.bankroll + seat.insuranceBet * 3) * 100) / 100,
      };
    }
    return seat;
  });

  // If dealer has natural Blackjack, transition through dealer_turn so the hole card
  // performs its 3D flip animation before settling all hands.
  if (dealerHasBlackjack) {
    return {
      ...state,
      revision: state.revision + 1,
      phase: "dealer_turn",
      seats,
      statusMessage: "Dealer reveals Blackjack…",
    };
  }

  const anyInsuranceLost = seats.some((s) => s.insuranceBet > 0);
  const insuranceLostEvent: TableEvent | null = anyInsuranceLost
    ? {
        id: nextEventId("ins-lost"),
        kind: "insurance_lost",
        label: "Dealer does not have Blackjack — insurance collected",
        timestamp: Date.now(),
      }
    : state.lastEvent;

  // Find first seat with an active hand (non-blackjack)
  const firstActive = findNextActiveSeatAndHand(seats, 0, 0);
  if (!firstActive) {
    // Everyone has natural 21 — flip dealer hole card and settle!
    return startDealerTurn({
      ...state,
      seats,
      lastEvent: insuranceLostEvent,
    });
  }

  seats = seats.map((seat, idx) =>
    idx === firstActive.seatIndex
      ? { ...seat, activeHandIndex: firstActive.handIndex }
      : seat,
  );

  const actor = seats[firstActive.seatIndex];
  return {
    ...state,
    revision: state.revision + 1,
    phase: "player_turn",
    seats,
    activeSeatIndex: firstActive.seatIndex,
    statusMessage: actor.isBot
      ? `${actor.displayName}'s turn`
      : "Your turn",
    lastEvent: insuranceLostEvent,
  };
}

function findNextActiveSeatAndHand(
  seats: readonly TableSeat[],
  startSeatIndex: number,
  startHandIndex: number,
): { seatIndex: number; handIndex: number } | null {
  for (let s = startSeatIndex; s < seats.length; s += 1) {
    const seat = seats[s];
    const hStart = s === startSeatIndex ? startHandIndex : 0;
    for (let h = hStart; h < seat.hands.length; h += 1) {
      if (seat.hands[h].status === "active") {
        return { seatIndex: s, handIndex: h };
      }
    }
  }
  return null;
}

function advanceTurnOrDealer(state: TableState): TableState {
  const currentSeat = state.seats[state.activeSeatIndex];
  const next = findNextActiveSeatAndHand(
    state.seats,
    state.activeSeatIndex,
    currentSeat ? currentSeat.activeHandIndex : 0,
  );

  if (!next) {
    return startDealerTurn(state);
  }

  const seats = state.seats.map((seat, idx) =>
    idx === next.seatIndex ? { ...seat, activeHandIndex: next.handIndex } : seat,
  );
  const actor = seats[next.seatIndex];
  const multiHand = actor.hands.length > 1;

  return {
    ...state,
    phase: "player_turn",
    seats,
    activeSeatIndex: next.seatIndex,
    statusMessage: actor.isBot
      ? `${actor.displayName}'s turn`
      : multiHand
        ? `Your turn — Hand ${next.handIndex + 1} of ${actor.hands.length}`
        : "Your turn",
  };
}

export function applyHit(
  state: TableState,
  seatId: string,
  rng: () => number = Math.random,
): TableState {
  if (state.phase !== "player_turn") return state;
  const seat = state.seats[state.activeSeatIndex];
  if (!seat || seat.id !== seatId) return state;
  const hand = seat.hands[seat.activeHandIndex];
  if (!hand || hand.status !== "active") return state;

  const drawn = drawFromShoe(state, rng);
  const nextCards = [...hand.cards, drawn.card];
  const ev = evaluateHand(nextCards, hand.isSplit);

  const nextStatus = ev.isBust
    ? "busted"
    : ev.total === 21
      ? "stood"
      : "active";

  const seats = state.seats.map((s, idx) => {
    if (idx !== state.activeSeatIndex) return s;
    const hands = s.hands.map((h, hIdx) =>
      hIdx === s.activeHandIndex
        ? { ...h, cards: nextCards, status: nextStatus as PlayerHand["status"] }
        : h,
    );
    return { ...s, hands };
  });

  const updated: TableState = {
    ...state,
    revision: state.revision + 1,
    shoe: drawn.shoe,
    shoeNumber: drawn.shoeNumber,
    needsShuffle: drawn.needsShuffle,
    seats,
    lastEvent: {
      id: nextEventId("hit"),
      kind: ev.isBust ? "bust" : "hit_card",
      action: "hit",
      seatId,
      handId: hand.id,
      cardId: drawn.card.id,
      card: drawn.card,
      faceDown: false,
      label: ev.isBust ? "Bust" : `${ev.label}`,
      timestamp: Date.now(),
    },
  };

  if (nextStatus !== "active") {
    return advanceTurnOrDealer(updated);
  }
  return updated;
}

export function applyStand(state: TableState, seatId: string): TableState {
  if (state.phase !== "player_turn") return state;
  const seat = state.seats[state.activeSeatIndex];
  if (!seat || seat.id !== seatId) return state;
  const hand = seat.hands[seat.activeHandIndex];
  if (!hand || hand.status !== "active") return state;

  const seats = state.seats.map((s, idx) => {
    if (idx !== state.activeSeatIndex) return s;
    const hands = s.hands.map((h, hIdx) =>
      hIdx === s.activeHandIndex ? { ...h, status: "stood" as const } : h,
    );
    return { ...s, hands };
  });

  return advanceTurnOrDealer({
    ...state,
    revision: state.revision + 1,
    seats,
    lastEvent: {
      id: nextEventId("stand"),
      kind: "stand",
      action: "stand",
      seatId,
      handId: hand.id,
      label: "Stand",
      timestamp: Date.now(),
    },
  });
}

export function applyDouble(
  state: TableState,
  seatId: string,
  rng: () => number = Math.random,
): TableState {
  if (state.phase !== "player_turn") return state;
  const seat = state.seats[state.activeSeatIndex];
  if (!seat || seat.id !== seatId) return state;
  const hand = seat.hands[seat.activeHandIndex];
  if (!hand || !canDoubleHand(seat, hand)) return state;

  const drawn = drawFromShoe(state, rng);
  const nextCards = [...hand.cards, drawn.card];
  const ev = evaluateHand(nextCards, hand.isSplit);
  const nextStatus = ev.isBust ? "busted" : "doubled";

  const seats = state.seats.map((s, idx) => {
    if (idx !== state.activeSeatIndex) return s;
    const hands = s.hands.map((h, hIdx) =>
      hIdx === s.activeHandIndex
        ? {
            ...h,
            cards: nextCards,
            wager: h.wager * 2,
            isDoubled: true,
            status: nextStatus as PlayerHand["status"],
          }
        : h,
    );
    return {
      ...s,
      bankroll: Math.round((s.bankroll - hand.wager) * 100) / 100,
      hands,
    };
  });

  return advanceTurnOrDealer({
    ...state,
    revision: state.revision + 1,
    shoe: drawn.shoe,
    shoeNumber: drawn.shoeNumber,
    needsShuffle: drawn.needsShuffle,
    seats,
    lastEvent: {
      id: nextEventId("double"),
      kind: ev.isBust ? "bust" : "hit_card",
      action: "double",
      seatId,
      handId: hand.id,
      cardId: drawn.card.id,
      card: drawn.card,
      faceDown: false,
      label: "Doubled",
      timestamp: Date.now(),
    },
  });
}

export function applySplit(
  state: TableState,
  seatId: string,
  rng: () => number = Math.random,
): TableState {
  if (state.phase !== "player_turn") return state;
  const seat = state.seats[state.activeSeatIndex];
  if (!seat || seat.id !== seatId) return state;
  const hand = seat.hands[seat.activeHandIndex];
  if (!hand || !canSplitHand(seat, hand)) return state;

  const [firstCard, secondCard] = hand.cards;
  const splitAces = firstCard.rank === "A" && secondCard.rank === "A";

  const draw1 = drawFromShoe(state, rng);
  const tempState: TableState = {
    ...state,
    shoe: draw1.shoe,
    shoeNumber: draw1.shoeNumber,
    needsShuffle: draw1.needsShuffle,
  };
  const draw2 = drawFromShoe(tempState, rng);

  const hand1Cards = [firstCard, draw1.card];
  const hand2Cards = [secondCard, draw2.card];
  const ev1 = evaluateHand(hand1Cards, true);
  const ev2 = evaluateHand(hand2Cards, true);

  // Standard 6-deck casino rule: Split Aces receive one card each and auto-stand
  const hand1: PlayerHand = {
    id: `${hand.id}-a`,
    cards: hand1Cards,
    wager: hand.wager,
    status: splitAces || ev1.total === 21 ? "stood" : "active",
    isSplit: true,
    isDoubled: false,
  };

  const hand2: PlayerHand = {
    id: `${hand.id}-b`,
    cards: hand2Cards,
    wager: hand.wager,
    status: splitAces || ev2.total === 21 ? "stood" : "active",
    isSplit: true,
    isDoubled: false,
  };

  const seats = state.seats.map((s, idx) => {
    if (idx !== state.activeSeatIndex) return s;
    const hands = [...s.hands];
    hands.splice(s.activeHandIndex, 1, hand1, hand2);
    return {
      ...s,
      bankroll: Math.round((s.bankroll - hand.wager) * 100) / 100,
      hands,
    };
  });

  const updated: TableState = {
    ...state,
    revision: state.revision + 1,
    shoe: draw2.shoe,
    shoeNumber: draw2.shoeNumber,
    needsShuffle: draw2.needsShuffle,
    seats,
    lastEvent: {
      id: nextEventId("split"),
      kind: "split",
      action: "split",
      seatId,
      handId: hand1.id,
      cardId: draw1.card.id,
      card: draw1.card,
      cards: [
        { cardId: draw1.card.id, card: draw1.card, handId: hand1.id, faceDown: false },
        { cardId: draw2.card.id, card: draw2.card, handId: hand2.id, faceDown: false },
      ],
      timestamp: Date.now(),
    },
  };

  return advanceTurnOrDealer(updated);
}

export function startDealerTurn(state: TableState): TableState {
  return {
    ...state,
    revision: state.revision + 1,
    phase: "dealer_turn",
    statusMessage: "Dealer reveals hole card…",
  };
}

/** Advance one step of the dealer turn: flip hole card first, then draw to H17, then settle. */
export function advanceDealerStep(
  state: TableState,
  rng: () => number = Math.random,
): TableState {
  if (state.phase !== "dealer_turn") return state;

  // Step 1: Flip hole card face up
  if (!state.dealer.holeRevealed) {
    const cards = state.dealer.cards.map((c) => ({ ...c, faceDown: false }));
    const ev = evaluateHand(cards, false);
    return {
      ...state,
      revision: state.revision + 1,
      dealer: { cards, holeRevealed: true },
      statusMessage: `Dealer reveals ${ev.label}`,
      lastEvent: {
        id: nextEventId("dflip"),
        kind: "dealer_flip",
        seatId: "dealer",
        cardId: cards[0]?.id,
        card: cards[0],
        timestamp: Date.now(),
      },
    };
  }

  // Check whether any live non-busted, non-natural-blackjack player hand needs dealer resolution
  const anyLiveHand = state.seats.some((seat) =>
    seat.hands.some(
      (h) => h.status !== "busted" && h.status !== "blackjack",
    ),
  );

  // Step 2: If live hands exist and dealer must hit under H17, draw one card
  if (anyLiveHand && dealerShouldHit(state.dealer.cards)) {
    const drawn = drawFromShoe(state, rng);
    const nextCards = [...state.dealer.cards, { ...drawn.card, faceDown: false }];
    const ev = evaluateHand(nextCards, false);
    return {
      ...state,
      revision: state.revision + 1,
      shoe: drawn.shoe,
      shoeNumber: drawn.shoeNumber,
      needsShuffle: drawn.needsShuffle,
      dealer: { ...state.dealer, cards: nextCards },
      statusMessage: ev.isBust
        ? `Dealer busts with ${ev.total}!`
        : `Dealer draws to ${ev.label}`,
      lastEvent: {
        id: nextEventId("dhit"),
        kind: "dealer_hit",
        seatId: "dealer",
        cardId: drawn.card.id,
        card: drawn.card,
        faceDown: false,
        timestamp: Date.now(),
      },
    };
  }

  // Step 3: Settle all hands
  return settleTableRound(state);
}

export interface SeatSettlementSummary {
  totalBet: number;
  handNet: number;
  insuranceNet: number;
  totalNet: number;
  status: "blackjack" | "win" | "loss" | "push";
  tone: "gold" | "success" | "danger" | "muted";
  shortLabel: string;
  outcomeLabel: string;
  headline: string;
  soloHeadline: string;
}

export function summarizeSeatSettlement(
  seat: TableSeat,
  dealerCards: readonly PlayingCardData[],
): SeatSettlementSummary | null {
  if (seat.hands.length === 0) return null;
  const dealerEval = evaluateHand(dealerCards, false);
  const totalBet = seat.hands.reduce((sum, h) => sum + h.wager, 0);
  const handNet = seat.hands.reduce((sum, h) => sum + (h.net ?? 0), 0);
  const insuranceNet =
    seat.insuranceBet > 0
      ? roundMoney(
          dealerEval.isBlackjack ? seat.insuranceBet * 2 : -seat.insuranceBet,
        )
      : 0;
  const totalNet = roundMoney(handNet + insuranceNet);

  const anyNatural = seat.hands.some((h) => h.outcome === "blackjack");
  const allBusted = seat.hands.every((h) => h.outcome === "bust");
  const isEvenMoney =
    seat.insuranceBet > 0 &&
    seat.hands.length === 1 &&
    evaluateHand(seat.hands[0].cards, seat.hands[0].isSplit).isBlackjack;
  const insuranceSaved =
    seat.insuranceBet > 0 && dealerEval.isBlackjack && Math.abs(totalNet) < 0.001;

  const status: SeatSettlementSummary["status"] =
    anyNatural && totalNet > 0 && !isEvenMoney
      ? "blackjack"
      : totalNet > 0
        ? "win"
        : totalNet < 0
          ? "loss"
          : "push";

  const tone: SeatSettlementSummary["tone"] =
    status === "blackjack"
      ? "gold"
      : status === "win"
        ? "success"
        : status === "loss"
          ? "danger"
          : "muted";

  const shortLabel = isEvenMoney
    ? "Even Money"
    : status === "blackjack"
      ? "3:2"
      : insuranceSaved
        ? "Insured"
        : status === "win"
          ? "Win"
          : status === "loss"
            ? ""
            : "Push";

  const outcomeLabel = isEvenMoney
    ? "Even Money"
    : status === "blackjack"
      ? "Natural 21"
      : insuranceSaved
        ? "Insured"
        : status === "win"
          ? "Win"
          : status === "loss"
            ? allBusted
              ? "Bust"
              : "Loss"
            : "Push";

  let headline: string;
  let soloHeadline: string;
  if (isEvenMoney) {
    headline = `Even Money paid 1:1 (${formatSignedCurrency(totalNet)})`;
    soloHeadline = "Even Money!";
  } else if (status === "blackjack") {
    headline = `Blackjack! Paid 3:2 (${formatSignedCurrency(totalNet)})`;
    soloHeadline = "Blackjack!";
  } else if (insuranceSaved) {
    headline = "Dealer Blackjack — Insurance saved the hand ($0)";
    soloHeadline = "Insurance saved the hand";
  } else if (dealerEval.isBlackjack && totalNet < 0) {
    headline = `Dealer Blackjack (${formatSignedCurrency(totalNet)})`;
    soloHeadline = "Dealer Blackjack";
  } else if (status === "win") {
    headline = dealerEval.isBust
      ? `Dealer busts! You win ${formatSignedCurrency(totalNet)}`
      : `You win ${formatSignedCurrency(totalNet)}`;
    soloHeadline = dealerEval.isBust ? "Dealer busts — You win!" : "You win!";
  } else if (status === "push") {
    headline = "Push — wager returned";
    soloHeadline = "Push";
  } else {
    headline = allBusted
      ? `Busted (${formatSignedCurrency(totalNet)})`
      : `Dealer wins (${formatSignedCurrency(totalNet)})`;
    soloHeadline = allBusted ? "Bust" : "Dealer wins";
  }

  return {
    totalBet,
    handNet,
    insuranceNet,
    totalNet,
    status,
    tone,
    shortLabel,
    outcomeLabel,
    headline,
    soloHeadline,
  };
}

export function settleTableRound(state: TableState): TableState {
  const dealerCards = state.dealer.cards.map((c) => ({ ...c, faceDown: false }));
  const dealerEval = evaluateHand(dealerCards, false);
  const dealerText = `${dealerCards.map(formatCardShort).join(" ")} · ${
    dealerEval.isBust ? "Bust" : dealerEval.total
  }`;

  const seats: TableSeat[] = state.seats.map((seat) => {
    if (seat.hands.length === 0) return { ...seat, betLocked: false };
    let bankrollGain = 0;
    const hands = seat.hands.map((hand) => {
      const result = settleHandAgainstDealer(hand, dealerEval);
      bankrollGain += result.payout;
      return {
        ...hand,
        outcome: result.outcome,
        payout: result.payout,
        net: result.net,
      };
    });

    const settledSeat: TableSeat = {
      ...seat,
      betLocked: false,
      bankroll: Math.round((seat.bankroll + bankrollGain) * 100) / 100,
      hands,
    };

    const summary = summarizeSeatSettlement(settledSeat, dealerCards);
    if (!summary) return settledSeat;

    const yourCards =
      hands.length > 1
        ? `${hands
            .map((h) => {
              const ev = evaluateHand(h.cards, h.isSplit);
              return ev.isBust ? "Bust" : String(ev.total);
            })
            .join(" · ")} (Split)`
        : `${hands[0].cards.map(formatCardShort).join(" ")} · ${
            evaluateHand(hands[0].cards, false).isBust
              ? "Bust"
              : evaluateHand(hands[0].cards, false).total
          }`;

    const anyDoubled = hands.some((h) => h.isDoubled);
    const betNote =
      hands.length > 1
        ? `${hands.length} Hands`
        : anyDoubled
          ? "Doubled"
          : settledSeat.insuranceBet > 0
            ? `+${formatCurrency(settledSeat.insuranceBet)} Ins.`
            : undefined;

    const entry: PastBetEntry = {
      id: `hist-${state.roundNumber}-${seat.id}-${Date.now()}`,
      handNumber: state.roundNumber,
      status: summary.status,
      yourCards,
      dealerCards: dealerText,
      bet: summary.totalBet,
      betNote,
      net: summary.totalNet,
      outcomeLabel: summary.outcomeLabel,
    };

    return {
      ...settledSeat,
      history: [entry, ...(seat.history ?? [])].slice(0, 40),
    };
  });

  const primarySeat = seats.find((s) => !s.isBot) ?? seats[0];
  const primarySummary = primarySeat
    ? summarizeSeatSettlement(primarySeat, dealerCards)
    : null;
  const statusMessage = primarySummary?.headline ?? "Round complete";

  return {
    ...state,
    revision: state.revision + 1,
    phase: "settled",
    dealer: { cards: dealerCards, holeRevealed: true },
    seats,
    history: primarySeat?.history ?? state.history,
    statusMessage,
    lastEvent: {
      id: nextEventId("settle"),
      kind:
        primarySummary?.status === "blackjack"
          ? "blackjack"
          : "settle",
      label: statusMessage,
      timestamp: Date.now(),
    },
  };
}

export function resetForNextBettingRound(
  state: TableState,
  options?: { keepLastBetForSeatId?: string; rebetAmount?: number },
): TableState {
  const seats = state.seats.map((seat) => {
    // Auto-rebuy bots if their stack drops below minimum bet
    const bankroll =
      seat.isBot && seat.bankroll < MIN_BET ? 1000 : seat.bankroll;
    const isRebetSeat = options?.keepLastBetForSeatId === seat.id;
    const rawDesired = isRebetSeat
      ? Math.min(options?.rebetAmount ?? seat.lastBet, bankroll)
      : !seat.isBot
        ? Math.min(seat.lastBet || 50, bankroll)
        : 0;
    const desiredBet = floorToMinBet(rawDesired);
    return {
      ...seat,
      bankroll,
      bet: desiredBet >= MIN_BET ? desiredBet : 0,
      betLocked: false,
      insuranceBet: 0,
      insuranceDecided: false,
      hands: [],
      activeHandIndex: 0,
    };
  });

  return {
    ...state,
    revision: state.revision + 1,
    phase: "betting",
    dealer: { cards: [], holeRevealed: false },
    seats,
    activeSeatIndex: 0,
    dealingStep: 0,
    dealQueue: [],
    statusMessage: "Waiting for wagers",
    lastEvent: null,
  };
}
