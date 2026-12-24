import { iconData } from "./iconData";

export interface BlackjackLogoProps {
  /** "hero" uses FA Pro 7.2.0 light crown; "brand" uses solid crown for navbar/badges */
  variant?: "hero" | "brand";
  className?: string;
}

export function BlackjackLogo({
  variant = "hero",
  className = "",
}: BlackjackLogoProps) {
  const def =
    variant === "brand" ? iconData["crown-solid"] : iconData["crown-light"];
  return (
    <svg
      viewBox={def.viewBox}
      fill="currentColor"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {def.paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}
