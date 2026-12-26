import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { CardBackId, PlayingCardData } from "../lib/mockData";
import { FlipCard } from "./FlipCard";

export interface ActiveCardFlight {
  id: string;
  card: PlayingCardData;
  faceDown: boolean;
  size: "sm" | "lg";
  durationMs: number;
  delayMs?: number;
}

interface CardFaceMetrics {
  borderRadius: string;
  rankFontSize: string;
  rankLetterSpacing: string;
  cornerTop: string;
  cornerLeft: string;
  cornerGap: string;
  cornerSuitSize: string;
  centerSuitSize: string;
}

interface FlightGeometry {
  to: { left: number; top: number; width: number; height: number };
  fromX: number;
  fromY: number;
  fromScale: number;
  metrics: CardFaceMetrics | null;
}

function measureCardFaceMetrics(
  slotEl: HTMLElement,
): CardFaceMetrics | null {
  const cardEl = slotEl.querySelector<HTMLElement>(".playing-card");
  if (!cardEl) return null;

  const cardStyle = getComputedStyle(cardEl);
  const tlCorner = cardEl.querySelector<HTMLElement>(".playing-card-corner-tl");
  const rankEl = cardEl.querySelector<HTMLElement>(".playing-card-rank");
  const cornerSuitEl = cardEl.querySelector<HTMLElement>(
    ".playing-card-corner-suit",
  );
  const centerSuitEl = cardEl.querySelector<HTMLElement>(
    ".playing-card-center-suit",
  );

  // For face-down cards (like dealer hole card) there are no rank/suit nodes to read
  if (!tlCorner || !rankEl || !cornerSuitEl || !centerSuitEl) {
    return null;
  }

  const tlStyle = getComputedStyle(tlCorner);
  const rankStyle = getComputedStyle(rankEl);
  const cornerSuitStyle = getComputedStyle(cornerSuitEl);
  const centerSuitStyle = getComputedStyle(centerSuitEl);

  return {
    borderRadius: cardStyle.borderRadius,
    rankFontSize: rankStyle.fontSize,
    rankLetterSpacing: rankStyle.letterSpacing,
    cornerTop: tlStyle.top,
    cornerLeft: tlStyle.left,
    cornerGap: tlStyle.gap,
    cornerSuitSize: cornerSuitStyle.width,
    centerSuitSize: centerSuitStyle.width,
  };
}

/**
 * Self-contained single flying card matching Golf's smooth straight-line glide
 * + 3D FlipCard. Measures source shoe, target slot, and the destination card's
 * exact rendered rank/suit/corner typography at draw time so the animated card
 * is pixel-identical to the placed card when it lands.
 */
function FlyingCard({
  flight,
  boardRef,
  backDesign,
  onComplete,
}: {
  flight: ActiveCardFlight;
  boardRef: RefObject<HTMLDivElement | null>;
  backDesign?: CardBackId;
  onComplete: (id: string) => void;
}) {
  const [geom, setGeom] = useState<FlightGeometry | null>(null);
  const [flipFaceUp, setFlipFaceUp] = useState(false);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) {
      if (!completedRef.current) {
        completedRef.current = true;
        onCompleteRef.current(flight.id);
      }
      return;
    }

    const shoeEl = board.querySelector<HTMLElement>(
      "[data-shoe-anchor='true']",
    );
    const targetEl = board.querySelector<HTMLElement>(
      `[data-card-slot="${CSS.escape(flight.id)}"]`,
    );
    if (targetEl?.closest("[data-offscreen='true']")) {
      if (!completedRef.current) {
        completedRef.current = true;
        onCompleteRef.current(flight.id);
      }
      return;
    }
    const shoeRect = shoeEl?.getBoundingClientRect();
    const toRect = targetEl?.getBoundingClientRect();

    if (
      !shoeRect ||
      !toRect ||
      !targetEl ||
      shoeRect.width === 0 ||
      toRect.width === 0 ||
      toRect.height === 0
    ) {
      if (!completedRef.current) {
        completedRef.current = true;
        onCompleteRef.current(flight.id);
      }
      return;
    }

    // Uniform scale keeps the exact 5:7 card aspect ratio with zero squish
    const fromScale = shoeRect.width / toRect.width;

    setGeom({
      to: {
        left: toRect.left,
        top: toRect.top,
        width: toRect.width,
        height: toRect.height,
      },
      fromX: shoeRect.left - toRect.left,
      fromY: shoeRect.top - toRect.top,
      fromScale,
      metrics: measureCardFaceMetrics(targetEl),
    });
  }, [flight.id, boardRef]);

  useEffect(() => {
    if (!geom) return;
    const delay = flight.delayMs ?? 0;

    // Glide face-down off the shoe showing the selected card back, then reveal mid-flight
    const flipTimer = flight.faceDown
      ? undefined
      : window.setTimeout(() => setFlipFaceUp(true), delay + 60);

    const doneTimer = window.setTimeout(() => {
      if (!completedRef.current) {
        completedRef.current = true;
        onCompleteRef.current(flight.id);
      }
    }, delay + flight.durationMs + 20);

    return () => {
      if (flipTimer !== undefined) window.clearTimeout(flipTimer);
      window.clearTimeout(doneTimer);
    };
  }, [geom, flight.id, flight.faceDown, flight.durationMs, flight.delayMs]);

  if (!geom) return null;

  const m = geom.metrics;
  const style = {
    left: `${geom.to.left}px`,
    top: `${geom.to.top}px`,
    width: `${geom.to.width}px`,
    height: `${geom.to.height}px`,
    "--flight-from-x": `${geom.fromX}px`,
    "--flight-from-y": `${geom.fromY}px`,
    "--flight-from-scale": String(geom.fromScale),
    "--flight-ms": `${flight.durationMs}ms`,
    "--flight-delay": `${flight.delayMs ?? 0}ms`,
    ...(m
      ? {
          "--fc-radius": m.borderRadius,
          "--fc-rank-size": m.rankFontSize,
          "--fc-rank-tracking": m.rankLetterSpacing,
          "--fc-corner-top": m.cornerTop,
          "--fc-corner-left": m.cornerLeft,
          "--fc-corner-gap": m.cornerGap,
          "--fc-corner-suit": m.cornerSuitSize,
          "--fc-center-suit": m.centerSuitSize,
        }
      : {}),
  } as CSSProperties;

  return (
    <div
      className="bj-card-flight"
      data-measured-face={m ? "true" : undefined}
      style={style}
    >
      <FlipCard
        card={flight.card}
        faceUp={!flight.faceDown && flipFaceUp}
        backDesign={backDesign}
        size={flight.size}
      />
    </div>
  );
}

export function CardFlightLayer({
  flights,
  boardRef,
  backDesign,
  reducedMotion,
  onFlightComplete,
}: {
  flights: readonly ActiveCardFlight[];
  boardRef: RefObject<HTMLDivElement | null>;
  backDesign?: CardBackId;
  reducedMotion: boolean;
  onFlightComplete: (flightId: string) => void;
}) {
  useEffect(() => {
    if (!reducedMotion || flights.length === 0) return;
    for (const flight of flights) {
      onFlightComplete(flight.id);
    }
  }, [reducedMotion, flights, onFlightComplete]);

  if (reducedMotion || flights.length === 0 || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div className="bj-flight-layer" aria-hidden="true">
      {flights.map((flight) => (
        <FlyingCard
          key={flight.id}
          flight={flight}
          boardRef={boardRef}
          backDesign={backDesign}
          onComplete={onFlightComplete}
        />
      ))}
    </div>,
    document.body,
  );
}
