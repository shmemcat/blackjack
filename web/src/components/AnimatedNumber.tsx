import { useEffect, useRef, useState } from "react";
import { formatCurrency } from "../game/engine";
import { useReducedMotion } from "../lib/motionPreference";

const DURATION_MS = 460;

export function AnimatedCurrency({
  value,
  className,
}: {
  value: number;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(value);
  const currentRef = useRef(value);

  useEffect(() => {
    if (reduced || currentRef.current === value) {
      currentRef.current = value;
      setShown(value);
      return;
    }

    const from = currentRef.current;
    const delta = value - from;
    const preserveHalf =
      Math.abs(from - Math.round(from)) > 0.001 ||
      Math.abs(value - Math.round(value)) > 0.001;
    const start = performance.now();
    let frameId = 0;

    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / DURATION_MS);
      // Hand & Foot cubic ease-out: 1 - (1 - p)^3
      const eased = 1 - Math.pow(1 - progress, 3);
      const raw = from + delta * eased;
      const next =
        progress >= 1
          ? value
          : preserveHalf
            ? Math.round(raw * 2) / 2
            : Math.round(raw);
      currentRef.current = next;
      setShown(next);
      if (progress < 1) {
        frameId = requestAnimationFrame(step);
      }
    };

    frameId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frameId);
  }, [value, reduced]);

  return (
    <span className={className}>
      <span aria-hidden="true">{formatCurrency(shown)}</span>
      <span className="sr-only">{formatCurrency(value)}</span>
    </span>
  );
}
