import type { CardBackId, PlayingCardData } from "../lib/mockData";
import { Card } from "./Card";

export interface FlipCardProps {
  card: PlayingCardData;
  faceUp: boolean;
  backDesign?: CardBackId;
  size?: "sm" | "md" | "lg";
  highlight?: boolean;
  className?: string;
}

export function FlipCard({
  card,
  faceUp,
  backDesign,
  size = "lg",
  highlight = false,
  className = "",
}: FlipCardProps) {
  const hasVisibleFace = Boolean(faceUp && card.rank && card.suit);
  const revealedCard: PlayingCardData | undefined = hasVisibleFace
    ? { ...card, faceDown: false }
    : undefined;

  return (
    <div
      className={`bj-flip-card bj-flip-card-${size}${className ? ` ${className}` : ""}`}
      data-face-up={faceUp ? "true" : "false"}
    >
      <div className="bj-flip-rotator">
        <div className="bj-flip-side bj-flip-back">
          <Card faceDown backDesign={backDesign} size={size} />
        </div>
        <div className="bj-flip-side bj-flip-front">
          <Card
            card={revealedCard}
            faceDown={!hasVisibleFace}
            backDesign={backDesign}
            size={size}
            highlight={highlight}
          />
        </div>
      </div>
    </div>
  );
}
