import { useEffect, useState } from "react";
import { ButtonLink } from "../components/Buttons";
import { ProfileIconSvg } from "../components/Icon";
import { PageTitle } from "../components/PageTitle";
import {
  fetchLeaderboard,
  type ApiLeaderboardCategory,
  type ApiLeaderboardEntry,
} from "../lib/blackjackApi";
import {
  LEADERBOARD_CATEGORIES,
  type LeaderboardCategory,
} from "../lib/mockData";
import "../styles/leaderboard.css";

const CATEGORY_TO_API: Record<LeaderboardCategory, ApiLeaderboardCategory> = {
  Bankroll: "bankroll",
  "Net Profit": "net_profit",
  "Biggest Hand": "biggest_hand",
  "Strategy Streak": "strategy_streak",
  Achievements: "achievements",
};

function formatScoreCell(
  category: LeaderboardCategory,
  entry: ApiLeaderboardEntry,
): string {
  if (category === "Achievements" && typeof entry.achievement_count === "number") {
    const count = entry.achievement_count;
    return `${count.toLocaleString()} ${count === 1 ? "achievement" : "achievements"}`;
  }
  return entry.score_label;
}

function LeaderboardColumn({
  title,
  category,
  entries,
  loading,
}: {
  title: string;
  category: LeaderboardCategory;
  entries: readonly ApiLeaderboardEntry[];
  loading: boolean;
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
          {loading ? (
            <tr>
              <td colSpan={3} className="lb-empty">
                Loading…
              </td>
            </tr>
          ) : entries.length ? (
            entries.map((entry) => (
              <tr
                key={`${title}-${entry.rank}-${entry.username}`}
                className="lb-entry"
              >
                <td className="lb-rank">{entry.rank}</td>
                <td className="lb-player">
                  <div className="lb-player-content">
                    <span className="lb-icon" aria-hidden="true">
                      <ProfileIconSvg iconKey={entry.profile_icon} size={17} />
                    </span>
                    <span className="lb-username" title={entry.username}>
                      {entry.username}
                    </span>
                  </div>
                </td>
                <td className="lb-score">
                  {formatScoreCell(category, entry)}
                </td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={3} className="lb-empty">
                {isAchievements ? "No achievements yet" : "No leaders yet"}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

export function Leaderboard() {
  const [category, setCategory] = useState<LeaderboardCategory>("Bankroll");
  const [monthly, setMonthly] = useState<ApiLeaderboardEntry[]>([]);
  const [allTime, setAllTime] = useState<ApiLeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetchLeaderboard(CATEGORY_TO_API[category], controller.signal)
      .then((data) => {
        setMonthly(data.monthly ?? []);
        setAllTime(data.all_time ?? []);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setMonthly([]);
        setAllTime([]);
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load leaderboard right now.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [category]);

  const isAchievements = category === "Achievements";
  const isBankroll = category === "Bankroll";
  const isSingleColumn = isAchievements || isBankroll;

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

        {error && (
          <p role="alert" className="lb-empty">
            {error}
          </p>
        )}

        <div
          className={
            isSingleColumn ? "lb-columns lb-columns-single" : "lb-columns"
          }
        >
          {!isSingleColumn && (
            <LeaderboardColumn
              title="Monthly"
              category={category}
              entries={monthly}
              loading={loading}
            />
          )}
          <LeaderboardColumn
            title={isBankroll ? "Standings" : "All-Time"}
            category={category}
            entries={allTime}
            loading={loading}
          />
        </div>

        {isAchievements && (
          <p className="lb-note">Each earned tier counts separately.</p>
        )}

        <div className="lb-footer">
          <ButtonLink to="/" label="Home" />
        </div>
      </div>
    </section>
  );
}
