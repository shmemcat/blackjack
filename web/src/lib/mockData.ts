import type { AchievementIconName } from "./achievementIconData";
import {
  CARD_BACKS,
  DEFAULT_CARD_BACK,
  type CardBackId,
  type CardBackMeta,
} from "./cardBacks";

export { CARD_BACKS, DEFAULT_CARD_BACK, type CardBackId, type CardBackMeta };

export type Suit = "spades" | "hearts" | "diamonds" | "clubs";
export type Rank =
  | "A"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "10"
  | "J"
  | "Q"
  | "K";

export interface PlayingCardData {
  id: string;
  rank: Rank;
  suit: Suit;
  faceDown?: boolean;
}

export interface SavedGame {
  id: string;
  title: string;
  mode: string;
  progress: string;
  status: string;
  multiplayer: boolean;
  route: string;
  concedeMessage?: string;
}

export const SAMPLE_IN_PROGRESS_GAMES: readonly SavedGame[] = [
  {
    id: "solo-classic-01",
    title: "Solo Shoe",
    mode: "6-Deck · H17 · 3:2",
    progress: "Hand 14 · Bankroll $1,425 (+$425)",
    status: "Betting next hand · 68% shoe remaining",
    multiplayer: false,
    route: "/table?scenario=playing",
    concedeMessage:
      "Leave this solo shoe? Your completed hands are already recorded.",
  },
  {
    id: "room-ve21",
    title: "Velvet Salon · VE21",
    mode: "Multiplayer · 6/6 Players",
    progress: "Round 6 of 12 · Your stack $1,180",
    status: "Your turn on Hand 1 (11 vs Dealer 6)",
    multiplayer: true,
    route: "/room/VE21",
    concedeMessage:
      "Concede your seat at table VE21? Other seated players will finish the shoe.",
  },
];

export type LeaderboardCategory =
  | "Solo Classic"
  | "High Roller"
  | "Strategy Streak"
  | "Multiplayer"
  | "Achievements";

export const LEADERBOARD_CATEGORIES: readonly LeaderboardCategory[] = [
  "Solo Classic",
  "High Roller",
  "Strategy Streak",
  "Multiplayer",
  "Achievements",
];

export interface LeaderboardEntry {
  rank: number;
  name: string;
  icon: string;
  score: string;
  detail?: string;
}

export const LEADERBOARD_DATA: Record<
  LeaderboardCategory,
  {
    unit: string;
    monthly: readonly LeaderboardEntry[];
    allTime: readonly LeaderboardEntry[];
  }
> = {
  "Solo Classic": {
    unit: "Peak Bankroll",
    monthly: [
      { rank: 1, name: "RoastMaster", icon: "coffee", score: "$14,850" },
      { rank: 2, name: "VelvetAce", icon: "crown", score: "$12,400" },
      { rank: 3, name: "shmemcat", icon: "cat", score: "$11,925" },
      { rank: 4, name: "NightOwl", icon: "owl", score: "$9,650" },
      { rank: 5, name: "RoseGold", icon: "gem", score: "$8,875" },
      { rank: 6, name: "Espresso21", icon: "spade", score: "$7,320" },
      { rank: 7, name: "MochaKing", icon: "chess-queen", score: "$6,540" },
    ],
    allTime: [
      { rank: 1, name: "VelvetAce", icon: "crown", score: "$48,900" },
      { rank: 2, name: "shmemcat", icon: "cat", score: "$41,250" },
      { rank: 3, name: "RoastMaster", icon: "coffee", score: "$37,600" },
      { rank: 4, name: "CardShark", icon: "dragon", score: "$31,480" },
      { rank: 5, name: "LunaDealer", icon: "moon-stars", score: "$28,150" },
      { rank: 6, name: "MartiniDry", icon: "martini-glass-citrus", score: "$24,700" },
      { rank: 7, name: "CloverJack", icon: "clover", score: "$21,900" },
    ],
  },
  "High Roller": {
    unit: "Single Shoe Net",
    monthly: [
      { rank: 1, name: "VelvetAce", icon: "crown", score: "+$8,200" },
      { rank: 2, name: "MartiniDry", icon: "martini-glass-citrus", score: "+$6,950" },
      { rank: 3, name: "CardShark", icon: "dragon", score: "+$6,100" },
      { rank: 4, name: "RoseGold", icon: "gem", score: "+$5,425" },
      { rank: 5, name: "shmemcat", icon: "cat", score: "+$4,875" },
    ],
    allTime: [
      { rank: 1, name: "CardShark", icon: "dragon", score: "+$22,500" },
      { rank: 2, name: "VelvetAce", icon: "crown", score: "+$19,800" },
      { rank: 3, name: "RoastMaster", icon: "coffee", score: "+$17,350" },
      { rank: 4, name: "shmemcat", icon: "cat", score: "+$15,900" },
      { rank: 5, name: "NightOwl", icon: "owl", score: "+$13,425" },
    ],
  },
  "Strategy Streak": {
    unit: "Optimal Hands",
    monthly: [
      { rank: 1, name: "shmemcat", icon: "cat", score: "64 hands" },
      { rank: 2, name: "NightOwl", icon: "owl", score: "58 hands" },
      { rank: 3, name: "MochaKing", icon: "chess-queen", score: "51 hands" },
      { rank: 4, name: "VelvetAce", icon: "crown", score: "47 hands" },
      { rank: 5, name: "LunaDealer", icon: "moon-stars", score: "42 hands" },
    ],
    allTime: [
      { rank: 1, name: "NightOwl", icon: "owl", score: "128 hands" },
      { rank: 2, name: "shmemcat", icon: "cat", score: "114 hands" },
      { rank: 3, name: "RoastMaster", icon: "coffee", score: "97 hands" },
      { rank: 4, name: "VelvetAce", icon: "crown", score: "89 hands" },
      { rank: 5, name: "AtomCount", icon: "atom", score: "82 hands" },
    ],
  },
  Multiplayer: {
    unit: "Table Wins",
    monthly: [
      { rank: 1, name: "CloverJack", icon: "clover", score: "29 wins" },
      { rank: 2, name: "shmemcat", icon: "cat", score: "24 wins" },
      { rank: 3, name: "VelvetAce", icon: "crown", score: "21 wins" },
      { rank: 4, name: "OtterBet", icon: "otter", score: "18 wins" },
      { rank: 5, name: "RoseGold", icon: "gem", score: "15 wins" },
    ],
    allTime: [
      { rank: 1, name: "shmemcat", icon: "cat", score: "142 wins" },
      { rank: 2, name: "CloverJack", icon: "clover", score: "131 wins" },
      { rank: 3, name: "VelvetAce", icon: "crown", score: "118 wins" },
      { rank: 4, name: "RoastMaster", icon: "coffee", score: "96 wins" },
      { rank: 5, name: "MartiniDry", icon: "martini-glass-citrus", score: "84 wins" },
    ],
  },
  Achievements: {
    unit: "Unlocked",
    monthly: [],
    allTime: [
      { rank: 1, name: "shmemcat", icon: "cat", score: "44 / 44" },
      { rank: 2, name: "VelvetAce", icon: "crown", score: "39 / 44" },
      { rank: 3, name: "NightOwl", icon: "owl", score: "35 / 44" },
      { rank: 4, name: "RoastMaster", icon: "coffee", score: "31 / 44" },
      { rank: 5, name: "RoseGold", icon: "gem", score: "27 / 44" },
      { rank: 6, name: "CloverJack", icon: "clover", score: "23 / 44" },
    ],
  },
};

export interface StatSummary {
  handsPlayed: number;
  handsWon: number;
  winRate: string;
  blackjacks: number;
  doublesWon: number;
  splitsWon: number;
  bestStreak: number;
  peakBankroll: string;
  strategyAccuracy: string;
  netProfit: string;
}

export const ACCOUNT_STATS: {
  allTime: StatSummary;
  byPreset: Record<string, StatSummary>;
} = {
  allTime: {
    handsPlayed: 642,
    handsWon: 304,
    winRate: "47.4%",
    blackjacks: 34,
    doublesWon: 49,
    splitsWon: 23,
    bestStreak: 9,
    peakBankroll: "$11,925",
    strategyAccuracy: "96.2%",
    netProfit: "+$4,850",
  },
  byPreset: {
    Solo: {
      handsPlayed: 412,
      handsWon: 196,
      winRate: "47.6%",
      blackjacks: 22,
      doublesWon: 31,
      splitsWon: 14,
      bestStreak: 9,
      peakBankroll: "$11,925",
      strategyAccuracy: "96.4%",
      netProfit: "+$3,550",
    },
    Online: {
      handsPlayed: 136,
      handsWon: 63,
      winRate: "46.3%",
      blackjacks: 7,
      doublesWon: 10,
      splitsWon: 5,
      bestStreak: 6,
      peakBankroll: "$5,480",
      strategyAccuracy: "95.2%",
      netProfit: "+$1,300",
    },
    Practice: {
      handsPlayed: 94,
      handsWon: 45,
      winRate: "47.9%",
      blackjacks: 5,
      doublesWon: 8,
      splitsWon: 4,
      bestStreak: 7,
      peakBankroll: "$2,850",
      strategyAccuracy: "98.1%",
      netProfit: "+$620",
    },
  },
};

export type AchievementTier = "bronze" | "silver" | "gold";

export interface Achievement {
  id: string;
  name: string;
  description: string;
  flavor?: string;
  flavorText?: string;
  tier?: AchievementTier;
  icon: AchievementIconName;
  unlocked: boolean;
  unlockedDate?: string;
  secret?: boolean;
  shared?: boolean;
  progress?: string | { current: number; target: number };
}

export type AchievementItem = Achievement;

export const PRACTICE_STREAK_TIERS = [
  { tier: "bronze" as const, name: "Sharp Study", target: 10 },
  { tier: "silver" as const, name: "Card Scholar", target: 25 },
  { tier: "gold" as const, name: "Parlor Savant", target: 50 },
];

export function buildPracticeStreakAchievement(
  bestStreak: number,
): AchievementItem {
  const safeBest = Math.max(0, Math.floor(bestStreak));
  let current: (typeof PRACTICE_STREAK_TIERS)[number] | undefined;
  for (const level of PRACTICE_STREAK_TIERS) {
    if (safeBest >= level.target) current = level;
  }
  const next = PRACTICE_STREAK_TIERS.find((level) => safeBest < level.target);
  const displayed = current ?? PRACTICE_STREAK_TIERS[0];

  return {
    id: "practice_streak",
    name: displayed.name,
    description:
      "Reach a Strategy Practice streak in a row. Bronze: 10 · Silver: 25 · Gold: 50.",
    flavor: "Every correct drill sharpens your instinct at the felt.",
    tier: current?.tier,
    icon: "graduation-cap",
    unlocked: Boolean(current),
    secret: false,
    progress: next
      ? `${safeBest} / ${next.target} · Next: ${next.name}`
      : `${safeBest} in a row · Gold achieved`,
  };
}

export function getUserAchievements(bestPracticeStreak: number): AchievementItem[] {
  const practiceBadge = buildPracticeStreakAchievement(bestPracticeStreak);
  return [
    ...ACHIEVEMENTS.slice(0, 4),
    practiceBadge,
    ...ACHIEVEMENTS.slice(4),
  ];
}

export const ACHIEVEMENTS: readonly AchievementItem[] = [
  // Shared Cards-family regular progression achievements (Hearts / Euchre / Golf)
  {
    id: "newcomer",
    name: "Newcomer",
    description: "Finish your first game.",
    icon: "cards-blank",
    unlocked: true,
    secret: false,
    shared: true,
  },
  {
    id: "first_light",
    name: "First Light",
    description: "Win your first game.",
    icon: "trophy",
    unlocked: true,
    secret: false,
    shared: true,
  },
  {
    id: "regular",
    name: "Devoted",
    description: "Finish games: 100",
    tier: "silver",
    icon: "calendar-check",
    unlocked: true,
    secret: false,
    shared: true,
    progress: "142 / 500 · Next: Permanent Fixture",
  },
  {
    id: "written_in_stars",
    name: "Constellation",
    description: "Win games: 50",
    tier: "silver",
    icon: "stars",
    unlocked: true,
    secret: false,
    shared: true,
    progress: "68 / 200 · Next: Galaxy",
  },

  // Blackjack-specific regular achievements
  {
    id: "natural-21",
    name: "Natural 21",
    description: "Score your first natural Blackjack on the initial two-card deal.",
    flavor: "Ace and ten — timeless velvet perfection.",
    icon: "crown",
    unlocked: true,
    secret: false,
  },
  {
    id: "double-down-darling",
    name: "Double Trouble",
    description: "Win a hand after doubling down on 10 or 11.",
    flavor: "Fortune favors a crisp single card.",
    icon: "coins",
    unlocked: true,
    secret: false,
  },
  {
    id: "clean-split",
    name: "Two of a Kind",
    description: "Split a pair and win both hands against the dealer.",
    flavor: "Twice the poise, twice the payout.",
    icon: "clone",
    unlocked: true,
    secret: false,
  },
  {
    id: "stand-pat",
    name: "Nerves of Steel",
    description: "Stand on 12–16 and watch the dealer bust.",
    flavor: "Sometimes the smartest move is no move at all.",
    icon: "hand",
    unlocked: true,
    secret: false,
  },
  {
    id: "salon-regular",
    name: "Salon Regular",
    description: "Play 100 total hands across any Blackjack table.",
    flavor: "The dealer already knows your espresso order.",
    tier: "bronze",
    icon: "mug-hot",
    unlocked: true,
    secret: false,
    progress: "642 / 1,000 · Next: Velvet Fixture",
  },
  {
    id: "five-card-charlie",
    name: "Five-Card Charlie",
    description: "Draw five cards without busting and beat the dealer.",
    flavor: "A delicate tightrope walk to twenty-one.",
    icon: "cards",
    unlocked: true,
    secret: false,
  },
  {
    id: "textbook-play",
    name: "Textbook Play",
    description: "Play 25 consecutive hands with 100% basic strategy accuracy.",
    flavor: "Not a single soft-18 misstep.",
    tier: "gold",
    icon: "shield-check",
    unlocked: true,
    secret: false,
    progress: "64 · Gold",
  },
  {
    id: "velvet-vip",
    name: "Velvet VIP",
    description: "Build a table bankroll above $5,000 in a single session.",
    flavor: "Reserved seating at the high-limit felt.",
    icon: "gem",
    unlocked: true,
    secret: false,
  },
  {
    id: "royal-pair",
    name: "Split Aces Sweep",
    description: "Split a pair of Aces and land 21 on both hands.",
    flavor: "Two sovereigns, zero hesitation.",
    icon: "spade",
    unlocked: true,
    secret: false,
  },
  {
    id: "back-to-back-bj",
    name: "Back-to-Back 21",
    description: "Deal yourself natural Blackjacks on two consecutive rounds.",
    flavor: "Lightning strikes the felt twice.",
    icon: "bolt",
    unlocked: false,
    secret: false,
    progress: { current: 0, target: 2 },
  },
  {
    id: "grand-strategist",
    name: "Grand Strategist",
    description: "Reach a 100-hand basic strategy accuracy streak.",
    flavor: "Cool math beneath warm candlelight.",
    icon: "trophy",
    unlocked: false,
    secret: false,
    progress: { current: 64, target: 100 },
  },
  {
    id: "blackjack-centurion",
    name: "Crown Centurion",
    description: "Collect 100 natural Blackjacks on your account.",
    flavor: "A century of instant 3:2 celebrations.",
    icon: "sparkles",
    unlocked: false,
    secret: false,
    progress: { current: 34, target: 100 },
  },
  {
    id: "insurance_payoff",
    name: "Safety Net",
    description:
      "Take insurance when the dealer has Blackjack and save your stack.",
    flavor: "Read the dealer's Ace like an open book.",
    icon: "shield",
    unlocked: true,
    secret: false,
  },
  {
    id: "even_money",
    name: "Bird in the Hand",
    description:
      "Accept Even Money on a natural Blackjack against a dealer Ace.",
    flavor: "A guaranteed 1:1 beats a coin flip for zero.",
    icon: "scale-balanced",
    unlocked: true,
    secret: false,
  },
  {
    id: "triple_split",
    name: "Rule of Three",
    description:
      "Split to three hands in a single round and win at least two.",
    flavor: "Three lanes of velvet, all moving your way.",
    icon: "layer-group",
    unlocked: false,
    secret: false,
  },
  {
    id: "fresh_shoe",
    name: "Cut Card",
    description:
      "Play deep enough into a 6-deck shoe to trigger a fresh reshuffle.",
    flavor: "Right past the yellow cut card.",
    icon: "shuffle",
    unlocked: true,
    secret: false,
  },
  {
    id: "high_roller_bet",
    name: "High Roller",
    description: "Win a hand with a $500 or larger wager on the felt.",
    flavor: "Heavy ivory chips, steady pulse.",
    icon: "sack-dollar",
    unlocked: false,
    secret: false,
  },
  {
    id: "double_after_split",
    name: "Double Indemnity",
    description: "Double down on a split hand and win.",
    flavor: "Pressing the edge after splitting the pair.",
    icon: "chart-line",
    unlocked: true,
    secret: false,
  },
  {
    id: "soft_double",
    name: "Velvet Touch",
    description: "Double down on a soft hand and beat the dealer.",
    flavor: "Turning an Ace into extra leverage.",
    icon: "wand-magic-sparkles",
    unlocked: true,
    secret: false,
  },

  // Blackjack & Cards-family secret achievements
  {
    id: "comeback_rebuy",
    name: "House Credit",
    description:
      "Top up your bankroll after running out of chips and win the very next hand.",
    flavor: "Back in the chair with a fresh stack.",
    icon: "piggy-bank",
    unlocked: false,
    secret: true,
  },
  {
    id: "push_streak",
    name: "Standoff",
    description: "Push with the dealer three hands in a row.",
    flavor: "Polite deadlock across the felt.",
    icon: "handshake",
    unlocked: false,
    secret: true,
  },
  {
    id: "close_call",
    name: "Close Call",
    description: "Stand on 12 and win when the dealer busts.",
    flavor: "Didn't even need to draw.",
    icon: "bullseye",
    unlocked: true,
    secret: true,
  },
  {
    id: "tragic_twenty",
    name: "Tragic Twenty",
    description: "Hold a 20 and lose to a dealer 21.",
    flavor: "So close you could taste the espresso.",
    icon: "heart-crack",
    unlocked: false,
    secret: true,
  },
  {
    id: "photo_finish",
    name: "Photo Finish",
    description: "Beat the dealer by exactly one point.",
    icon: "flag-checkered",
    unlocked: true,
    secret: true,
    shared: true,
  },
  {
    id: "better_with_friends",
    name: "Better with Friends",
    description: "Finish a multiplayer game with at least two human players.",
    icon: "user-group",
    unlocked: true,
    secret: true,
    shared: true,
  },
  {
    id: "full_house",
    name: "Full House",
    description: "Finish a multiplayer game with a full table of human players.",
    icon: "house",
    unlocked: false,
    secret: true,
    shared: true,
  },
  {
    id: "hot_streak",
    name: "Hot Streak",
    description: "Win five hands in a row.",
    icon: "fire",
    unlocked: true,
    secret: true,
    shared: true,
  },
  {
    id: "early_bird",
    name: "Early Bird",
    description: "Finish a game that began between 5 and 8 a.m.",
    icon: "sun-bright",
    unlocked: false,
    secret: true,
    shared: true,
  },
  {
    id: "night_owl",
    name: "Night Owl",
    description: "Finish a game that began between midnight and 5 a.m.",
    icon: "owl",
    unlocked: true,
    secret: true,
    shared: true,
  },
  {
    id: "geezer",
    name: "Locked in",
    description: "Turn the music off.",
    flavorText: "Gotta turn the music down to see better",
    icon: "volume-xmark",
    unlocked: true,
    secret: true,
    shared: true,
  },
  {
    id: "all_year_round",
    name: "All Year Round",
    description:
      "Collect all eight holiday achievements across any number of years.",
    icon: "calendar-days",
    unlocked: false,
    secret: true,
    shared: true,
  },
  {
    id: "new_year",
    name: "Auld Lang Syne",
    description: "Play a game on New Year’s Day.",
    icon: "champagne-glasses",
    unlocked: true,
    secret: true,
    shared: true,
  },
  {
    id: "lonely_heart",
    name: "Lonely Heart",
    description: "Play a game on Valentine’s Day.",
    icon: "calendar-heart",
    unlocked: false,
    secret: true,
    shared: true,
  },
  {
    id: "lucky_clover",
    name: "Lucky Clover",
    description: "Play a game on St. Patrick’s Day.",
    icon: "clover",
    unlocked: false,
    secret: true,
    shared: true,
  },
  {
    id: "easter_egg",
    name: "Easter Egg",
    description: "Play a game on Easter.",
    icon: "egg",
    unlocked: false,
    secret: true,
    shared: true,
  },
  {
    id: "fireworks",
    name: "Fireworks",
    description: "Play a game on the 4th of July.",
    icon: "sparkles",
    unlocked: false,
    secret: true,
    shared: true,
  },
  {
    id: "spooky",
    name: "Spooky",
    description: "Play a game on Halloween.",
    icon: "ghost",
    unlocked: true,
    secret: true,
    shared: true,
  },
  {
    id: "thankful",
    name: "Thankful",
    description: "Play a game on Thanksgiving.",
    icon: "turkey",
    unlocked: false,
    secret: true,
    shared: true,
  },
  {
    id: "christmas_spirit",
    name: "Christmas Spirit",
    description: "Play a game on Christmas.",
    icon: "gift",
    unlocked: false,
    secret: true,
    shared: true,
  },
];

export type TableScenarioId = "betting" | "playing" | "split" | "result";

export interface TableHandSnapshot {
  id: string;
  label: string;
  cards: readonly PlayingCardData[];
  totalLabel: string;
  bet: number;
  active?: boolean;
  outcome?: "blackjack" | "win" | "push" | "lose" | "bust";
  payoutLabel?: string;
}

export interface TableScenario {
  id: TableScenarioId;
  label: string;
  phase: "betting" | "playing" | "settled";
  shoeRemaining: number;
  shoeTotal: number;
  bankroll: number;
  currentBet: number;
  dealerCards: readonly PlayingCardData[];
  dealerTotalLabel: string;
  hands: readonly TableHandSnapshot[];
  promptEyebrow: string;
  promptHeadline: string;
  coachHint: string;
  availableActions: readonly ("hit" | "stand" | "double" | "split" | "surrender")[];
}

export const TABLE_SCENARIOS: Record<TableScenarioId, TableScenario> = {
  betting: {
    id: "betting",
    label: "Betting",
    phase: "betting",
    shoeRemaining: 234,
    shoeTotal: 312,
    bankroll: 1425,
    currentBet: 75,
    dealerCards: [],
    dealerTotalLabel: "Waiting",
    hands: [
      {
        id: "main",
        label: "Your Spot",
        cards: [],
        totalLabel: "Place Chips",
        bet: 75,
        active: true,
      },
    ],
    promptEyebrow: "New Round · Hand 15",
    promptHeadline: "Stack your wager or rebet $75 to deal.",
    coachHint: "Tip: Keep unit wagers around 2–5% of bankroll for longer shoes.",
    availableActions: [],
  },
  playing: {
    id: "playing",
    label: "Playing",
    phase: "playing",
    shoeRemaining: 218,
    shoeTotal: 312,
    bankroll: 1350,
    currentBet: 75,
    dealerCards: [
      { id: "d1", rank: "6", suit: "diamonds" },
      { id: "d2", rank: "10", suit: "spades", faceDown: true },
    ],
    dealerTotalLabel: "Showing 6",
    hands: [
      {
        id: "main",
        label: "Your Hand",
        cards: [
          { id: "p1", rank: "A", suit: "spades" },
          { id: "p2", rank: "7", suit: "hearts" },
        ],
        totalLabel: "Soft 18",
        bet: 75,
        active: true,
      },
    ],
    promptEyebrow: "Your Turn",
    promptHeadline: "Soft 18 against dealer 6 — Double Down or Stand?",
    coachHint: "Basic Strategy (6-Deck H17): Double Down on Soft 18 vs Dealer 2–6 (Stand vs 7–8, Hit vs 9–A).",
    availableActions: ["hit", "stand", "double", "surrender"],
  },
  split: {
    id: "split",
    label: "Split Hands",
    phase: "playing",
    shoeRemaining: 196,
    shoeTotal: 312,
    bankroll: 1200,
    currentBet: 200,
    dealerCards: [
      { id: "sd1", rank: "9", suit: "clubs" },
      { id: "sd2", rank: "7", suit: "hearts", faceDown: true },
    ],
    dealerTotalLabel: "Showing 9",
    hands: [
      {
        id: "split-1",
        label: "Hand 1",
        cards: [
          { id: "sp1", rank: "8", suit: "spades" },
          { id: "sp2", rank: "Q", suit: "diamonds" },
        ],
        totalLabel: "18 · Stood",
        bet: 100,
        active: false,
      },
      {
        id: "split-2",
        label: "Hand 2",
        cards: [
          { id: "sp3", rank: "8", suit: "hearts" },
          { id: "sp4", rank: "3", suit: "clubs" },
        ],
        totalLabel: "11 · Acting",
        bet: 100,
        active: true,
      },
    ],
    promptEyebrow: "Split Hand 2 of 2",
    promptHeadline: "Hard 11 on your second 8 — prime spot to Double Down.",
    coachHint: "Basic Strategy: Always Double Down on 11 vs Dealer 9 when DAS is allowed.",
    availableActions: ["hit", "stand", "double"],
  },
  result: {
    id: "result",
    label: "Natural 21",
    phase: "settled",
    shoeRemaining: 184,
    shoeTotal: 312,
    bankroll: 1612,
    currentBet: 100,
    dealerCards: [
      { id: "rd1", rank: "K", suit: "clubs" },
      { id: "rd2", rank: "9", suit: "diamonds" },
    ],
    dealerTotalLabel: "19",
    hands: [
      {
        id: "main",
        label: "Your Hand",
        cards: [
          { id: "rp1", rank: "A", suit: "spades" },
          { id: "rp2", rank: "K", suit: "hearts" },
        ],
        totalLabel: "Blackjack · 21",
        bet: 100,
        outcome: "blackjack",
        payoutLabel: "+$150 (3:2)",
      },
    ],
    promptEyebrow: "Round Complete",
    promptHeadline: "Natural Blackjack! Paid 3:2 for +$150.",
    coachHint: "Clean 3:2 natural beats dealer's pat 19 immediately.",
    availableActions: [],
  },
};

export interface DemoUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  profileIcon: string;
  memberSince: string;
}

export const DEFAULT_DEMO_USER: DemoUser = {
  id: "demo-shmemcat",
  name: "shmemcat",
  email: "emily@cards.shmem.dev",
  emailVerified: true,
  profileIcon: "crown",
  memberSince: "October 2026",
};

export interface UserOptions {
  cardBack: CardBackId;
  cardBackDisplay: "mine" | "host";
  showHandTotal: boolean;
  showPracticeStrategyChart: boolean;
  turnSoundEnabled: boolean;
  turnSoundChoice: "pop" | "chime" | "ding" | "notification";
  turnSoundVolume: number;
  motionOverride: boolean;
}

export const DEFAULT_USER_OPTIONS: UserOptions = {
  cardBack: DEFAULT_CARD_BACK,
  cardBackDisplay: "mine",
  showHandTotal: true,
  showPracticeStrategyChart: false,
  turnSoundEnabled: true,
  turnSoundChoice: "pop",
  turnSoundVolume: 0.15,
  motionOverride: false,
};
