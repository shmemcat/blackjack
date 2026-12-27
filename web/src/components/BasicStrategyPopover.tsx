import { useEffect, useState, type Ref } from "react";
import {
  DEALER_UPCARDS,
  HARD_STRATEGY,
  PAIR_STRATEGY,
  SOFT_STRATEGY,
  type StrategyRecommendation,
  type StrategyTabId,
} from "../game/strategy";
import { Icon } from "./Icon";

const STRATEGY_TABS: readonly { id: StrategyTabId; label: string }[] = [
  { id: "hard", label: "Hard Totals" },
  { id: "soft", label: "Soft Totals" },
  { id: "pairs", label: "Pairs" },
];

export interface BasicStrategyPopoverProps {
  panelRef?: Ref<HTMLDivElement>;
  recommendation?: StrategyRecommendation | null;
  onClose: () => void;
}

export function BasicStrategyPopover({
  panelRef,
  recommendation,
  onClose,
}: BasicStrategyPopoverProps) {
  const [strategyTab, setStrategyTab] = useState<StrategyTabId>(
    () => recommendation?.tab ?? "hard",
  );

  useEffect(() => {
    if (recommendation?.tab) {
      setStrategyTab(recommendation.tab);
    }
  }, [recommendation?.tab]);

  const activeStrategyRows =
    strategyTab === "hard"
      ? HARD_STRATEGY
      : strategyTab === "soft"
        ? SOFT_STRATEGY
        : PAIR_STRATEGY;

  return (
    <div
      ref={panelRef}
      className="game-menu-panel table-popover-strategy"
      role="dialog"
      aria-labelledby="strategy-popover-title"
    >
      <div className="game-menu-heading">
        <div>
          <h2 id="strategy-popover-title">Basic Strategy</h2>
        </div>
        <button
          type="button"
          className="game-menu-close"
          aria-label="Close basic strategy"
          onClick={onClose}
        >
          <Icon name="xmark" size={16} />
        </button>
      </div>

      <div
        className="strategy-modal-tabs"
        role="tablist"
        aria-label="Basic strategy tables"
      >
        {STRATEGY_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="strategy-modal-tab"
            aria-selected={strategyTab === tab.id}
            onClick={() => setStrategyTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div
        className="table-strategy-legend"
        aria-label="Strategy action legend"
      >
        <span className="table-strategy-key">
          <span className="table-strat-chip table-strat-H">H</span> Hit
        </span>
        <span className="table-strategy-key">
          <span className="table-strat-chip table-strat-S">S</span> Stand
        </span>
        <span className="table-strategy-key">
          <span className="table-strat-chip table-strat-D">D</span> Double
        </span>
        <span className="table-strategy-key">
          <span className="table-strat-chip table-strat-P">P</span> Split
        </span>
      </div>

      <div className="table-strategy-wrap">
        <table className="table-strategy-grid">
          <thead>
            <tr>
              <th scope="col">Hand</th>
              {DEALER_UPCARDS.map((upcard) => (
                <th key={upcard} scope="col">
                  {upcard}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activeStrategyRows.map((row) => (
              <tr key={`${strategyTab}-${row.hand}`}>
                <th scope="row">{row.hand}</th>
                {row.moves.map((move, idx) => {
                  const isCurrentCell =
                    recommendation?.tab === strategyTab &&
                    recommendation?.rowHand === row.hand &&
                    recommendation?.dealerIndex === idx;
                  return (
                    <td
                      key={`${row.hand}-${DEALER_UPCARDS[idx]}`}
                      className={`table-strat-cell table-strat-${move}${
                        isCurrentCell ? " table-strat-cell-current" : ""
                      }`}
                    >
                      {move}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="fine-print strategy-modal-note">
        Columns show dealer&apos;s upcard (2–A). <strong>D</strong> doubles if
        allowed (else Hit; Stand on A,7–A,8).
      </p>
    </div>
  );
}
