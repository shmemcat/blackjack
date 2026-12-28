import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BasicStrategyPopover } from "./BasicStrategyPopover";
import { Button } from "./Buttons";
import { Card } from "./Card";
import { ArtistSignatureLink, Icon } from "./Icon";
import { useApp } from "../context/AppContext";
import { cardPointValue } from "../game/engine";
import {
  createEmptyPracticeStats,
  formatPracticeAction,
  generatePracticeScenario,
  getStreakBarModel,
  loadPracticeStats,
  recordPracticeAnswer,
  savePracticeStats,
  type PracticeAction,
  type PracticePersistedStats,
  type PracticeScenario,
} from "../game/practice";
import {
  ACHIEVEMENT_UPDATED_EVENT,
  fetchUserStats,
  recordServerPracticeAnswer,
} from "../lib/blackjackApi";
import { useReducedMotion } from "../lib/motionPreference";
import { playTableSound } from "../lib/soundEffects";
import "../styles/table.css";
import "../styles/practice.css";

interface DrillFeedback {
  chosen: PracticeAction;
  recommended: PracticeAction;
  correct: boolean;
  explanation: string;
  hitMilestone: number | null;
}

type PracticePopover = "strategy" | "menu" | null;

function formatAccuracy(correct: number, total: number): string {
  if (total === 0) return "—";
  return `${Math.round((correct / total) * 100)}%`;
}

export function StrategyPracticeBoard() {
  const navigate = useNavigate();
  const { user, options, sfxVolume, sfxMuted, pushToast } = useApp();
  const reducedMotion = useReducedMotion();

  const [stats, setStats] = useState<PracticePersistedStats>(() =>
    user ? createEmptyPracticeStats() : loadPracticeStats(),
  );
  const [sessionAnswered, setSessionAnswered] = useState(0);
  const [sessionCorrect, setSessionCorrect] = useState(0);

  // Sync persisted server practice stats when signed in (never leak guest localStorage stats)
  useEffect(() => {
    if (!user) {
      setStats(loadPracticeStats());
      return;
    }
    setStats(createEmptyPracticeStats());
    const controller = new AbortController();
    fetchUserStats(controller.signal)
      .then((bundle) => {
        if (!controller.signal.aborted) {
          setStats(bundle.practice);
        }
      })
      .catch(() => {
        // Keep clean empty account stats if offline
      });
    return () => controller.abort();
  }, [user?.id]);
  const [scenario, setScenario] = useState<PracticeScenario>(() =>
    generatePracticeScenario(),
  );
  const [feedback, setFeedback] = useState<DrillFeedback | null>(null);
  const [activePopover, setActivePopover] = useState<PracticePopover>(null);

  const showStrategyButton = Boolean(options.showPracticeStrategyChart);
  const popoverOpen = activePopover !== null;

  const menuContainerRef = useRef<HTMLDivElement>(null);
  const popoverPanelRef = useRef<HTMLDivElement>(null);
  const strategyBtnRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const autoNextTimerRef = useRef<number | null>(null);

  const closePopover = useCallback((restoreFocus = false) => {
    setActivePopover((previous) => {
      if (restoreFocus) {
        if (previous === "strategy") strategyBtnRef.current?.focus();
        else if (previous === "menu") menuBtnRef.current?.focus();
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!showStrategyButton && activePopover === "strategy") {
      setActivePopover(null);
    }
  }, [showStrategyButton, activePopover]);

  const clearAutoNext = useCallback(() => {
    if (autoNextTimerRef.current !== null) {
      window.clearTimeout(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearAutoNext, [clearAutoNext]);

  const dealNextScenario = useCallback(() => {
    clearAutoNext();
    setFeedback(null);
    setScenario(generatePracticeScenario());
    playTableSound("deal", sfxVolume, sfxMuted);
  }, [clearAutoNext, sfxVolume, sfxMuted]);

  const handleAnswer = useCallback(
    (chosen: PracticeAction) => {
      if (feedback) return;
      if (chosen === "split" && !scenario.canSplit) return;

      const recommended = scenario.recommendation.action;
      const correct = chosen === recommended;

      const nextStats = recordPracticeAnswer(stats, correct, scenario.category);
      if (!user) {
        savePracticeStats(nextStats);
      } else {
        void recordServerPracticeAnswer(scenario.category, correct)
          .then((res) => {
            setStats(res.practice);
            if (res.newly_unlocked?.length) {
              window.dispatchEvent(new CustomEvent(ACHIEVEMENT_UPDATED_EVENT));
              for (const ach of res.newly_unlocked) {
                pushToast({
                  title: `Achievement Unlocked: ${ach.name}`,
                  message: ach.description,
                  icon: "trophy",
                  achievementId: ach.tier ? `${ach.id}_${ach.tier}` : ach.id,
                });
              }
            }
          })
          .catch(() => {
            // Keep optimistic local update if transient error
          });
      }
      setStats(nextStats);
      setSessionAnswered((n) => n + 1);
      if (correct) setSessionCorrect((n) => n + 1);

      const hitMilestone =
        correct &&
        nextStats.currentStreak > 0 &&
        nextStats.currentStreak % 10 === 0
          ? nextStats.currentStreak
          : null;

      setFeedback({
        chosen,
        recommended,
        correct,
        explanation: scenario.recommendation.tip.replace(
          /^Basic Strategy \([^)]*\):\s*/,
          "",
        ),
        hitMilestone,
      });

      if (hitMilestone) {
        playTableSound("blackjack", sfxVolume, sfxMuted);
      } else if (correct) {
        playTableSound("win", sfxVolume, sfxMuted);
      } else {
        playTableSound("loss", sfxVolume, sfxMuted);
      }

      if (correct) {
        clearAutoNext();
        autoNextTimerRef.current = window.setTimeout(
          () => {
            autoNextTimerRef.current = null;
            setFeedback(null);
            setScenario(generatePracticeScenario());
            playTableSound("deal", sfxVolume, sfxMuted);
          },
          reducedMotion ? 550 : hitMilestone ? 1500 : 1050,
        );
      }
    },
    [
      feedback,
      scenario,
      stats,
      user,
      pushToast,
      sfxVolume,
      sfxMuted,
      clearAutoNext,
      reducedMotion,
    ],
  );

  // Close popover on Escape or outside click
  useEffect(() => {
    if (!popoverOpen) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        closePopover(true);
      }
    }

    function handlePointerDown(e: PointerEvent) {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setActivePopover(null);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [popoverOpen, closePopover]);

  // Clamp anchored popover height within frame
  useLayoutEffect(() => {
    if (!popoverOpen) return;
    const container = menuContainerRef.current;
    const content = popoverPanelRef.current;
    if (!container || !content) return;

    const frame = container.closest<HTMLElement>(".site-frame");
    const updateHeight = () => {
      let bottom = window.innerHeight - 16;
      if (frame) {
        const style = getComputedStyle(frame);
        bottom = Math.min(
          bottom,
          frame.getBoundingClientRect().bottom -
            parseFloat(style.borderBottomWidth || "0") -
            Math.max(16, parseFloat(style.paddingBottom || "0")),
        );
      }
      content.style.maxHeight = `${Math.max(180, bottom - content.getBoundingClientRect().top)}px`;
    };

    updateHeight();
    window.addEventListener("resize", updateHeight);
    return () => window.removeEventListener("resize", updateHeight);
  }, [popoverOpen, activePopover]);

  // Keyboard shortcuts: H / S / D / P to answer, Enter / Space for Next Hand
  useEffect(() => {
    if (popoverOpen) return;

    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (
        (key === "enter" || key === " ") &&
        typeof target?.closest === "function" &&
        target.closest("button, a, [role='button'], [role='menuitem'], summary")
      ) {
        return;
      }
      if (!feedback) {
        if (key === "h") {
          e.preventDefault();
          handleAnswer("hit");
        } else if (key === "s") {
          e.preventDefault();
          handleAnswer("stand");
        } else if (key === "d") {
          e.preventDefault();
          handleAnswer("double");
        } else if (key === "p" && scenario.canSplit) {
          e.preventDefault();
          handleAnswer("split");
        }
      } else if (key === "enter" || key === " ") {
        e.preventDefault();
        dealNextScenario();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [popoverOpen, feedback, scenario.canSplit, handleAnswer, dealNextScenario]);

  const streakBar = getStreakBarModel(stats.currentStreak);
  const upcardLabel =
    scenario.dealerUpcard.rank === "A"
      ? "A"
      : String(cardPointValue(scenario.dealerUpcard.rank));

  function actionButtonClass(action: PracticeAction): string {
    if (!feedback) return "action-btn";
    if (action === feedback.recommended) {
      return "action-btn practice-action-correct";
    }
    if (!feedback.correct && action === feedback.chosen) {
      return "action-btn practice-action-wrong";
    }
    return "action-btn practice-action-dim";
  }

  return (
    <section
      className="table-page practice-page"
      aria-label="Blackjack Strategy Practice"
    >
      <div
        className="table-arena practice-arena"
        data-popover-open={popoverOpen || undefined}
      >
        <div className="table-arena-backdrop" aria-hidden="true" />

        {/* Top Bar: Green Milestone Streak Bar + Optional Strategy Chart & Hamburger Menu */}
        <header
          className="practice-top-bar"
          data-strategy-button={showStrategyButton || undefined}
        >
          <div
            className="streak-progress-wrap"
            aria-label={`Strategy streak ${stats.currentStreak} in a row, best ${stats.bestStreak}`}
          >
            <div className="streak-progress-header">
              <span className="streak-count-label">
                Streak{" "}
                <strong className="streak-count-val">
                  {stats.currentStreak}
                </strong>
              </span>
              <span className="streak-best-label">
                Best <strong>{stats.bestStreak}</strong>
              </span>
            </div>

            <div
              className="streak-track-shell"
              role="progressbar"
              aria-label="Current correct strategy streak"
              aria-valuemin={streakBar.windowStart}
              aria-valuemax={streakBar.windowEnd}
              aria-valuenow={stats.currentStreak}
            >
              <div className="streak-track">
                <div
                  className="streak-track-fill"
                  style={{ width: `${streakBar.fillPercent}%` }}
                />
              </div>

              <div className="streak-milestones" aria-hidden="true">
                {streakBar.milestones.map((node) => (
                  <span
                    key={node.value}
                    className={`streak-node${node.reached ? " streak-node-reached" : ""}`}
                    style={{ left: `${node.positionPercent}%` }}
                    title={`${node.value} in a row`}
                  >
                    {node.reached ? (
                      <Icon name="check" size={12} />
                    ) : (
                      <span>{node.value}</span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div
            className="practice-menu-anchor"
            ref={menuContainerRef}
            data-popover-open={popoverOpen || undefined}
          >
            {showStrategyButton && (
              <button
                ref={strategyBtnRef}
                type="button"
                className="table-icon-btn"
                data-active={activePopover === "strategy" || undefined}
                aria-label="Basic strategy tables"
                title="Basic strategy tables"
                aria-haspopup="dialog"
                aria-expanded={activePopover === "strategy"}
                onClick={() =>
                  setActivePopover((prev) =>
                    prev === "strategy" ? null : "strategy",
                  )
                }
              >
                <Icon name="receipt" size={18} />
              </button>
            )}

            <button
              ref={menuBtnRef}
              type="button"
              className="table-icon-btn"
              data-active={activePopover === "menu" || undefined}
              aria-label="Practice menu and stats"
              title="Practice menu"
              aria-haspopup="dialog"
              aria-expanded={activePopover === "menu"}
              onClick={() =>
                setActivePopover((prev) => (prev === "menu" ? null : "menu"))
              }
            >
              <Icon name="bars" size={18} />
            </button>

            {showStrategyButton && activePopover === "strategy" && (
              <BasicStrategyPopover
                panelRef={popoverPanelRef}
                recommendation={scenario.recommendation}
                onClose={() => closePopover(true)}
              />
            )}

            {activePopover === "menu" && (
              <div
                ref={popoverPanelRef}
                className="game-menu-panel table-popover-menu"
                role="dialog"
                aria-labelledby="practice-menu-title"
              >
                <div className="game-menu-heading">
                  <div>
                    <h2 id="practice-menu-title">Practice Stats</h2>
                    <p className="game-menu-subtitle">
                      6-Deck · Dealer Hits Soft 17 · Strategy Drill
                    </p>
                  </div>
                  <button
                    type="button"
                    className="game-menu-close"
                    aria-label="Close practice menu"
                    onClick={() => closePopover(true)}
                  >
                    <Icon name="xmark" size={16} />
                  </button>
                </div>

                <dl className="game-menu-facts">
                  <div>
                    <dt>Current Streak</dt>
                    <dd className="tabular-val">
                      {stats.currentStreak} in a row
                    </dd>
                  </div>
                  <div>
                    <dt>Highest Streak</dt>
                    <dd className="tabular-val practice-stat-best">
                      {stats.bestStreak} in a row
                    </dd>
                  </div>
                  <div>
                    <dt>Session Accuracy</dt>
                    <dd className="tabular-val">
                      {formatAccuracy(sessionCorrect, sessionAnswered)}
                      {sessionAnswered > 0
                        ? ` (${sessionCorrect}/${sessionAnswered})`
                        : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>All-Time Accuracy</dt>
                    <dd className="tabular-val">
                      {formatAccuracy(stats.totalCorrect, stats.totalAnswered)}
                      {stats.totalAnswered > 0
                        ? ` (${stats.totalCorrect}/${stats.totalAnswered})`
                        : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>Hard Totals</dt>
                    <dd className="tabular-val">
                      {formatAccuracy(
                        stats.byCategory.hard.correct,
                        stats.byCategory.hard.answered,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Soft Totals</dt>
                    <dd className="tabular-val">
                      {formatAccuracy(
                        stats.byCategory.soft.correct,
                        stats.byCategory.soft.answered,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Pairs</dt>
                    <dd className="tabular-val">
                      {formatAccuracy(
                        stats.byCategory.pairs.correct,
                        stats.byCategory.pairs.answered,
                      )}
                    </dd>
                  </div>
                </dl>

                <hr className="game-menu-hr" />

                <div className="game-menu-actions">
                  <button
                    type="button"
                    className="game-menu-action"
                    onClick={() => {
                      setActivePopover(null);
                      navigate("/user");
                    }}
                  >
                    <Icon name="user" size={15} />
                    <span className="game-menu-action-text">
                      <strong>View User Stats</strong>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="game-menu-action"
                    onClick={() => {
                      setActivePopover(null);
                      navigate("/options");
                    }}
                  >
                    <Icon name="gear" size={15} />
                    <span className="game-menu-action-text">
                      <strong>Options</strong>
                    </span>
                  </button>
                </div>

                <hr className="game-menu-hr" />

                <Button
                  label="Leave Practice"
                  variant="secondary"
                  fullWidth
                  className="game-menu-leave"
                  onClick={() => {
                    setActivePopover(null);
                    navigate("/play");
                  }}
                />
              </div>
            )}
          </div>
        </header>

        {/* Dealer Upcard Zone */}
        <section className="dealer-zone practice-dealer-zone" aria-label="Dealer upcard">
          <div className="seat-header">
            <span className="seat-pill">
              <Icon name="crown-solid" size={12} className="seat-pill-icon" />
              <span className="seat-pill-label">Dealer</span>
            </span>
            <span className="score-pill">Showing {upcardLabel}</span>
          </div>

          <div key={`dealer-${scenario.id}`} className="card-fan practice-card-fan">
            <div className="card-fan-item">
              <Card card={scenario.dealerUpcard} size="lg" />
            </div>
            <div className="card-fan-item card-fan-item-under">
              <Card
                card={scenario.dealerHoleCard}
                faceDown
                backDesign={options.cardBack}
                size="lg"
              />
            </div>
          </div>
        </section>

        {/* Center Prompt & Immediate Drill Feedback */}
        <div className="parlor-arc practice-arc">
          <p className="parlor-watermark" aria-hidden="true">
            BLACKJACK PAYS 3 TO 2 · DEALER HITS SOFT 17
          </p>

          <p
            className={`phase-hint practice-feedback${
              feedback
                ? feedback.correct
                  ? " practice-feedback-correct"
                  : " practice-feedback-wrong"
                : " phase-hint-turn"
            }`}
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {!feedback ? (
              "Choose the optimal play"
            ) : feedback.correct ? (
              feedback.hitMilestone ? (
                <>
                  <strong>{feedback.hitMilestone} in a row!</strong>{" "}
                  {feedback.explanation}
                </>
              ) : (
                <>
                  <strong>Correct!</strong> {feedback.explanation}
                </>
              )
            ) : (
              <>
                <strong>
                  Not quite — optimal play is{" "}
                  {formatPracticeAction(feedback.recommended)}.
                </strong>{" "}
                {feedback.explanation}
              </>
            )}
          </p>
        </div>

        {/* Player Two-Card Drill Hand */}
        <section className="player-zone practice-player-zone" aria-label="Your two-card hand">
          <div key={`player-${scenario.id}`} className="card-fan practice-card-fan">
            {scenario.playerCards.map((card) => (
              <div key={card.id} className="card-fan-item">
                <Card
                  card={card}
                  size="lg"
                  highlight={Boolean(feedback?.hitMilestone)}
                />
              </div>
            ))}
          </div>

          {options.showHandTotal && (
            <div className="hand-meta-row">
              <span
                className={`score-pill${
                  feedback
                    ? feedback.correct
                      ? " score-pill-success"
                      : " score-pill-danger"
                    : " score-pill-active"
                }`}
              >
                {scenario.handLabel}
              </span>
            </div>
          )}
        </section>

        <ArtistSignatureLink />
      </div>

      {/* Action Dock: Split / Double / Stand / Hit (plus Next Hand after a miss) */}
      <footer className="action-dock" aria-label="Strategy practice actions">
        {feedback && !feedback.correct ? (
          <div className="action-dock-grid action-dock-result practice-dock-next">
            <Button
              label="Next Hand"
              className="action-btn"
              onClick={dealNextScenario}
            />
          </div>
        ) : (
          <div className="action-dock-grid action-dock-turn">
            <Button
              label="Split"
              variant="secondary"
              className={actionButtonClass("split")}
              disabled={Boolean(feedback) || !scenario.canSplit}
              title={
                scenario.canSplit
                  ? "Split pair (P)"
                  : "Available only on equal-value pairs"
              }
              onClick={() => handleAnswer("split")}
            />
            <Button
              label="Double"
              variant="secondary"
              className={actionButtonClass("double")}
              disabled={Boolean(feedback)}
              title="Double Down (D)"
              onClick={() => handleAnswer("double")}
            />
            <Button
              label="Stand"
              className={actionButtonClass("stand")}
              disabled={Boolean(feedback)}
              title="Stand (S)"
              onClick={() => handleAnswer("stand")}
            />
            <Button
              label="Hit"
              className={actionButtonClass("hit")}
              disabled={Boolean(feedback)}
              title="Hit (H)"
              onClick={() => handleAnswer("hit")}
            />
          </div>
        )}
      </footer>
    </section>
  );
}
