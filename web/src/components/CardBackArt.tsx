import { useTheme, type ThemeMode } from "../context/ThemeContext";
import {
  cardBackAsset,
  DEFAULT_CARD_BACK,
  type CardBackId,
} from "../lib/cardBacks";

export interface CardBackArtProps {
  design?: CardBackId;
  theme?: ThemeMode;
  className?: string;
}

export function CardBackArt({
  design = DEFAULT_CARD_BACK,
  theme,
  className = "",
}: CardBackArtProps) {
  const { theme: activeTheme } = useTheme();
  const resolvedTheme = theme ?? activeTheme;

  return (
    <img
      src={cardBackAsset(design, resolvedTheme)}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      className={`playing-card-back-svg ${className}`.trim()}
    />
  );
}
