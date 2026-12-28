import { useEffect, useRef, useState } from "react";
import { useApp } from "../context/AppContext";
import { formatCurrency } from "../game/engine";
import { Icon } from "./Icon";

/**
 * Option 3 — Gilded Parlor Plaque:
 * Right-justified persistent bankroll display directly underneath the navbar
 * on all non-table pages (hidden on live Solo/Bots/Online tables & Practice).
 */
export function BankrollHud() {
  const { user, wallet } = useApp();
  const [pulse, setPulse] = useState(false);
  const prevCentsRef = useRef<number | null>(null);

  const balance = wallet ? wallet.balance : user ? 5000 : 1000;
  const balanceCents = wallet ? wallet.balanceCents : Math.round(balance * 100);

  useEffect(() => {
    if (prevCentsRef.current !== null && prevCentsRef.current !== balanceCents) {
      setPulse(false);
      const raf = requestAnimationFrame(() => setPulse(true));
      const timer = window.setTimeout(() => setPulse(false), 420);
      prevCentsRef.current = balanceCents;
      return () => {
        cancelAnimationFrame(raf);
        window.clearTimeout(timer);
      };
    }
    prevCentsRef.current = balanceCents;
  }, [balanceCents]);

  return (
    <div
      className={`bankroll-plaque${pulse ? " bankroll-plaque-pulse" : ""}`}
      aria-label={`Bankroll ${formatCurrency(balance)}`}
      title={
        user
          ? `Permanent bankroll: ${formatCurrency(balance)}`
          : `Guest bankroll: ${formatCurrency(balance)} (Sign in for $5,000 + Daily $1,000)`
      }
    >
      <Icon name="coins" size={14} className="bankroll-plaque-icon" />
      <span className="bankroll-plaque-amount">{formatCurrency(balance)}</span>
    </div>
  );
}
