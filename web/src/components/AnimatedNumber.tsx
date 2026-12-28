import { useEffect, useRef, useState } from "react";
import { formatCurrency } from "../game/engine";
import { useReducedMotion } from "../lib/motionPreference";

const DURATION_MS = 460;

function formatAnimatedCurrency(amount: number, forceCents: boolean): string {
  if (!forceCents) return formatCurrency(amount);
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return amount < 0 ? `−$${formatted}` : `$${formatted}`;
}

export function AnimatedCurrency({
  value,
  className,
}: {
  value: number;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(value);
  const [forceCents, setForceCents] = useState(false);
  const currentRef = useRef(value);

  useEffect(() => {
    if (reduced || currentRef.current === value) {
      currentRef.current = value;
      setShown(value);
      setForceCents(false);
      return;
    }

    const from = currentRef.current;
    const delta = value - from;
    const fromFrac = Math.round((from - Math.trunc(from)) * 100) / 100;
    const valueFrac = Math.round((value - Math.trunc(value)) * 100) / 100;
    const preserveCents =
      Math.abs(fromFrac) > 0.001 || Math.abs(valueFrac) > 0.001;
    const sameFraction = Math.abs(fromFrac - valueFrac) < 0.001;
    const start = performance.now();
    let frameId = 0;

    setForceCents(preserveCents);

    const step = (now: number) => {
      const progress = Math.max(0, Math.min(1, (now - start) / DURATION_MS));
      // Hand & Foot cubic ease-out: 1 - (1 - p)^3
      const eased = 1 - Math.pow(1 - progress, 3);
      const raw = from + delta * eased;
      const next =
        progress >= 1
          ? value
          : preserveCents
            ? sameFraction
              ? Math.round(raw - valueFrac) + valueFrac
              : Math.round(raw * 2) / 2
            : Math.round(raw);
      currentRef.current = next;
      setShown(next);
      if (progress < 1) {
        frameId = requestAnimationFrame(step);
      } else {
        setForceCents(false);
      }
    };

    frameId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frameId);
  }, [value, reduced]);

  return (
    <span className={className}>
      <span aria-hidden="true">{formatAnimatedCurrency(shown, forceCents)}</span>
      <span className="sr-only">{formatCurrency(value)}</span>
    </span>
  );
}
