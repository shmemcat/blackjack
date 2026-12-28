import type { SVGProps } from "react";
import { iconData, type IconName } from "./iconData";
import { getProfileIcon } from "../lib/profileIconData";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  name: IconName;
  size?: number;
}

export function Icon({
  name,
  size = 18,
  className = "",
  ...props
}: IconProps) {
  const def = iconData[name];
  return (
    <svg
      width={size}
      height={size}
      viewBox={def.viewBox}
      fill="currentColor"
      overflow="visible"
      className={className}
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {def.paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

export function ProfileIconSvg({
  iconKey,
  size = 18,
  className = "",
}: {
  iconKey?: string;
  size?: number;
  className?: string;
}) {
  const def = getProfileIcon(iconKey);
  return (
    <svg
      width={size}
      height={size}
      viewBox={def.viewBox}
      fill="currentColor"
      overflow="visible"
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

export function ArtistSignature({ className = "" }: { className?: string }) {
  const def = iconData["shmemcat-signature"];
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

export function ArtistSignatureLink({ className = "" }: { className?: string }) {
  return (
    <a
      className={
        className ? `artist-signature-link ${className}` : "artist-signature-link"
      }
      href="https://github.com/shmemcat"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="shmemcat on GitHub"
      title="shmemcat on GitHub"
    >
      <ArtistSignature />
    </a>
  );
}
