import { useApp } from "../context/AppContext";
import type { CardBackId, PlayingCardData, Suit } from "../lib/mockData";
import { CardBackArt } from "./CardBackArt";
import { iconData } from "./iconData";

const SUIT_ICON: Record<Suit, keyof typeof iconData> = {
  spades: "spade",
  hearts: "heart",
  diamonds: "diamond",
  clubs: "club",
};

export interface CardProps {
  card?: PlayingCardData;
  faceDown?: boolean;
  backDesign?: CardBackId;
  size?: "sm" | "md" | "lg";
  selected?: boolean;
  highlight?: boolean;
  onClick?: () => void;
  className?: string;
}

export function Card({
  card,
  faceDown,
  backDesign,
  size = "md",
  selected = false,
  highlight = false,
  onClick,
  className = "",
}: CardProps) {
  const { options } = useApp();
  const visibleCard = !faceDown && card && !card.faceDown ? card : null;
  const resolvedBack = backDesign ?? options.cardBack;
  const isRed =
    visibleCard !== null &&
    (visibleCard.suit === "hearts" || visibleCard.suit === "diamonds");

  const classes = [
    "playing-card",
    size === "sm" ? "playing-card-sm" : "",
    size === "lg" ? "playing-card-lg" : "",
    isRed ? "playing-card-red" : "",
    !visibleCard ? "playing-card-facedown" : "",
    selected ? "playing-card-selected" : "",
    highlight ? "playing-card-highlight" : "",
    onClick ? "playing-card-clickable" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const suitDef = visibleCard ? iconData[SUIT_ICON[visibleCard.suit]] : null;
  const ariaLabel = visibleCard
    ? `${visibleCard.rank} of ${visibleCard.suit}`
    : "Face-down playing card";

  const content = !visibleCard || !suitDef ? (
    <CardBackArt design={resolvedBack} />
  ) : (
    <>
      <span className="playing-card-corner playing-card-corner-tl" aria-hidden="true">
        <span className="playing-card-rank">{visibleCard.rank}</span>
        <svg
          className="playing-card-corner-suit"
          viewBox={suitDef.viewBox}
          fill="currentColor"
          focusable="false"
        >
          {suitDef.paths.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </svg>
      </span>

      <span className="playing-card-center" aria-hidden="true">
        <svg
          className="playing-card-center-suit"
          viewBox={suitDef.viewBox}
          fill="currentColor"
          focusable="false"
        >
          {suitDef.paths.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </svg>
      </span>

      <span className="playing-card-corner playing-card-corner-br" aria-hidden="true">
        <span className="playing-card-rank">{visibleCard.rank}</span>
        <svg
          className="playing-card-corner-suit"
          viewBox={suitDef.viewBox}
          fill="currentColor"
          focusable="false"
        >
          {suitDef.paths.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </svg>
      </span>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        aria-label={ariaLabel}
        aria-pressed={selected}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={classes} role="img" aria-label={ariaLabel}>
      {content}
    </div>
  );
}
