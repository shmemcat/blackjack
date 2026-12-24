import { Link } from "react-router-dom";
import { ButtonLink } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { InProgressGames } from "../components/InProgressGames";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import "../styles/play.css";

export function Play() {
  const { savedGames, concedeSavedGame, restoreSampleGames } = useApp();

  return (
    <section className="page play-page">
      <PageTitle title="PLAY" />

      <div className="page-body">
        <div className="play-choices">
          <Link to="/game/create" className="play-choice">
            <Icon name="crown-solid" size={32} className="play-choice-icon" />
            <span className="play-choice-title">Create Game</span>
            <span className="play-choice-desc">
              Deal a solo practice shoe against the house or host a private
              friends table.
            </span>
          </Link>

          <Link to="/game/join" className="play-choice">
            <Icon name="users" size={32} className="play-choice-icon" />
            <span className="play-choice-title">Join Game</span>
            <span className="play-choice-desc">
              Enter a 6-letter room code to take an open seat at a friend&apos;s
              table.
            </span>
          </Link>
        </div>

        <InProgressGames games={savedGames} onConcede={concedeSavedGame} />

        {savedGames.length === 0 && (
          <div className="play-restore-wrap">
            <button
              type="button"
              className="play-restore-btn"
              onClick={restoreSampleGames}
            >
              Restore sample saved tables
            </button>
          </div>
        )}

        <div className="play-footer">
          <ButtonLink to="/" label="Home" />
        </div>
      </div>
    </section>
  );
}
