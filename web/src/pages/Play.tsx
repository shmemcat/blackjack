import { useEffect } from "react";
import { Link } from "react-router-dom";
import { ButtonLink } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import "../styles/play.css";

export function Play() {
  const { refreshWallet } = useApp();

  useEffect(() => {
    void refreshWallet();
  }, [refreshWallet]);

  return (
    <section className="page play-page">
      <PageTitle title="PLAY" />

      <div className="page-body">
        <div className="play-choices">
          <Link to="/game/create" className="play-choice">
            <Icon name="crown-solid" size={32} className="play-choice-icon" />
            <span className="play-choice-title">Create Game</span>
            <span className="play-choice-desc">
              Play solo, sit with bots, or open a 6-seat drop-in online table.
            </span>
          </Link>

          <Link to="/game/join" className="play-choice">
            <Icon name="users" size={32} className="play-choice-icon" />
            <span className="play-choice-title">Join Game</span>
            <span className="play-choice-desc">
              Enter a 6-letter room code to take an open seat or watch a live
              table.
            </span>
          </Link>
        </div>

        <Link
          to="/table?mode=practice"
          className="play-choice play-practice-banner"
        >
          <Icon
            name="graduation-cap"
            size={24}
            className="play-choice-icon play-practice-icon"
          />
          <span className="play-practice-copy">
            <span className="play-choice-title play-practice-title">
              Strategy Practice
            </span>
            <span className="play-choice-desc play-practice-desc">
              Drill two-card basic strategy decisions and build your streak.
            </span>
          </span>
          <Icon
            name="chevron-right"
            size={16}
            className="play-practice-chevron"
          />
        </Link>

        <div className="play-footer">
          <ButtonLink to="/" label="Home" />
        </div>
      </div>
    </section>
  );
}
