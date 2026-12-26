import { useEffect, useRef, type RefObject } from "react";
import party from "party-js";
import { evaluateHand } from "../game/engine";
import type { TableState } from "../game/types";
import { playTableSound } from "../lib/soundEffects";

export interface TwentyOneTarget {
  id: string;
  isPeer: boolean;
}

/**
 * Collects every landed (non-flying) hand with a Natural Blackjack (initial
 * 2-card 21, not from a split) — Player hands, Online peer hands (human or
 * bot), and the revealed Dealer hand. Unnatural 21s (3+ cards or post-split
 * 21s) are excluded.
 */
export function collectLandedTwentyOneHands(
  state: TableState,
  mySeatId: string,
  flyingCardIds: ReadonlySet<string>,
  holeCardFlipping = false,
): TwentyOneTarget[] {
  const targets: TwentyOneTarget[] = [];

  for (const seat of state.seats) {
    const isPeer = seat.id !== mySeatId;
    for (const hand of seat.hands) {
      if (hand.isSplit || hand.cards.length !== 2) continue;
      const landed = hand.cards.filter((c) => !flyingCardIds.has(c.id));
      if (landed.length === 2 && evaluateHand(landed, hand.isSplit).isBlackjack) {
        targets.push({ id: hand.id, isPeer });
      }
    }
  }

  if (
    state.dealer.holeRevealed &&
    !holeCardFlipping &&
    state.dealer.cards.length === 2
  ) {
    const landedDealer = state.dealer.cards.filter(
      (c) => !flyingCardIds.has(c.id),
    );
    if (
      landedDealer.length === 2 &&
      evaluateHand(landedDealer, false).isBlackjack
    ) {
      targets.push({ id: `dealer-r${state.roundNumber}`, isPeer: false });
    }
  }

  return targets;
}

/**
 * Fires a tasteful party-js confetti burst from the cards and plays the shared
 * Cards-suite celebration chime (same audio as Hearts "Shoot the Moon" and
 * Hand & Foot "Red 3s") the exact moment any hand lands a Natural Blackjack.
 */
export function useTwentyOneCelebration({
  state,
  mySeatId,
  flyingCardIds,
  holeCardFlipping,
  boardRef,
  reducedMotion,
  sfxVolume,
  sfxMuted,
}: {
  state: TableState;
  mySeatId: string;
  flyingCardIds: ReadonlySet<string>;
  holeCardFlipping: boolean;
  boardRef: RefObject<HTMLDivElement | null>;
  reducedMotion: boolean;
  sfxVolume: number;
  sfxMuted: boolean;
}): void {
  const scopeRef = useRef<string | null>(null);
  const celebratedRef = useRef<Set<string>>(new Set());
  const framesRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const landed21s = collectLandedTwentyOneHands(
      state,
      mySeatId,
      flyingCardIds,
      holeCardFlipping,
    );
    const scope = state.id;

    // Initial mount or switching tables establishes a baseline without replaying confetti
    if (scopeRef.current !== scope) {
      scopeRef.current = scope;
      celebratedRef.current = new Set(landed21s.map((t) => t.id));
      return;
    }

    const newlyReached = landed21s.filter(
      (target) => !celebratedRef.current.has(target.id),
    );
    if (newlyReached.length === 0) return;

    for (const target of newlyReached) {
      celebratedRef.current.add(target.id);
    }

    if (typeof document !== "undefined" && document.hidden) return;

    // Play celebration chime even under reduced motion (matches Hand & Foot)
    playTableSound("blackjack", sfxVolume, sfxMuted);

    if (reducedMotion) return;

    const frame = requestAnimationFrame(() => {
      framesRef.current.delete(frame);
      if (scopeRef.current !== scope || document.hidden) return;
      if (party.settings) {
        party.settings.respectReducedMotion = false;
      }
      for (const target of newlyReached) {
        const el = boardRef.current?.querySelector<HTMLElement>(
          `[data-celebrate-hand="${CSS.escape(target.id)}"]`,
        );
        if (!el) continue;
        party.confetti(el, {
          count: target.isPeer
            ? party.variation.range(24, 42)
            : party.variation.range(35, 65),
          size: target.isPeer
            ? party.variation.range(0.55, 0.85)
            : party.variation.range(0.65, 1.05),
          spread: target.isPeer ? 28 : 36,
        });
      }
    });
    framesRef.current.add(frame);
  }, [
    state,
    mySeatId,
    flyingCardIds,
    holeCardFlipping,
    boardRef,
    reducedMotion,
    sfxVolume,
    sfxMuted,
  ]);

  useEffect(() => {
    const frames = framesRef.current;
    return () => {
      for (const frame of frames) cancelAnimationFrame(frame);
      frames.clear();
    };
  }, []);
}
