import { useEffect, useState } from "react";
import { Button, ButtonLink } from "../components/Buttons";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import "../styles/home.css";

export function Home() {
  const { user, wallet, claimDaily, refreshWallet } = useApp();
  const [claiming, setClaiming] = useState(false);

  useEffect(() => {
    void refreshWallet();
  }, [refreshWallet]);

  const dailyClaimable = Boolean(user && wallet?.dailyAvailable);

  async function handleClaimDaily() {
    if (!dailyClaimable || claiming) return;
    setClaiming(true);
    try {
      await claimDaily();
    } finally {
      setClaiming(false);
    }
  }

  return (
    <section className="page home-page">
      <PageTitle title="BLACKJACK" home />

      <nav className="home-menu" aria-label="Main menu">
        <ButtonLink to="/play" label="Play" />
        <ButtonLink to="/leaderboard" label="Leaderboard" />
        <ButtonLink to="/rules" label="Rules" />
        <ButtonLink to="/about" label="About" />
        <Button
          label={claiming ? "Claiming…" : "Daily $1,000"}
          variant={dailyClaimable ? "gold" : "primary"}
          disabled={!dailyClaimable || claiming}
          title={
            !user
              ? "Sign in to claim your Daily $1,000"
              : dailyClaimable
                ? "Claim your free Daily $1,000"
                : "Daily $1,000 already claimed today"
          }
          onClick={() => {
            void handleClaimDaily();
          }}
        />
      </nav>
    </section>
  );
}
