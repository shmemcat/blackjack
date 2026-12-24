import { useState } from "react";
import { ButtonLink } from "../components/Buttons";
import { ProfileIconSvg } from "../components/Icon";
import { PageTitle } from "../components/PageTitle";
import {
  LEADERBOARD_CATEGORIES,
  LEADERBOARD_DATA,
  type LeaderboardCategory,
  type LeaderboardEntry,
} from "../lib/mockData";
import "../styles/leaderboard.css";

function LeaderboardColumn({
  title,
  category,
  entries,
}: {
  title: string;
  category: LeaderboardCategory;
  entries: readonly LeaderboardEntry[];
}) {
  const isAchievements = category === "Achievements";

  return (
    <section className="lb-column" aria-label={`${title} leaderboard`}>
      <h2 className="lb-column-heading">{title}</h2>
      <table
        className="lb-table"
        aria-label={
          isAchievements
            ? "All-Time achievements leaderboard"
            : `${title} ${category} leaderboard`
        }
      >
        <colgroup>
          <col className="lb-rank-col" />
          <col />
          <col
            className={
              isAchievements ? "lb-achievements-col" : "lb-score-col"
            }
          />
        </colgroup>
        <thead className="lb-sr-only">
          <tr>
            <th scope="col">Rank</th>
            <th scope="col">Player</th>
            <th scope="col">{isAchievements ? "Achievements" : "Score"}</th>
          </tr>
        </thead>
        <tbody>
          {entries.length ? (
            entries.map((entry) => (
              <tr
                key={`${title}-${entry.rank}-${entry.name}`}
                className="lb-entry"
              >
                <td className="lb-rank">{entry.rank}</td>
                <td className="lb-player">
                  <div className="lb-player-content">
                    <span className="lb-icon" aria-hidden="true">
                      <ProfileIconSvg iconKey={entry.icon} size={17} />
                    </span>
                    <span className="lb-username" title={entry.name}>
                      {entry.name}
                    </span>
                  </div>
                </td>
                <td className="lb-score">{entry.score}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={3} className="lb-empty">
                {isAchievements ? "No achievements yet" : "No winners yet"}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

export function Leaderboard() {
  const [category, setCategory] = useState<LeaderboardCategory>("Solo Classic");

  const board = LEADERBOARD_DATA[category];
  const isSingleColumn = board.monthly.length === 0;

  return (
    <section className="page leaderboard-page">
      <PageTitle title="LEADERBOARD" longTitle />

      <div className="page-body">
        <div
          className="lb-tabs"
          role="group"
          aria-label="Leaderboard category"
        >
          {LEADERBOARD_CATEGORIES.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={category === item}
              className="lb-tab"
              onClick={() => setCategory(item)}
            >
              {item}
            </button>
          ))}
        </div>

        <div
          className={
            isSingleColumn ? "lb-columns lb-columns-single" : "lb-columns"
          }
        >
          {!isSingleColumn && (
            <LeaderboardColumn
              title="Monthly"
              category={category}
              entries={board.monthly}
            />
          )}
          <LeaderboardColumn
            title="All-Time"
            category={category}
            entries={board.allTime}
          />
        </div>

        <div className="lb-footer">
          <ButtonLink to="/" label="Home" />
        </div>
      </div>
    </section>
  );
}
