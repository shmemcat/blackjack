import { useSyncExternalStore } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const MOTION_KEY = "blackjack.motionOverride.v1";

function isMotionOverridden(): boolean {
  if (typeof document !== "undefined") {
    if (document.documentElement.getAttribute("data-motion-override") === "true") {
      return true;
    }
  }
  try {
    return localStorage.getItem(MOTION_KEY) === "true";
  } catch {
    return false;
  }
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  const mediaMatches = window.matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false;
  return mediaMatches && !isMotionOverridden();
}

function subscribe(listener: () => void) {
  const media = window.matchMedia?.(REDUCED_MOTION_QUERY);
  if (media?.addEventListener) media.addEventListener("change", listener);
  else media?.addListener?.(listener);

  const observer =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver(listener)
      : null;
  if (observer && typeof document !== "undefined") {
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion-override"],
    });
  }
  window.addEventListener("storage", listener);

  return () => {
    if (media?.removeEventListener) media.removeEventListener("change", listener);
    else media?.removeListener?.(listener);
    observer?.disconnect();
    window.removeEventListener("storage", listener);
  };
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, prefersReducedMotion, () => false);
}
