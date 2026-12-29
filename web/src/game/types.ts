import type { PlayingCardData, Rank, Suit } from "../lib/mockData";
import type { TableMode } from "../pages/CreateGame";

export type { PlayingCardData, Rank, Suit, TableMode };

export type TablePhase =
  | "betting"
  | "dealing"
  | "insurance"
  | "player_turn"
  | "dealer_turn"
  | "settled";

export type HandOutcome = "blackjack" | "win" | "push" | "loss" | "bust";

export type HandStatus =
  | "active"
  | "stood"
  | "doubled"
  | "busted"
  | "blackjack";

export interface HandEvaluation {
  total: number;
  soft: boolean;
  isBlackjack: boolean;
  isBust: boolean;
  label: string;
}

export interface PlayerHand {
  id: string;
  cards: PlayingCardData[];
  wager: number;
  status: HandStatus;
  isSplit: boolean;
  isDoubled: boolean;
  outcome?: HandOutcome;
  /** Net profit/loss relative to wager (e.g. +75 on $50 natural, -50 on loss, 0 on push) */
  net?: number;
  /** Total chips returned to bankroll on settlement */
  payout?: number;
}

export interface PastBetEntry {
  id: string;
  handNumber: number;
  status: "win" | "blackjack" | "loss" | "push" | "active";
  yourCards: string;
  dealerCards: string;
  bet: number;
  betNote?: string;
  net: number | null;
  outcomeLabel: string;
}

export interface TableSeat {
  id: string;
  name: string;
  displayName: string;
  iconKey: string;
  isBot: boolean;
  left?: boolean;
  waitingForNextRound?: boolean;
  /** Which client session owns this seat (for multi-tab online rooms) */
  ownerClientId?: string;
  bankroll: number;
  bet: number;
  lastBet: number;
  betLocked: boolean;
  insuranceBet: number;
  insuranceDecided: boolean;
  hands: PlayerHand[];
  activeHandIndex: number;
  /** Per-seat rolling past-bets history */
  history: PastBetEntry[];
  /** Personality profile for bot seats */
  botStyle?: "steady" | "bold" | "cautious";
}

export interface DealerState {
  cards: PlayingCardData[];
  holeRevealed: boolean;
}

export type TableEventKind =
  | "shuffle"
  | "deal_card"
  | "hit_card"
  | "stand"
  | "dealer_flip"
  | "dealer_hit"
  | "split"
  | "chip_bet"
  | "insurance"
  | "insurance_lost"
  | "bust"
  | "blackjack"
  | "settle";

export type TurnActionVerb = "hit" | "stand" | "double" | "split";

export interface TableEventCard {
  cardId: string;
  card: PlayingCardData;
  handId?: string;
  faceDown?: boolean;
}

export interface TableEvent {
  id: string;
  kind: TableEventKind;
  action?: TurnActionVerb;
  seatId?: string;
  handId?: string;
  cardId?: string;
  card?: PlayingCardData;
  cards?: TableEventCard[];
  faceDown?: boolean;
  amount?: number;
  label?: string;
  timestamp: number;
}

export interface StrategyStats {
  decisions: number;
  optimal: number;
  currentStreak: number;
  bestStreak: number;
  lastFeedback: {
    correct: boolean;
    chosen: string;
    recommended: string;
    explanation: string;
  } | null;
}

export interface SpectatorUser {
  name: string;
  icon: string;
  you?: boolean;
}

export interface SpectatorSummary {
  users: SpectatorUser[];
  guestCount: number;
}

export interface TableState {
  id: string;
  mode: TableMode;
  botCount?: number;
  capacity?: number;
  openSeats?: number;
  isHost?: boolean;
  roomCode: string | null;
  revision: number;
  phase: TablePhase;
  decks: number;
  shoe: PlayingCardData[];
  shoeRemaining?: number;
  shoeTotal: number;
  shoeNumber: number;
  cutCardRemaining: number;
  needsShuffle: boolean;
  roundNumber: number;
  spectating?: boolean;
  spectators?: SpectatorSummary;
  closed?: boolean;
  hostCardBack?: string;
  actionTokens?: Record<string, string>;
  dealer: DealerState;
  seats: TableSeat[];
  /** Index into seats[] currently acting during player_turn */
  activeSeatIndex: number;
  /** Number of initial cards dealt so far during "dealing" animation */
  dealingStep: number;
  /** Sequence of deal targets for current round */
  dealQueue: Array<{
    target: "seat" | "dealer";
    seatId?: string;
    faceDown?: boolean;
  }>;
  /** Primary seat history kept for backwards compatibility with saved states */
  history: PastBetEntry[];
  strategyStats: StrategyStats;
  statusMessage: string;
  lastEvent: TableEvent | null;
}

export type PlayerActionType =
  | "hit"
  | "stand"
  | "double"
  | "split"
  | "insurance_take"
  | "insurance_decline";
