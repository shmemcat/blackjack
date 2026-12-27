import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  advanceDealerStep,
  advanceDealStep,
  applyDouble,
  applyHit,
  applySplit,
  applyStand,
  beginDealRound,
  canSplitHand,
  createInitialTableState,
  createShoe,
  dealerShouldHit,
  evaluateHand,
  floorToMinBet,
  formatCurrency,
  getDealerUpcard,
  insuranceCostForWager,
  resetForNextBettingRound,
  resolveInsuranceDecision,
  settleHandAgainstDealer,
  summarizeSeatSettlement,
} from "../src/game/engine";
import {
  chooseBotAction,
  chooseBotWager,
  computeHiLoTrueCount,
  createDefaultBotSeats,
} from "../src/game/bots";
import { buildPracticeStreakAchievement, getUserAchievements } from "../src/lib/mockData";
import { computeAdaptiveOverlapPx } from "../src/lib/cardFanLayout";
import {
  getPeerActionCueDurationMs,
  getPeerActionCueFromEvent,
} from "../src/game/peerActionCue";
import { collectLandedTwentyOneHands } from "../src/hooks/useTwentyOneCelebration";
import {
  createEmptyPracticeStats,
  generatePracticeScenario,
  getStreakBarModel,
  recordPracticeAnswer,
} from "../src/game/practice";
import {
  createLobbyRoom,
  joinOrSyncLobbySeat,
  loadLobby,
  startLobbyRoom,
  transferGuestLobbies,
} from "../src/lib/lobbyStore";
import {
  HARD_STRATEGY,
  PAIR_STRATEGY,
  SOFT_STRATEGY,
  getBasicStrategyRecommendation,
} from "../src/game/strategy";
import type { PlayingCardData, Rank, Suit, TableSeat, TableState } from "../src/game/types";

function card(rank: Rank, suit: Suit = "spades", id?: string): PlayingCardData {
  return { id: id ?? `${rank}-${suit}-${Math.random()}`, rank, suit };
}

function makeSelfSeat(bankroll = 1000, bet = 50, id = "self"): TableSeat {
  return {
    id,
    name: id,
    displayName: id === "self" ? "Player" : id,
    iconKey: "crown",
    isBot: false,
    bankroll,
    bet,
    lastBet: bet,
    betLocked: true,
    insuranceBet: 0,
    insuranceDecided: false,
    hands: [],
    activeHandIndex: 0,
    history: [],
  };
}

function finishAllDealSteps(state: TableState): TableState {
  let current = state;
  let guard = 0;
  while (current.phase === "dealing" && guard < 40) {
    current = advanceDealStep(current);
    guard += 1;
  }
  return current;
}

describe("Blackjack 6-Deck H17 Engine", () => {
  it("builds a complete 6-deck shoe of 312 unique cards", () => {
    const shoe = createShoe(6, 1, () => 0.5);
    assert.equal(shoe.length, 312);
    assert.equal(new Set(shoe.map((c) => c.id)).size, 312);
    assert.equal(shoe.filter((c) => c.rank === "A").length, 24);
  });

  it("evaluates hard, soft, multiple-ace, natural 21, split 21, and bust hands", () => {
    const natural = evaluateHand([card("A"), card("K")], false);
    assert.equal(natural.total, 21);
    assert.equal(natural.isBlackjack, true);
    assert.equal(natural.label, "21!");

    const split21 = evaluateHand([card("A"), card("K")], true);
    assert.equal(split21.total, 21);
    assert.equal(split21.isBlackjack, false);
    assert.equal(split21.label, "21");

    const soft17 = evaluateHand([card("A"), card("6")], false);
    assert.equal(soft17.total, 17);
    assert.equal(soft17.soft, true);
    assert.equal(soft17.label, "Soft 17");

    const demoted17 = evaluateHand([card("A"), card("6"), card("10")], false);
    assert.equal(demoted17.total, 17);
    assert.equal(demoted17.soft, false);
    assert.equal(demoted17.label, "17");

    const multiAce = evaluateHand([card("A"), card("A"), card("9")], false);
    assert.equal(multiAce.total, 21);
    assert.equal(multiAce.soft, true);

    const bust = evaluateHand([card("10"), card("6"), card("8")], false);
    assert.equal(bust.total, 24);
    assert.equal(bust.isBust, true);
  });

  it("enforces H17 dealer rules (hits Soft 17, stands Hard 17)", () => {
    assert.equal(dealerShouldHit([card("10"), card("6")]), true);
    assert.equal(dealerShouldHit([card("A"), card("6")]), true);
    assert.equal(dealerShouldHit([card("10"), card("7")]), false);
    assert.equal(dealerShouldHit([card("A"), card("7")]), false);
  });

  it("pays Natural 21 at exact 3:2 including $5 odd bets and floors future bets to $5", () => {
    const dealer18 = evaluateHand([card("10"), card("8")], false);
    const res = settleHandAgainstDealer(
      {
        id: "h1",
        cards: [card("A"), card("K")],
        wager: 5,
        status: "blackjack",
        isSplit: false,
        isDoubled: false,
      },
      dealer18,
    );
    assert.equal(res.outcome, "blackjack");
    assert.equal(res.net, 7.5);
    assert.equal(res.payout, 12.5);
    assert.equal(formatCurrency(1007.5), "$1,007.50");
    assert.equal(formatCurrency(1000), "$1,000");

    assert.equal(floorToMinBet(27.5), 25);
    assert.equal(floorToMinBet(4.5), 0);

    const state = createInitialTableState({
      id: "odd-bankroll",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(27.5, 50)],
    });
    const reset = resetForNextBettingRound(state);
    assert.equal(reset.seats[0].bet, 25);
  });

  it("executes a full rigged solo round with Double Down and dealer H17 bust", () => {
    let state = createInitialTableState({
      id: "solo-test",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(1000, 100)],
    });
    state = {
      ...state,
      shoe: [
        card("5", "hearts", "c1"),
        card("A", "diamonds", "c2"), // Dealer Pass 1: hole card (face-down)
        card("6", "spades", "c3"),
        card("6", "clubs", "c4"), // Dealer Pass 2: upcard (face-up)
        card("9", "hearts", "c5"),
        card("6", "diamonds", "c6"),
        card("10", "clubs", "c7"),
        ...state.shoe,
      ],
    };

    state = beginDealRound(state);
    assert.equal(state.phase, "dealing");
    assert.equal(state.seats[0].bankroll, 900);

    // 4 cards + 1 landing beat
    for (let i = 0; i < 4; i += 1) {
      state = advanceDealStep(state);
    }
    assert.equal(state.phase, "dealing");
    state = advanceDealStep(state);
    assert.equal(state.phase, "player_turn");
    assert.equal(state.seats[0].hands[0].cards.length, 2);
    assert.equal(state.dealer.cards[0].faceDown, true);
    assert.equal(state.dealer.cards[1].faceDown, false);
    assert.equal(getDealerUpcard(state.dealer)?.rank, "6");

    // Double down on 11 -> wager becomes 200, bankroll 800, draws 9 -> 20, moves to dealer_turn
    state = applyDouble(state, "self");
    assert.equal(state.phase, "dealer_turn");
    assert.equal(state.seats[0].bankroll, 800);
    assert.equal(state.seats[0].hands[0].wager, 200);
    assert.equal(evaluateHand(state.seats[0].hands[0].cards, false).total, 20);

    // Dealer reveals Soft 17, hits to 13, hits to 23 bust, settles -> player wins +200
    state = advanceDealerStep(state);
    assert.equal(state.dealer.holeRevealed, true);
    state = advanceDealerStep(state);
    assert.equal(state.dealer.cards.length, 3);
    state = advanceDealerStep(state);
    assert.equal(state.dealer.cards.length, 4);
    state = advanceDealerStep(state);

    assert.equal(state.phase, "settled");
    assert.equal(state.seats[0].bankroll, 1200);
    assert.equal(state.seats[0].hands[0].outcome, "win");
    assert.equal(state.seats[0].history.length, 1);
    assert.equal(state.seats[0].history[0].net, 200);
  });

  it("supports splitting pairs (with 2-card flight event), re-splitting up to 3 hands, and auto-standing Split Aces", () => {
    let state = createInitialTableState({
      id: "split-aces",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(1000, 50)],
    });
    state = {
      ...state,
      shoe: [
        card("A", "spades", "s1"),
        card("9", "clubs", "s2"),
        card("A", "hearts", "s3"),
        card("8", "diamonds", "s4"),
        card("K", "clubs", "s5"),
        card("9", "hearts", "s6"),
        ...state.shoe,
      ],
    };

    state = finishAllDealSteps(beginDealRound(state));
    assert.equal(state.phase, "player_turn");

    state = applySplit(state, "self");
    assert.equal(state.seats[0].hands.length, 2);
    assert.equal(state.seats[0].bankroll, 900);
    assert.equal(state.lastEvent?.cards?.length, 2);
    assert.equal(state.phase, "dealer_turn");

    state = advanceDealerStep(state);
    state = advanceDealerStep(state);
    assert.equal(state.phase, "settled");
    assert.equal(state.seats[0].hands[0].outcome, "win");
    assert.equal(state.seats[0].hands[1].outcome, "win");
    assert.equal(state.seats[0].bankroll, 1100);

    // Re-splitting 8s up to 3 hands max
    let resplit = createInitialTableState({
      id: "resplit-8s",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(1000, 50)],
    });
    resplit = {
      ...resplit,
      shoe: [
        card("8", "spades", "r1"),
        card("6", "clubs", "r2"),
        card("8", "hearts", "r3"),
        card("10", "diamonds", "r4"),
        card("8", "diamonds", "r5"), // hand 1 gets another 8
        card("2", "clubs", "r6"),
        card("8", "clubs", "r7"), // hand 1a gets a 4th 8 (should NOT be splittable past MAX_SPLIT_HANDS=3)
        card("3", "hearts", "r8"),
        ...resplit.shoe,
      ],
    };
    resplit = finishAllDealSteps(beginDealRound(resplit));
    resplit = applySplit(resplit, "self");
    assert.equal(resplit.seats[0].hands.length, 2);
    assert.equal(canSplitHand(resplit.seats[0], resplit.seats[0].hands[0]), true);

    resplit = applySplit(resplit, "self");
    assert.equal(resplit.seats[0].hands.length, 3);
    // 4th split blocked at MAX_SPLIT_HANDS
    assert.equal(canSplitHand(resplit.seats[0], resplit.seats[0].hands[0]), false);
  });

  it("flips dealer hole card via dealer_turn on dealer Blackjack and settles Insurance / Even Money accurately", () => {
    // Case A: Dealer has Blackjack, player took $50 insurance on $100 bet -> net $0, bankroll 1000
    let state = createInitialTableState({
      id: "ins-bj",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(1000, 100)],
    });
    state = {
      ...state,
      shoe: [
        card("9", "hearts", "i1"),
        card("K", "diamonds", "i2"), // Dealer Pass 1: hole card (face-down)
        card("8", "clubs", "i3"),
        card("A", "spades", "i4"), // Dealer Pass 2: Ace upcard (face-up)
        ...state.shoe,
      ],
    };

    state = finishAllDealSteps(beginDealRound(state));
    assert.equal(state.phase, "insurance");

    state = resolveInsuranceDecision(state, "self", true);
    // Must pass through dealer_turn so hole card flips in 3D before settling!
    assert.equal(state.phase, "dealer_turn");
    assert.equal(state.dealer.holeRevealed, false);

    state = advanceDealerStep(state); // 3D flip
    assert.equal(state.dealer.holeRevealed, true);
    assert.equal(state.lastEvent?.kind, "dealer_flip");

    state = advanceDealerStep(state); // settle
    assert.equal(state.phase, "settled");
    assert.equal(state.seats[0].bankroll, 1000);
    assert.equal(state.seats[0].history[0].net, 0);
    assert.match(state.statusMessage, /Insurance saved/);

    // Case B: Even Money (Player Natural 21 + Dealer Ace + takes insurance) pays +$100 BOTH ways!
    for (const dealerHole of ["K", "7"] as const) {
      let em = createInitialTableState({
        id: `even-money-${dealerHole}`,
        mode: "solo",
        roomCode: null,
        seats: [makeSelfSeat(1000, 100)],
      });
      em = {
        ...em,
        shoe: [
          card("A", "hearts", `em1-${dealerHole}`),
          card(dealerHole, "diamonds", `em2-${dealerHole}`), // Dealer Pass 1: hole card
          card("Q", "clubs", `em3-${dealerHole}`),
          card("A", "spades", `em4-${dealerHole}`), // Dealer Pass 2: Ace upcard
          ...em.shoe,
        ],
      };
      em = finishAllDealSteps(beginDealRound(em));
      assert.equal(em.phase, "insurance");
      em = resolveInsuranceDecision(em, "self", true);
      while (em.phase === "dealer_turn") {
        em = advanceDealerStep(em);
      }
      assert.equal(em.phase, "settled");
      assert.equal(em.seats[0].bankroll, 1100);
      assert.equal(em.seats[0].history[0].net, 100);
      assert.equal(em.seats[0].history[0].outcomeLabel, "Even Money");
    }

    // Case C: Insurance taken, dealer does NOT have Blackjack -> emits insurance_lost, continues play, includes -ins in net
    let insLost = createInitialTableState({
      id: "ins-lost",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(1000, 100)],
    });
    insLost = {
      ...insLost,
      shoe: [
        card("10", "hearts", "il1"),
        card("8", "diamonds", "il2"), // Dealer Pass 1: hole card
        card("9", "clubs", "il3"),
        card("A", "spades", "il4"), // Dealer Pass 2: Ace upcard (Soft 19 -> stands)
        ...insLost.shoe,
      ],
    };
    insLost = finishAllDealSteps(beginDealRound(insLost));
    assert.equal(insLost.phase, "insurance");
    insLost = resolveInsuranceDecision(insLost, "self", true);
    assert.equal(insLost.phase, "player_turn");
    assert.equal(insLost.lastEvent?.kind, "insurance_lost");
    assert.equal(insLost.seats[0].bankroll, 850); // 1000 - 100 bet - 50 insurance

    insLost = applyStand(insLost, "self");
    while (insLost.phase === "dealer_turn") {
      insLost = advanceDealerStep(insLost);
    }
    assert.equal(insLost.phase, "settled");
    // Main hand pushes (19 vs 19 -> returns $100 -> bankroll 950), net is -$50 from insurance!
    assert.equal(insLost.seats[0].bankroll, 950);
    assert.equal(insLost.seats[0].history[0].net, -50);
  });

  it("triggers cut-card reshuffle on the next round and sits out broke seats cleanly", () => {
    let state = createInitialTableState({
      id: "shoe-cut",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(1000, 50), makeSelfSeat(2, 50, "broke-guest")],
    });
    // Force shoe below cut card
    state = { ...state, shoe: state.shoe.slice(0, 10), needsShuffle: true };
    const started = beginDealRound(state);
    assert.equal(started.shoeNumber, 2);
    assert.equal(started.shoe.length, 312);
    assert.equal(started.lastEvent?.kind, "shuffle");
    // Broke seat sits out with 0 hands instead of creating a $0 hand
    assert.equal(started.seats[0].hands.length, 1);
    assert.equal(started.seats[1].hands.length, 0);
  });

  it("records per-seat history and distinct summaries in multi-human Online rooms", () => {
    const host = makeSelfSeat(1000, 50, "self");
    const guest = makeSelfSeat(1000, 50, "claire");
    let state = createInitialTableState({
      id: "online-multi-human",
      mode: "online",
      roomCode: "VELVET",
      seats: [host, guest],
    });
    // Host gets 10+10=20 (wins), Guest gets 10+6=16 then hits 10 (busts), Dealer gets 9+9=18
    state = {
      ...state,
      shoe: [
        card("10", "hearts", "mh1"),
        card("10", "spades", "mh2"),
        card("9", "clubs", "mh3"),
        card("K", "diamonds", "mh4"),
        card("6", "hearts", "mh5"),
        card("9", "diamonds", "mh6"),
        card("Q", "spades", "mh7"), // guest hits -> 26 bust
        ...state.shoe,
      ],
    };

    state = finishAllDealSteps(beginDealRound(state));
    state = applyStand(state, "self");
    state = applyHit(state, "claire"); // busts and advances to dealer
    while (state.phase === "dealer_turn") {
      state = advanceDealerStep(state);
    }
    assert.equal(state.phase, "settled");

    const hostSummary = summarizeSeatSettlement(state.seats[0], state.dealer.cards);
    const guestSummary = summarizeSeatSettlement(state.seats[1], state.dealer.cards);
    assert.equal(hostSummary?.totalNet, 50);
    assert.equal(guestSummary?.totalNet, -50);
    assert.match(hostSummary?.headline ?? "", /You win/);
    assert.match(guestSummary?.headline ?? "", /Busted/);
    assert.equal(state.seats[0].history[0].net, 50);
    assert.equal(state.seats[1].history[0].net, -50);
  });

  it("deals round-robin and rotates turns clockwise across an Online 6-max table", () => {
    const self = makeSelfSeat(1000, 50);
    const bots = createDefaultBotSeats().map((b) => ({
      ...b,
      bet: 25,
      betLocked: true,
    }));
    let state = createInitialTableState({
      id: "online-test",
      mode: "online",
      roomCode: "VELVET",
      seats: [self, ...bots],
    });
    state = {
      ...state,
      shoe: Array.from({ length: 60 }, (_, i) =>
        card(i % 2 === 0 ? "5" : "6", "spades", `o-${i}`),
      ),
    };

    state = beginDealRound(state);
    assert.equal(state.dealQueue.length, 14);
    state = finishAllDealSteps(state);
    assert.equal(state.phase, "player_turn");
    assert.equal(state.activeSeatIndex, 0);

    state = applyStand(state, "self");
    assert.equal(state.activeSeatIndex, 1);
    assert.equal(state.seats[state.activeSeatIndex].id, "claire");

    while (state.phase === "player_turn") {
      const current = state.seats[state.activeSeatIndex];
      state = applyHit(state, current.id);
      if (
        state.phase === "player_turn" &&
        state.seats[state.activeSeatIndex].id === current.id
      ) {
        state = applyStand(state, current.id);
      }
    }
    assert.equal(state.phase, "dealer_turn");
    while (state.phase === "dealer_turn") {
      state = advanceDealerStep(state);
    }
    assert.equal(state.phase, "settled");
    for (const seat of state.seats) {
      assert.ok(seat.hands[0].outcome);
      assert.equal(seat.history.length, 1);
    }
  });
});

describe("6-Deck H17 Basic Strategy & Bot Sanity", () => {
  it("orders strategy table rows from small to big", () => {
    assert.deepEqual(
      HARD_STRATEGY.map((r) => r.hand),
      ["8 or less", "9", "10", "11", "12", "13–14", "15", "16", "17", "18+"],
    );
    assert.deepEqual(
      SOFT_STRATEGY.map((r) => r.hand),
      ["A,2–A,3", "A,4–A,5", "A,6", "A,7", "A,8", "A,9"],
    );
    assert.deepEqual(
      PAIR_STRATEGY.map((r) => r.hand),
      ["2,2–3,3", "4,4", "5,5", "6,6", "7,7", "8,8", "9,9", "10,10", "A,A"],
    );
  });

  it("matches published 6-Deck H17 chart including Soft 12 fallback", () => {
    assert.equal(
      getBasicStrategyRecommendation([card("10"), card("6")], card("K"), {
        canDouble: true,
        canSplit: false,
      })?.action,
      "hit",
    );
    assert.equal(
      getBasicStrategyRecommendation([card("6"), card("5")], card("A"), {
        canDouble: true,
        canSplit: false,
      })?.action,
      "double",
    );
    assert.equal(
      getBasicStrategyRecommendation([card("A"), card("7")], card("6"), {
        canDouble: true,
        canSplit: false,
      })?.action,
      "double",
    );
    assert.equal(
      getBasicStrategyRecommendation([card("A"), card("7")], card("6"), {
        canDouble: false,
        canSplit: false,
      })?.action,
      "stand",
    );
    assert.equal(
      getBasicStrategyRecommendation(
        [card("8", "hearts"), card("8", "spades")],
        card("10"),
        { canDouble: true, canSplit: true },
      )?.action,
      "split",
    );
    // Soft 12 (A,A) when unable to split MUST Hit (never Stand vs dealer 6!)
    assert.equal(
      getBasicStrategyRecommendation(
        [card("A", "hearts"), card("A", "spades")],
        card("6"),
        { canDouble: true, canSplit: false },
      )?.action,
      "hit",
    );
  });

  it("cautious bots stand rather than hit when declining a Soft 19 double", () => {
    const cautiousSeat: TableSeat = {
      ...makeSelfSeat(500, 25, "theo"),
      isBot: true,
      botStyle: "cautious",
      hands: [
        {
          id: "h1",
          cards: [card("A", "spades"), card("8", "hearts")],
          wager: 25,
          status: "active",
          isSplit: false,
          isDoubled: false,
        },
      ],
    };
    // rng() = 0.1 triggers cautious decline of double on A,8 vs 6 -> MUST stand!
    assert.equal(chooseBotAction(cautiousSeat, card("6"), () => 0.1), "stand");
  });
});

describe("1,000-Round Fuzz Invariant Audit (Solo & 6-Max)", () => {
  function seededRng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 0x100000000;
    };
  }

  it("preserves exact chip accounting, H17 rules, unique cards, and termination across 600 solo + 400 online 6-max rounds", () => {
    const rng = seededRng(20261223);

    // 1. 600 Solo rounds with full basic strategy (including splits, doubles, insurance)
    let solo = createInitialTableState({
      id: "fuzz-solo",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(5000, 25)],
      rng,
    });

    let splitsSeen = 0;
    let doublesSeen = 0;
    let insurancesSeen = 0;
    let shufflesSeen = 0;

    for (let r = 0; r < 600; r += 1) {
      if (solo.seats[0].bankroll < 50) {
        solo = {
          ...solo,
          seats: [{ ...solo.seats[0], bankroll: 5000, bet: 25, lastBet: 25 }],
        };
      }
      const bankrollBefore = solo.seats[0].bankroll;
      const shoeBefore = solo.shoeNumber;
      solo = beginDealRound(solo, rng);
      if (solo.shoeNumber > shoeBefore) shufflesSeen += 1;

      solo = finishAllDealSteps(solo);

      if (solo.phase === "insurance") {
        insurancesSeen += 1;
        // Alternate taking and declining insurance to exercise both branches
        solo = resolveInsuranceDecision(solo, "self", r % 2 === 0);
      }

      let guard = 0;
      while (solo.phase === "player_turn" && guard < 40) {
        guard += 1;
        const seat = solo.seats[0];
        const hand = seat.hands[seat.activeHandIndex];
        const canDbl = hand.cards.length === 2 && seat.bankroll >= hand.wager;
        const canSpl =
          canSplitHand(seat, hand);
        const rec = getBasicStrategyRecommendation(
          hand.cards,
          getDealerUpcard(solo.dealer),
          { canDouble: canDbl, canSplit: canSpl },
        );
        const action = rec?.action ?? "stand";
        if (action === "split") {
          splitsSeen += 1;
          solo = applySplit(solo, "self", rng);
        } else if (action === "double") {
          doublesSeen += 1;
          solo = applyDouble(solo, "self", rng);
        } else if (action === "hit") {
          solo = applyHit(solo, "self", rng);
        } else {
          solo = applyStand(solo, "self");
        }
      }
      assert.ok(guard < 40, "Solo player_turn did not terminate");

      let dGuard = 0;
      while (solo.phase === "dealer_turn" && dGuard < 20) {
        dGuard += 1;
        solo = advanceDealerStep(solo, rng);
      }
      assert.equal(solo.phase, "settled");
      assert.equal(solo.dealer.holeRevealed, true);

      // Unique cards across dealer and all player hands
      const roundCards = [
        ...solo.dealer.cards,
        ...solo.seats[0].hands.flatMap((h) => h.cards),
      ];
      assert.equal(
        new Set(roundCards.map((c) => c.id)).size,
        roundCards.length,
        "Duplicate card ID detected in solo round",
      );

      // Exact chip conservation
      const summary = summarizeSeatSettlement(solo.seats[0], solo.dealer.cards)!;
      assert.ok(summary);
      assert.ok(solo.seats[0].bankroll >= 0, "Negative bankroll");
      assert.equal(
        solo.seats[0].bankroll,
        Math.round((bankrollBefore + summary.totalNet) * 100) / 100,
        `Chip conservation mismatch on solo round ${r + 1}`,
      );

      // Dealer H17 rule check when any non-bust non-BJ hand existed
      const anyLive = solo.seats[0].hands.some(
        (h) => h.status !== "busted" && h.status !== "blackjack",
      );
      if (anyLive) {
        assert.equal(
          dealerShouldHit(solo.dealer.cards),
          false,
          "Dealer stopped early violating H17",
        );
      }

      solo = resetForNextBettingRound(solo);
      assert.equal(solo.seats[0].bet % 5, 0, "Bet is not a multiple of $5");
    }

    assert.ok(splitsSeen > 5, `Expected splits in fuzz run, saw ${splitsSeen}`);
    assert.ok(doublesSeen > 20, `Expected doubles in fuzz run, saw ${doublesSeen}`);
    assert.ok(insurancesSeen > 15, `Expected insurance prompts, saw ${insurancesSeen}`);
    assert.ok(shufflesSeen >= 5, `Expected shoe reshuffles, saw ${shufflesSeen}`);

    // 2. 400 Online 6-max rounds with all 6 seats
    let online = createInitialTableState({
      id: "fuzz-online",
      mode: "online",
      roomCode: "VELVET",
      seats: [makeSelfSeat(5000, 25), ...createDefaultBotSeats()],
      rng,
    });

    for (let r = 0; r < 400; r += 1) {
      online = {
        ...online,
        seats: online.seats.map((s) => ({
          ...s,
          bankroll: s.bankroll < 50 ? 2000 : s.bankroll,
          bet: 25,
          betLocked: true,
        })),
      };
      const beforeStacks = online.seats.map((s) => s.bankroll);

      online = finishAllDealSteps(beginDealRound(online, rng));
      if (online.phase === "insurance") {
        online = resolveInsuranceDecision(online, "self", r % 3 === 0);
      }

      let guard = 0;
      while (online.phase === "player_turn" && guard < 120) {
        guard += 1;
        const seat = online.seats[online.activeSeatIndex];
        const action = chooseBotAction(seat, getDealerUpcard(online.dealer), rng);
        if (action === "hit") online = applyHit(online, seat.id, rng);
        else if (action === "double") online = applyDouble(online, seat.id, rng);
        else if (action === "split") online = applySplit(online, seat.id, rng);
        else online = applyStand(online, seat.id);
      }
      assert.ok(guard < 120, "Online 6-max turn loop did not terminate");

      let dGuard = 0;
      while (online.phase === "dealer_turn" && dGuard < 20) {
        dGuard += 1;
        online = advanceDealerStep(online, rng);
      }
      assert.equal(online.phase, "settled");

      // Exact chip conservation across ALL 6 seats
      for (let i = 0; i < online.seats.length; i += 1) {
        const seat = online.seats[i];
        const summary = summarizeSeatSettlement(seat, online.dealer.cards)!;
        assert.ok(seat.bankroll >= 0);
        assert.equal(
          seat.bankroll,
          Math.round((beforeStacks[i] + summary.totalNet) * 100) / 100,
          `Chip mismatch for seat ${seat.id} on online round ${r + 1}`,
        );
      }

      online = resetForNextBettingRound(online);
    }
  });
});

describe("Strategy Practice Drill Engine & Streak Bar", () => {
  it("generates valid non-blackjack 2-card drills across hard, soft, and pair categories", () => {
    let seed = 42;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const seen = new Set<string>();
    for (let i = 0; i < 120; i += 1) {
      const drill = generatePracticeScenario(rng);
      seen.add(drill.category);
      assert.equal(drill.playerCards.length, 2);
      assert.equal(drill.dealerHoleCard.faceDown, true);
      assert.equal(drill.dealerUpcard.faceDown, false);
      const ev = evaluateHand(drill.playerCards, false);
      assert.equal(ev.isBlackjack, false, "Drill should never deal a natural 21");
      assert.ok(drill.recommendation.action);
      if (drill.recommendation.action === "split") {
        assert.equal(drill.canSplit, true);
      }
    }
    assert.deepEqual([...seen].sort(), ["hard", "pairs", "soft"]);
  });

  it("tracks current/best streak and computes 10-step green milestone progress bar windows", () => {
    let stats = createEmptyPracticeStats();
    for (let i = 0; i < 12; i += 1) {
      stats = recordPracticeAnswer(stats, true, "hard");
    }
    assert.equal(stats.currentStreak, 12);
    assert.equal(stats.bestStreak, 12);

    stats = recordPracticeAnswer(stats, false, "soft");
    assert.equal(stats.currentStreak, 0);
    assert.equal(stats.bestStreak, 12);
    assert.equal(stats.totalAnswered, 13);
    assert.equal(stats.totalCorrect, 12);

    const bar0 = getStreakBarModel(0);
    assert.equal(bar0.fillPercent, 0);
    assert.deepEqual(bar0.milestones.map((m) => m.value), [10, 20, 30, 40, 50]);
    assert.equal(bar0.milestones.every((m) => !m.reached), true);

    const bar24 = getStreakBarModel(24);
    assert.equal(bar24.fillPercent, 48);
    assert.deepEqual(
      bar24.milestones.map((m) => m.reached),
      [true, true, false, false, false],
    );

    const bar50 = getStreakBarModel(50);
    assert.equal(bar50.fillPercent, 100);
    assert.equal(bar50.milestones.every((m) => m.reached), true);

    const bar51 = getStreakBarModel(51);
    assert.equal(bar51.windowStart, 50);
    assert.equal(bar51.windowEnd, 100);
    assert.deepEqual(bar51.milestones.map((m) => m.value), [60, 70, 80, 90, 100]);
    assert.equal(bar51.fillPercent, 2);
  });
});

describe("Online Lobby & Guest-to-Account Seat Continuity", () => {
  it("upgrades a guest lobby seat in-place on sign-in without creating a duplicate seat", () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    };

    const created = createLobbyRoom({
      code: "TEST21",
      capacity: 4,
      bankroll: 1000,
      user: null,
      guestName: "TempGuest",
    });
    assert.equal(created.seats.length, 1);
    assert.equal(created.seats[0].name, "TempGuest");

    const demoUser = {
      id: "demo-emily",
      name: "shmemcat",
      email: "emily@cards.shmem.dev",
      emailVerified: true,
      profileIcon: "cat",
      memberSince: "2026",
    };

    // Guest signs in -> transfers their lobby seat in-place
    transferGuestLobbies(demoUser);
    const afterTransfer = loadLobby("TEST21")!;
    assert.equal(afterTransfer.seats.length, 1);
    assert.equal(afterTransfer.seats[0].name, "shmemcat");
    assert.equal(afterTransfer.seats[0].actorKey, "account:demo-emily");
    assert.equal(afterTransfer.hostActorKey, "account:demo-emily");

    // Returning to the lobby while signed in reuses the same single seat
    const rejoined = joinOrSyncLobbySeat(afterTransfer, demoUser);
    assert.equal(rejoined.lobby.seats.length, 1);
    assert.equal(rejoined.seatIndex, 0);

    // Starting with fillBots fills remaining 3 seats with bots to capacity 4
    const started = startLobbyRoom(rejoined.lobby, true);
    assert.equal(started.stage, "started");
    assert.equal(started.seats.length, 4);
    assert.equal(started.seats[0].isBot, false);
    assert.equal(started.seats.slice(1).every((s) => s.isBot), true);
  });
});

describe("Audited Dealer & Pro Bot Engine (Hi-Lo + Illustrious 18)", () => {
  it("handles multi-Ace dealer hands cleanly and never hits Hard 17-21 or Soft 18-21", () => {
    // Reproduces A♥, 2♥, A♠, 9♣ -> Hard 13 (must hit) -> + 7♠ = Hard 20 (must stand)
    const hand4 = [card("2", "hearts"), card("A", "hearts"), card("A", "spades"), card("9", "clubs")];
    const ev4 = evaluateHand(hand4, false);
    assert.equal(ev4.total, 13);
    assert.equal(ev4.soft, false);
    assert.equal(dealerShouldHit(hand4), true);

    const hand5 = [...hand4, card("7", "spades")];
    const ev5 = evaluateHand(hand5, false);
    assert.equal(ev5.total, 20);
    assert.equal(ev5.soft, false);
    assert.equal(dealerShouldHit(hand5), false);

    // Exhaustive stop verification for Hard 17..21 and Soft 18..21
    assert.equal(dealerShouldHit([card("10"), card("7")]), false);
    assert.equal(dealerShouldHit([card("10"), card("8")]), false);
    assert.equal(dealerShouldHit([card("10"), card("9")]), false);
    assert.equal(dealerShouldHit([card("10"), card("Q")]), false);
    assert.equal(dealerShouldHit([card("A"), card("7")]), false);
    assert.equal(dealerShouldHit([card("A"), card("8")]), false);
    assert.equal(dealerShouldHit([card("A"), card("9")]), false);
    assert.equal(dealerShouldHit([card("A"), card("6")]), true);
  });

  it("splits pairs, applies Illustrious 18 Hi-Lo deviations, and never violates play invariants", () => {
    const bots = createDefaultBotSeats();
    const boldBot = bots.find((b) => b.botStyle === "bold")!;
    const steadyBot = bots.find((b) => b.botStyle === "steady")!;

    // Bots now split Aces and 8s per Wizard of Odds 6-Deck H17 DAS
    const acesSeat: TableSeat = {
      ...steadyBot,
      hands: [{ id: "h1", cards: [card("A", "spades"), card("A", "hearts")], wager: 50, status: "active", isSplit: false, isDoubled: false }],
    };
    assert.equal(chooseBotAction(acesSeat, card("10", "clubs")), "split");

    // Illustrious 18 #1: Hard 16 vs 10 stands at TC >= 0, hits at TC < 0
    const hard16Seat: TableSeat = {
      ...boldBot,
      hands: [{ id: "h2", cards: [card("10", "spades"), card("6", "hearts")], wager: 100, status: "active", isSplit: false, isDoubled: false }],
    };
    assert.equal(chooseBotAction(hard16Seat, card("10", "diamonds"), () => 0.5, { trueCount: 1 }), "stand");
    assert.equal(chooseBotAction(hard16Seat, card("10", "diamonds"), () => 0.5, { trueCount: -2 }), "hit");

    // Illustrious 18 #5: Hard 10 vs 10 doubles at TC >= +4
    const hard10Seat: TableSeat = {
      ...boldBot,
      hands: [{ id: "h3", cards: [card("6", "spades"), card("4", "hearts")], wager: 100, status: "active", isSplit: false, isDoubled: false }],
    };
    assert.equal(chooseBotAction(hard10Seat, card("10", "clubs"), () => 0.5, { trueCount: 4.5 }), "double");

    // Fair Hi-Lo True Count on a fresh balanced shoe is 0; removing 12 low cards raises TC > 0
    const fullShoe = createShoe(6, 1, () => 0.5);
    assert.equal(computeHiLoTrueCount(fullShoe), 0);
    const lowRemoved = fullShoe.filter((c, i) => !(c.rank === "2" && i < 120));
    assert.ok(computeHiLoTrueCount(lowRemoved) > 0);
    assert.ok(chooseBotWager(boldBot, () => 0.5, 4) > chooseBotWager(boldBot, () => 0.5, -2));

    // Sanity invariant: never hit Hard 17..20 across extreme true counts
    for (const bot of bots) {
      const pat20Seat: TableSeat = {
        ...bot,
        hands: [{ id: "h20", cards: [card("K", "spades"), card("Q", "hearts")], wager: 50, status: "active", isSplit: false, isDoubled: false }],
      };
      for (const tc of [-6, 0, 2]) {
        const act = chooseBotAction(pat20Seat, card("A", "spades"), () => 0.5, { trueCount: tc });
        assert.equal(act, "stand");
      }
    }
  });
});

describe("Tiered Strategy Practice Streak & Expanded Achievements", () => {
  it("computes Bronze (10), Silver (25), and Gold (50) tiers for best practice streak", () => {
    const locked = buildPracticeStreakAchievement(7);
    assert.equal(locked.unlocked, false);
    assert.equal(locked.tier, undefined);
    assert.equal(locked.name, "Sharp Study");

    const bronze = buildPracticeStreakAchievement(10);
    assert.equal(bronze.unlocked, true);
    assert.equal(bronze.tier, "bronze");
    assert.equal(bronze.name, "Sharp Study");

    const silver = buildPracticeStreakAchievement(25);
    assert.equal(silver.unlocked, true);
    assert.equal(silver.tier, "silver");
    assert.equal(silver.name, "Card Scholar");

    const gold = buildPracticeStreakAchievement(64);
    assert.equal(gold.unlocked, true);
    assert.equal(gold.tier, "gold");
    assert.equal(gold.name, "Parlor Savant");

    const all = getUserAchievements(25);
    assert.equal(all.length, 44);
    assert.equal(all.some((a) => a.id === "practice_streak" && a.tier === "silver"), true);
  });
});

describe("Adaptive Overflow-Safe Card Fan Squish", () => {
  it("keeps default overlap when cards fit, squishes only as needed on overflow, and never covers top-left rank", () => {
    // 2 cards in a 196px peer slot: 52 + 30 = 82px <= 196px -> stays at -22px
    assert.equal(
      computeAdaptiveOverlapPx({
        availableWidth: 196,
        cardWidth: 52,
        defaultOverlap: 22,
        minVisibleStep: 19,
        handCardCounts: [2],
      }),
      -22,
    );

    // 5-card split [3, 2] in a 196px slot: natural 2*52 + 3*30 + 8 = 202px > 196px
    // neededStep = (196 - 104 - 8) / 3 = 28px -> overlap = -(52 - 28) = -24px
    assert.equal(
      computeAdaptiveOverlapPx({
        availableWidth: 196,
        cardWidth: 52,
        defaultOverlap: 22,
        minVisibleStep: 19,
        handCardCounts: [3, 2],
      }),
      -24,
    );

    // Extreme 8-card split [4, 4] in a 196px slot: clamps at minVisibleStep = 19px -> overlap = -33px
    assert.equal(
      computeAdaptiveOverlapPx({
        availableWidth: 196,
        cardWidth: 52,
        defaultOverlap: 22,
        minVisibleStep: 19,
        handCardCounts: [4, 4],
      }),
      -33,
    );
  });
});

describe("Natural Blackjack Celebration Target Detection", () => {
  it("celebrates only Natural Blackjacks (initial 2-card 21) while ignoring unnatural 21s, split 21s, flying cards, and hidden hole cards", () => {
    const base = createInitialTableState({
      id: "celebrate-test",
      mode: "online",
      roomCode: "PARTY1",
      seats: [makeSelfSeat(1000, 50), ...createDefaultBotSeats().slice(0, 2)],
    });

    const pCard1 = card("A", "spades", "p1");
    const pCard2 = card("K", "hearts", "p2");
    const peerNat1 = card("Q", "clubs", "pn1");
    const peerNat2 = card("A", "diamonds", "pn2");
    const botCard1 = card("7", "clubs", "b1");
    const botCard2 = card("7", "diamonds", "b2");
    const botCard3 = card("7", "hearts", "b3");
    const splitCard1 = card("A", "clubs", "sp1");
    const splitCard2 = card("10", "spades", "sp2");
    const dHole = { ...card("10", "clubs", "d1"), faceDown: true };
    const dUp = card("A", "diamonds", "d2");

    const stateWithNaturalsAndUnnaturals: TableState = {
      ...base,
      roundNumber: 3,
      dealer: { cards: [dHole, dUp], holeRevealed: false },
      seats: [
        {
          ...base.seats[0],
          hands: [
            { id: "r3-self-h1", cards: [pCard1, pCard2], wager: 50, status: "blackjack", isSplit: false, isDoubled: false },
            { id: "r3-self-split21", cards: [splitCard1, splitCard2], wager: 50, status: "stood", isSplit: true, isDoubled: false },
          ],
        },
        {
          ...base.seats[1],
          hands: [{ id: "r3-claire-unnatural", cards: [botCard1, botCard2, botCard3], wager: 25, status: "stood", isSplit: false, isDoubled: false }],
        },
        {
          ...base.seats[2],
          hands: [{ id: "r3-theo-natural", cards: [peerNat1, peerNat2], wager: 25, status: "blackjack", isSplit: false, isDoubled: false }],
        },
      ],
    };

    // While natural cards are still mid-flight and dealer hole is unrevealed -> zero celebrations yet
    assert.deepEqual(
      collectLandedTwentyOneHands(stateWithNaturalsAndUnnaturals, "self", new Set(["p2", "pn2"])),
      [],
    );

    // Once landed -> only Natural Blackjacks (self + Theo) trigger; 3-card 21 (Claire), split 21, and hidden dealer do not
    assert.deepEqual(
      collectLandedTwentyOneHands(stateWithNaturalsAndUnnaturals, "self", new Set()),
      [
        { id: "r3-self-h1", isPeer: false },
        { id: "r3-theo-natural", isPeer: true },
      ],
    );

    // While dealer natural Blackjack hole card is mid-flip -> dealer celebration is still held back
    const revealedNatural: TableState = {
      ...stateWithNaturalsAndUnnaturals,
      dealer: { cards: [{ ...dHole, faceDown: false }, dUp], holeRevealed: true },
    };
    assert.deepEqual(
      collectLandedTwentyOneHands(revealedNatural, "self", new Set(), true),
      [
        { id: "r3-self-h1", isPeer: false },
        { id: "r3-theo-natural", isPeer: true },
      ],
    );

    // Once dealer hole flip finishes (stationary) -> dealer natural Blackjack triggers
    assert.deepEqual(
      collectLandedTwentyOneHands(revealedNatural, "self", new Set(), false),
      [
        { id: "r3-self-h1", isPeer: false },
        { id: "r3-theo-natural", isPeer: true },
        { id: "dealer-r3", isPeer: false },
      ],
    );

    // Dealer unnatural 21 (4 cards totaling 21) -> must NOT trigger
    const dealerUnnatural: TableState = {
      ...stateWithNaturalsAndUnnaturals,
      dealer: {
        cards: [card("3", "hearts", "du1"), card("4", "hearts", "du2"), card("4", "spades", "du3"), card("Q", "diamonds", "du4")],
        holeRevealed: true,
      },
    };
    assert.deepEqual(
      collectLandedTwentyOneHands(dealerUnnatural, "self", new Set(), false),
      [
        { id: "r3-self-h1", isPeer: false },
        { id: "r3-theo-natural", isPeer: true },
      ],
    );
  });
});

describe("Multiplayer Peer Action Cues", () => {
  it("maps online peer Hit, Stand, Double, and Split events to clean action labels without repeating seat names", () => {
    let state = createInitialTableState({
      id: "peer-cue-test",
      mode: "online",
      roomCode: "CUE1",
      seats: [
        makeSelfSeat(1000, 50, "self"),
        { ...makeSelfSeat(1000, 50, "luna"), displayName: "Luna", isBot: true },
        { ...makeSelfSeat(1000, 50, "theo"), displayName: "Theo", isBot: true },
      ],
    });
    // Rig cards so self stands -> Luna splits 8s -> hits -> stands -> stands -> Theo doubles
    state = {
      ...state,
      shoe: [
        // Pass 1: self, luna, theo, dealer(hole)
        card("10", "spades", "q1"),
        card("8", "hearts", "q2"),
        card("5", "clubs", "q3"),
        card("7", "diamonds", "q4"),
        // Pass 2: self, luna, theo, dealer(up)
        card("9", "spades", "q5"),
        card("8", "diamonds", "q6"),
        card("6", "clubs", "q7"),
        card("6", "hearts", "q8"),
        // Draws: luna split draws (2, 3), luna hit draw (4), theo double draw (10)
        card("2", "spades", "q9"),
        card("3", "clubs", "q10"),
        card("4", "hearts", "q11"),
        card("10", "diamonds", "q12"),
        ...state.shoe,
      ],
    };

    state = finishAllDealSteps(beginDealRound(state));
    assert.equal(state.phase, "player_turn");

    // Self action does not produce a peer action cue for self
    state = applyStand(state, "self");
    assert.equal(state.lastEvent?.kind, "stand");
    assert.equal(state.lastEvent?.action, "stand");
    assert.equal(getPeerActionCueFromEvent(state.lastEvent, "self", "online"), null);
    // ...but WOULD produce a "Stand" cue on another player's tab!
    assert.equal(
      getPeerActionCueFromEvent(state.lastEvent, "luna", "online")?.label,
      "Stand",
    );

    // Luna splits -> "Split"
    state = applySplit(state, "luna");
    assert.equal(state.lastEvent?.action, "split");
    const splitCue = getPeerActionCueFromEvent(state.lastEvent, "self", "online");
    assert.equal(splitCue?.seatId, "luna");
    assert.equal(splitCue?.label, "Split");
    assert.equal(getPeerActionCueFromEvent(state.lastEvent, "self", "solo"), null);

    // Luna hits -> "Hit"
    state = applyHit(state, "luna");
    assert.equal(state.lastEvent?.action, "hit");
    const hitCue = getPeerActionCueFromEvent(state.lastEvent, "self", "online");
    assert.equal(hitCue?.seatId, "luna");
    assert.equal(hitCue?.label, "Hit");

    // Luna stands on hand 1 -> "Stand"
    state = applyStand(state, "luna");
    const standCue = getPeerActionCueFromEvent(state.lastEvent, "self", "online");
    assert.equal(standCue?.seatId, "luna");
    assert.equal(standCue?.label, "Stand");

    // Luna stands on hand 2 -> moves to Theo
    state = applyStand(state, "luna");
    assert.equal(state.seats[state.activeSeatIndex]?.id, "theo");

    // Theo doubles -> "Double"
    state = applyDouble(state, "theo");
    assert.equal(state.lastEvent?.action, "double");
    const doubleCue = getPeerActionCueFromEvent(state.lastEvent, "self", "online");
    assert.equal(doubleCue?.seatId, "theo");
    assert.equal(doubleCue?.label, "Double");
    assert.equal(state.phase, "dealer_turn");

    // Action durations stay well above flight duration in full motion and snappy in reduced motion
    assert.ok(getPeerActionCueDurationMs("hit", false) > 520);
    assert.ok(getPeerActionCueDurationMs("double", false) > 520);
    assert.ok(getPeerActionCueDurationMs("split", false) > 630);
    assert.ok(getPeerActionCueDurationMs("stand", false) >= 650);
    assert.equal(getPeerActionCueDurationMs("stand", true), 260);
  });

  it("uses exact 50-cent precision for odd-$5 insurance & Even Money and emits declined label when unaffordable", () => {
    assert.equal(insuranceCostForWager(25), 12.5);
    assert.equal(insuranceCostForWager(5), 2.5);

    // $25 wager vs Dealer BJ: $12.50 insurance yields exact $0 net and preserves bankroll
    let state = createInitialTableState({
      id: "ins-25-bj",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(500, 25)],
    });
    state = {
      ...state,
      shoe: [
        card("10", "spades", "o1"),
        card("K", "hearts", "o2"),
        card("9", "clubs", "o3"),
        card("A", "diamonds", "o4"),
        ...state.shoe,
      ],
    };
    state = finishAllDealSteps(beginDealRound(state));
    assert.equal(state.phase, "insurance");
    state = resolveInsuranceDecision(state, "self", true);
    assert.equal(state.seats[0].insuranceBet, 12.5);
    assert.equal(state.lastEvent?.label, "Insurance placed");
    while (state.phase === "dealer_turn") {
      state = advanceDealerStep(state);
    }
    assert.equal(state.phase, "settled");
    assert.equal(state.seats[0].bankroll, 500);
    assert.equal(state.seats[0].history[0].net, 0);
    assert.match(state.statusMessage, /Insurance saved/);

    // Even Money on $25 Natural 21 pays exact +$25 (1:1) whether dealer has BJ or not
    for (const hole of ["K", "7"] as const) {
      let em = createInitialTableState({
        id: `em-25-${hole}`,
        mode: "solo",
        roomCode: null,
        seats: [makeSelfSeat(500, 25)],
      });
      em = {
        ...em,
        shoe: [
          card("A", "spades", `e1-${hole}`),
          card(hole, "hearts", `e2-${hole}`),
          card("Q", "clubs", `e3-${hole}`),
          card("A", "diamonds", `e4-${hole}`),
          ...em.shoe,
        ],
      };
      em = finishAllDealSteps(beginDealRound(em));
      assert.equal(em.phase, "insurance");
      em = resolveInsuranceDecision(em, "self", true);
      while (em.phase === "dealer_turn") {
        em = advanceDealerStep(em);
      }
      assert.equal(em.phase, "settled");
      assert.equal(em.seats[0].bankroll, 525);
      assert.equal(em.seats[0].history[0].net, 25);
      assert.equal(em.seats[0].history[0].outcomeLabel, "Even Money");
    }

    // Unaffordable insurance_take sets insuranceBet = 0 AND emits "Insurance declined"
    let low = createInitialTableState({
      id: "ins-unaffordable",
      mode: "solo",
      roomCode: null,
      seats: [makeSelfSeat(37, 25)], // remaining bankroll $12 < $12.50
    });
    low = {
      ...low,
      phase: "insurance",
      dealer: {
        cards: [
          { ...card("K", "hearts", "ld1"), faceDown: true },
          { ...card("A", "diamonds", "ld2"), faceDown: false },
        ],
        holeRevealed: false,
      },
      seats: [
        {
          ...low.seats[0],
          bankroll: 12,
          insuranceDecided: false,
          hands: [
            {
              id: "lh1",
              cards: [card("10", "spades", "lp1"), card("9", "clubs", "lp2")],
              wager: 25,
              status: "active",
              isSplit: false,
              isDoubled: false,
            },
          ],
        },
      ],
    };
    const declined = resolveInsuranceDecision(low, "self", true);
    assert.equal(declined.seats[0].insuranceBet, 0);
    assert.equal(declined.lastEvent?.label, "Insurance declined");
  });
});
