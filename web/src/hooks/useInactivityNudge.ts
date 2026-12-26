import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../context/AppContext";
import { playTableSound } from "../lib/soundEffects";

const NUDGE_DELAY_MS = 15_000;
const NUDGE_DURATION_MS = 2_000;

export function useInactivityNudge(canAct: boolean, decision: string) {
  const { sfxVolume, sfxMuted } = useApp();
  const audioRef = useRef({ sfxVolume, sfxMuted });
  audioRef.current = { sfxVolume, sfxMuted };

  const [nudgeActive, setNudgeActive] = useState(false);
  const [activity, setActivity] = useState(0);

  const reset = useCallback(() => {
    setActivity((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!canAct) {
      setNudgeActive(false);
      return;
    }

    let endTimer: ReturnType<typeof setTimeout> | undefined;
    const nudgeTimer = setTimeout(() => {
      const { sfxVolume: vol, sfxMuted: muted } = audioRef.current;
      playTableSound("notification", vol, muted);
      setNudgeActive(true);
      endTimer = setTimeout(() => setNudgeActive(false), NUDGE_DURATION_MS);
    }, NUDGE_DELAY_MS);

    return () => {
      clearTimeout(nudgeTimer);
      if (endTimer !== undefined) clearTimeout(endTimer);
      setNudgeActive(false);
    };
  }, [canAct, decision, activity]);

  return { nudgeActive, shaking: nudgeActive, reset };
}
