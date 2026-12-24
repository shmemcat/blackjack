import { useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { SavedGame } from "../lib/mockData";
import { Button } from "./Buttons";
import { Icon } from "./Icon";

export interface InProgressGamesProps {
  games: readonly SavedGame[];
  onResume?: (game: SavedGame) => void;
  onConcede: (id: string) => void;
}

export function InProgressGames({
  games,
  onResume,
  onConcede,
}: InProgressGamesProps) {
  const headingId = useId();
  const navigate = useNavigate();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  if (!games.length) return null;

  return (
    <section className="in-progress-section" aria-labelledby={headingId}>
      <h2 id={headingId}>Tables in Progress</h2>
      <div className="in-progress-grid">
        {games.map((game) => {
          const isConfirming = confirmingId === game.id;
          return (
            <article
              key={game.id}
              className="in-progress-card"
              aria-label={game.title}
            >
              <div className="in-progress-top">
                <span>{game.mode}</span>
                <Icon name={game.multiplayer ? "users" : "robot"} size={16} />
              </div>

              <h3>{game.title}</h3>
              <p className="in-progress-progress">{game.progress}</p>
              <p className="in-progress-status">{game.status}</p>

              {isConfirming && (
                <p className="in-progress-confirm" role="status">
                  {game.concedeMessage ??
                    "Concede this table? Only finished shoes count toward your statistics."}
                </p>
              )}

              <div className="in-progress-actions">
                <Button
                  label={isConfirming ? "Keep" : "Resume"}
                  size="compact"
                  onClick={() => {
                    if (isConfirming) {
                      setConfirmingId(null);
                    } else if (onResume) {
                      onResume(game);
                    } else {
                      navigate(game.route);
                    }
                  }}
                />
                <Button
                  label={isConfirming ? "Confirm" : "Concede"}
                  variant="secondary"
                  size="compact"
                  onClick={() => {
                    if (isConfirming) {
                      onConcede(game.id);
                      setConfirmingId(null);
                    } else {
                      setConfirmingId(game.id);
                    }
                  }}
                />
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
