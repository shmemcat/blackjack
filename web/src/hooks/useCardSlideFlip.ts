import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const CARD_SLIDE_DURATION_MS = 520;
const CARD_SLIDE_EASING = "cubic-bezier(0.22, 0.68, 0.26, 1)";

interface RelativeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * FLIP (First-Last-Invert-Play) card slide hook.
 * Whenever a card is drawn, split, or added to any centered fan (Dealer, Player,
 * Split hands, or Peer seats), existing landed cards smoothly glide from their
 * previous positions into their new centered positions over the exact same 520ms
 * curve as CardFlightLayer so they settle in unison as the new card lands.
 */
export function useCardSlideFlip(
  boardRef: RefObject<HTMLDivElement | null>,
  cardLayoutKey: string,
  flyingCardIds: ReadonlySet<string>,
  reducedMotion: boolean,
): void {
  const prevRectsRef = useRef<Map<string, RelativeRect>>(new Map());
  const activeAnimsRef = useRef<Map<string, Animation>>(new Map());
  const lastBoardWidthRef = useRef<number | null>(null);
  const flyingRef = useRef(flyingCardIds);
  flyingRef.current = flyingCardIds;

  // Reset stored rects on window resize so viewport resizes don't slide cards
  useEffect(() => {
    const handleResize = () => {
      prevRectsRef.current.clear();
      lastBoardWidthRef.current = null;
      for (const anim of activeAnimsRef.current.values()) {
        anim.cancel();
      }
      activeAnimsRef.current.clear();
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Cancel any in-flight WAAPI animations on unmount
  useEffect(() => {
    const anims = activeAnimsRef.current;
    return () => {
      for (const anim of anims.values()) {
        anim.cancel();
      }
      anims.clear();
    };
  }, []);

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;

    const boardRect = board.getBoundingClientRect();
    if (
      lastBoardWidthRef.current !== null &&
      Math.abs(lastBoardWidthRef.current - boardRect.width) > 1
    ) {
      prevRectsRef.current.clear();
    }
    lastBoardWidthRef.current = boardRect.width;

    const slotEls = board.querySelectorAll<HTMLElement>("[data-card-slot]");
    const nextRects = new Map<string, RelativeRect>();
    const seenIds = new Set<string>();
    const flying = flyingRef.current;

    for (const el of slotEls) {
      const id = el.dataset.cardSlot;
      if (!id) continue;
      seenIds.add(id);

      // Capture any in-progress slide/scale offset so rapid back-to-back draws stay seamless
      let currentDx = 0;
      let currentDy = 0;
      let currentSx = 1;
      let currentSy = 1;
      const existingAnim = activeAnimsRef.current.get(id);
      if (existingAnim) {
        if (existingAnim.playState === "running" && typeof DOMMatrix !== "undefined") {
          const computed = getComputedStyle(el).transform;
          if (computed && computed !== "none") {
            const matrix = new DOMMatrix(computed);
            currentDx = matrix.m41;
            currentDy = matrix.m42;
            if (matrix.a > 0) currentSx = matrix.a;
            if (matrix.d > 0) currentSy = matrix.d;
          }
        }
        existingAnim.cancel();
        activeAnimsRef.current.delete(id);
      }

      const rect = el.getBoundingClientRect();
      const rel: RelativeRect = {
        left: rect.left - boardRect.left,
        top: rect.top - boardRect.top,
        width: rect.width,
        height: rect.height,
      };
      nextRects.set(id, rel);

      if (reducedMotion || flying.has(id) || typeof el.animate !== "function") {
        continue;
      }

      const prev = prevRectsRef.current.get(id);
      if (!prev) continue;

      const dx = prev.left + currentDx - rel.left;
      const dy = prev.top + currentDy - rel.top;
      const sx = rel.width > 0 ? (prev.width * currentSx) / rel.width : 1;
      const sy = rel.height > 0 ? (prev.height * currentSy) / rel.height : 1;
      const hasScaleChange = Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && !hasScaleChange) continue;

      const fromTransform = hasScaleChange
        ? `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`
        : `translate3d(${dx}px, ${dy}px, 0)`;

      const anim = el.animate(
        [
          { transform: fromTransform, transformOrigin: "top left" },
          {
            transform: hasScaleChange
              ? "translate3d(0, 0, 0) scale(1, 1)"
              : "translate3d(0, 0, 0)",
            transformOrigin: "top left",
          },
        ],
        {
          duration: CARD_SLIDE_DURATION_MS,
          easing: CARD_SLIDE_EASING,
        },
      );
      activeAnimsRef.current.set(id, anim);
      const clearAnim = () => {
        if (activeAnimsRef.current.get(id) === anim) {
          activeAnimsRef.current.delete(id);
        }
      };
      anim.onfinish = clearAnim;
      anim.oncancel = clearAnim;
    }

    // Prune animations for removed card nodes
    for (const [id, anim] of activeAnimsRef.current.entries()) {
      if (!seenIds.has(id)) {
        anim.cancel();
        activeAnimsRef.current.delete(id);
      }
    }

    prevRectsRef.current = nextRects;
  }, [boardRef, cardLayoutKey, reducedMotion]);
}
