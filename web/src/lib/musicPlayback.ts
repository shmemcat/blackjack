// Keep this lock name shared with Hearts, Euchre, Golf, and Hand & Foot on the same origin.
const MUSIC_LOCK = "cards.background-music.v1";

export const BLACKJACK_MUSIC_TRACKS = [
  "alex-morgan-soul-jazz-coffee-shop-568168.mp3",
  "alex-morgan-soul-jazz-restaurant-568171.mp3",
  "alex-morgan-soul-jazz-sunny-cafe-music-564286.mp3",
  "casino-vip-music-classy-lounge-casino-1-469300.mp3",
  "casino-vip-music-classy-lounge-casino-3-469308.mp3",
  "casino-vip-music-classy-lounge-casino-4-469309.mp3",
  "casino-vip-music-classy-lounge-casino-5-469310.mp3",
  "casino-vip-music-classy-lounge-casino-6-469311.mp3",
  "casino-vip-music-classy-lounge-casino-7-469318.mp3",
  "casino-vip-music-classy-lounge-casino-8-469320.mp3",
  "casino-vip-music-classy-lounge-casino-9-469321.mp3",
  "casino-vip-music-classy-lounge-casino-10-469322.mp3",
] as const;

export function shuffleMusicRotation(previous?: string): string[] {
  const files: string[] = [...BLACKJACK_MUSIC_TRACKS];
  for (let i = files.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [files[i], files[j]] = [files[j], files[i]];
  }
  // Avoid repeating the last track when a new shuffle cycle starts.
  if (previous && files.length > 1 && files[0] === previous) {
    const swapIdx = 1 + Math.floor(Math.random() * (files.length - 1));
    [files[0], files[swapIdx]] = [files[swapIdx], files[0]];
  }
  return files;
}

function isMobileDevice(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  const nav = navigator as Navigator & {
    userAgentData?: { mobile?: boolean };
  };
  if (nav.userAgentData?.mobile === true) return true;
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches &&
    window.matchMedia("(hover: none)").matches
  ) {
    return true;
  }
  try {
    return /Android|iPhone|iPad|iPod/i.test(nav.userAgent ?? "");
  } catch {
    return false;
  }
}

/** Hold exclusive playback across same-origin Cards tabs until disabled or left (pausing when hidden on mobile). */
export function requestMusicPlayback(setOwner: (owner: boolean) => void) {
  let disposed = false;
  let pageActive = true;
  let controller: AbortController | undefined;
  let release: (() => void) | undefined;
  let focusedOnly = !navigator.locks?.request;
  let owner = false;
  const pauseWhenHidden = isMobileDevice();

  const canPlay = () =>
    !disposed && pageActive && (!pauseWhenHidden || !document.hidden);

  const updateOwner = (next: boolean) => {
    if (owner === next) return;
    owner = next;
    setOwner(next);
  };

  const updateFocus = () => {
    if (focusedOnly) {
      updateOwner(
        !disposed && pageActive && !document.hidden && document.hasFocus(),
      );
    }
  };

  const start = () => {
    if (!canPlay() || controller) return;
    if (focusedOnly) {
      updateFocus();
      return;
    }
    const request = new AbortController();
    controller = request;
    void navigator.locks
      .request(MUSIC_LOCK, { signal: request.signal }, async () => {
        if (!canPlay() || request.signal.aborted) {
          if (controller === request) controller = undefined;
          return;
        }
        await new Promise<void>((resolve) => {
          release = resolve;
          updateOwner(true);
        });
      })
      .catch(() => {
        if (disposed || request.signal.aborted) return;
        controller = undefined;
        focusedOnly = true;
        updateFocus();
      });
  };

  const stop = () => {
    updateOwner(false);
    controller?.abort();
    controller = undefined;
    release?.();
    release = undefined;
  };

  const handleVisibilityChange = () => {
    if (focusedOnly) {
      updateFocus();
      return;
    }
    if (!pauseWhenHidden) return;
    if (document.hidden) stop();
    else start();
  };

  const hide = () => {
    pageActive = false;
    stop();
  };

  const show = () => {
    pageActive = true;
    start();
  };

  const blur = () => {
    if (focusedOnly) updateOwner(false);
  };

  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  window.addEventListener("focus", updateFocus);
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  start();

  return () => {
    disposed = true;
    stop();
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
    window.removeEventListener("focus", updateFocus);
    window.removeEventListener("blur", blur);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  };
}
