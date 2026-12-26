export interface AdaptiveOverlapParams {
  /** Available horizontal width inside the card container (px). */
  availableWidth: number;
  /** Rendered width of a single card (px). */
  cardWidth: number;
  /** Default overlap distance between adjacent cards in the same hand (positive px). */
  defaultOverlap: number;
  /** Minimum visible left-edge strip per overlapped card so the top-left rank/suit stays uncovered (px). */
  minVisibleStep: number;
  /** Card counts per hand (e.g. [5] for single hand, [3, 2] for split). */
  handCardCounts: readonly number[];
  /** Horizontal gap between split hand groups (px). */
  splitGap?: number;
}

/**
 * Computes the negative margin-left (in px) to apply between adjacent cards so
 * cards stay at `defaultOverlap` while they fit, and squish only as much as
 * needed to stay inside `availableWidth` — never squishing past `minVisibleStep`
 * (so each card's top-left rank and suit always remain readable).
 */
export function computeAdaptiveOverlapPx({
  availableWidth,
  cardWidth,
  defaultOverlap,
  minVisibleStep,
  handCardCounts,
  splitGap = 8,
}: AdaptiveOverlapParams): number {
  const defaultStep = Math.max(minVisibleStep, cardWidth - defaultOverlap);
  const nonEmptyHands = handCardCounts.filter((n) => n > 0);
  const handsCount = nonEmptyHands.length;
  const overlaps = nonEmptyHands.reduce((sum, n) => sum + Math.max(0, n - 1), 0);

  if (handsCount === 0 || overlaps === 0 || availableWidth <= 0) {
    return -defaultOverlap;
  }

  const gaps = Math.max(0, handsCount - 1);
  const naturalWidth =
    handsCount * cardWidth + overlaps * defaultStep + gaps * splitGap;

  if (naturalWidth <= availableWidth) {
    return -defaultOverlap;
  }

  const neededStep =
    (availableWidth - handsCount * cardWidth - gaps * splitGap) / overlaps;
  const clampedStep = Math.max(
    minVisibleStep,
    Math.min(defaultStep, neededStep),
  );
  return -(cardWidth - clampedStep);
}
