import { useState } from "react";
import { ButtonLink } from "../components/Buttons";
import { Card } from "../components/Card";
import { Icon } from "../components/Icon";
import { PageTitle } from "../components/PageTitle";
import "../styles/rules.css";

type RulesTabId =
  | "overview"
  | "values"
  | "turn"
  | "payouts"
  | "strategy";

const RULES_TABS: readonly { id: RulesTabId; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "values", label: "Card Values" },
  { id: "turn", label: "Your Turn" },
  { id: "payouts", label: "Dealer & Payouts" },
  { id: "strategy", label: "Basic Strategy" },
];

type StratCode = "H" | "S" | "D" | "P";

interface StrategyRow {
  hand: string;
  moves: readonly StratCode[];
}

const DEALER_UPCARDS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"] as const;

const HARD_STRATEGY: readonly StrategyRow[] = [
  { hand: "18+", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "17", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "16", moves: ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"] },
  { hand: "15", moves: ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"] },
  { hand: "13–14", moves: ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"] },
  { hand: "12", moves: ["H", "H", "S", "S", "S", "H", "H", "H", "H", "H"] },
  { hand: "11", moves: ["D", "D", "D", "D", "D", "D", "D", "D", "D", "D"] },
  { hand: "10", moves: ["D", "D", "D", "D", "D", "D", "D", "D", "H", "H"] },
  { hand: "9", moves: ["H", "D", "D", "D", "D", "H", "H", "H", "H", "H"] },
  { hand: "8 or less", moves: ["H", "H", "H", "H", "H", "H", "H", "H", "H", "H"] },
];

const SOFT_STRATEGY: readonly StrategyRow[] = [
  { hand: "A,9", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "A,8", moves: ["S", "S", "S", "S", "D", "S", "S", "S", "S", "S"] },
  { hand: "A,7", moves: ["D", "D", "D", "D", "D", "S", "S", "H", "H", "H"] },
  { hand: "A,6", moves: ["H", "D", "D", "D", "D", "H", "H", "H", "H", "H"] },
  { hand: "A,4–A,5", moves: ["H", "H", "D", "D", "D", "H", "H", "H", "H", "H"] },
  { hand: "A,2–A,3", moves: ["H", "H", "H", "D", "D", "H", "H", "H", "H", "H"] },
];

const PAIR_STRATEGY: readonly StrategyRow[] = [
  { hand: "A,A", moves: ["P", "P", "P", "P", "P", "P", "P", "P", "P", "P"] },
  { hand: "10,10", moves: ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"] },
  { hand: "9,9", moves: ["P", "P", "P", "P", "P", "S", "P", "P", "S", "S"] },
  { hand: "8,8", moves: ["P", "P", "P", "P", "P", "P", "P", "P", "P", "P"] },
  { hand: "7,7", moves: ["P", "P", "P", "P", "P", "P", "H", "H", "H", "H"] },
  { hand: "6,6", moves: ["P", "P", "P", "P", "P", "H", "H", "H", "H", "H"] },
  { hand: "5,5", moves: ["D", "D", "D", "D", "D", "D", "D", "D", "H", "H"] },
  { hand: "4,4", moves: ["H", "H", "H", "P", "P", "H", "H", "H", "H", "H"] },
  { hand: "2,2–3,3", moves: ["P", "P", "P", "P", "P", "P", "H", "H", "H", "H"] },
];

function StrategyTableBlock({
  title,
  rows,
}: {
  title: string;
  rows: readonly StrategyRow[];
}) {
  return (
    <div className="strategy-table-group">
      <h3>{title}</h3>
      <div className="strategy-table-wrap">
        <table className="strategy-table">
          <thead>
            <tr>
              <th scope="col">Your Hand</th>
              {DEALER_UPCARDS.map((card) => (
                <th key={card} scope="col">
                  {card}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${title}-${row.hand}`}>
                <th scope="row">{row.hand}</th>
                {row.moves.map((move, index) => (
                  <td
                    key={`${row.hand}-${DEALER_UPCARDS[index]}`}
                    className={`strat-cell strat-${move}`}
                  >
                    {move}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function Rules() {
  const [activeTab, setActiveTab] = useState<RulesTabId>("overview");

  return (
    <section className="page">
      <PageTitle title="RULES" />

      <div className="page-body">
        <div className="rules-layout">
          <nav className="rules-nav" aria-label="Rules sections">
            {RULES_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={activeTab === tab.id}
                className="rules-nav-btn"
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          <article className="rules-prose" aria-live="polite">
            {activeTab === "overview" && (
              <>
                <h2>The Objective</h2>
                <p>
                  Blackjack is a parlor duel between your hand and the
                  dealer&apos;s. Your goal is to finish with a higher total than
                  the dealer <strong>without going over 21</strong> — or to let
                  the dealer bust by drawing past 21 while you stand pat.
                </p>

                <div className="rules-figures-row">
                  <figure className="rules-figure">
                    <div className="rules-hand rules-hand-spaced">
                      <Card
                        size="md"
                        highlight
                        card={{ id: "r-bj-1", rank: "A", suit: "spades" }}
                      />
                      <Card
                        size="md"
                        highlight
                        card={{ id: "r-bj-2", rank: "K", suit: "hearts" }}
                      />
                    </div>
                    <figcaption>
                      <strong>Natural Blackjack · 21</strong>
                      An Ace plus any 10-value card on the opening deal pays 3:2
                      immediately.
                    </figcaption>
                  </figure>

                  <figure className="rules-figure">
                    <div className="rules-hand rules-hand-overlap">
                      <Card
                        size="md"
                        card={{ id: "r-dl-1", rank: "6", suit: "diamonds" }}
                      />
                      <Card size="md" faceDown />
                    </div>
                    <figcaption>
                      <strong>The Dealer&apos;s Upcard</strong>
                      One card is dealt face up and one face down (the hole
                      card) until players finish acting.
                    </figcaption>
                  </figure>
                </div>

                <h3>Flow of a Round</h3>
                <ol className="rules-list">
                  <li>
                    <strong>Place your wager:</strong> Stack chips within the
                    table minimum and maximum before the deal.
                  </li>
                  <li>
                    <strong>Initial deal:</strong> Every seated player receives
                    two face-up cards; the dealer receives one upcard and one
                    face-down hole card.
                  </li>
                  <li>
                    <strong>Play your hand:</strong> Hit, Stand, Double Down, or
                    Split a pair based on your total and the dealer&apos;s
                    upcard.
                  </li>
                  <li>
                    <strong>Dealer settles:</strong> Once all players stand, the
                    dealer reveals the hole card, hits on 16 or less and on Soft
                    17 (standing on Hard 17 or higher), and pays every winning
                    spot.
                  </li>
                </ol>
              </>
            )}

            {activeTab === "values" && (
              <>
                <h2>Card Values</h2>
                <p>
                  Suits never matter in Blackjack — only rank counts. Every card
                  falls into one of three simple groups:
                </p>

                <ul className="rules-list">
                  <li>
                    <strong>Number cards (2–10):</strong> Worth their printed
                    pip value.
                  </li>
                  <li>
                    <strong>Face cards (J, Q, K):</strong> Each is worth{" "}
                    <strong>10</strong>.
                  </li>
                  <li>
                    <strong>Aces (A):</strong> Worth either <strong>11</strong>{" "}
                    or <strong>1</strong> — automatically flexing to whichever
                    gives you the stronger total without busting.
                  </li>
                </ul>

                <div className="rules-figures-row">
                  <figure className="rules-figure">
                    <div className="rules-hand rules-hand-overlap">
                      <Card
                        size="md"
                        card={{ id: "r-val-j", rank: "J", suit: "clubs" }}
                      />
                      <Card
                        size="md"
                        card={{ id: "r-val-q", rank: "Q", suit: "diamonds" }}
                      />
                    </div>
                    <figcaption>
                      <strong>Hard 20</strong>
                      All Jacks, Queens, Kings, and 10s count as ten points.
                    </figcaption>
                  </figure>

                  <figure className="rules-figure">
                    <div className="rules-hand rules-hand-overlap">
                      <Card
                        size="md"
                        card={{ id: "r-soft-a", rank: "A", suit: "hearts" }}
                      />
                      <Card
                        size="md"
                        card={{ id: "r-soft-6", rank: "6", suit: "spades" }}
                      />
                    </div>
                    <figcaption>
                      <strong>Soft 17 (7 or 17)</strong>
                      Contains an Ace counted as 11 — you cannot bust on the
                      next hit.
                    </figcaption>
                  </figure>
                </div>

                <h3>Soft vs. Hard Hands</h3>
                <p>
                  A <strong>soft hand</strong> uses an Ace as 11. If you draw a
                  10 onto Soft 17 (<code>A + 6 + 10</code>), the Ace quietly
                  drops to 1 so your hand becomes a <strong>Hard 17</strong>{" "}
                  rather than busting.
                </p>

                <figure className="rules-figure">
                  <div className="rules-hand rules-hand-overlap">
                    <Card
                      size="md"
                      card={{ id: "r-hard-a", rank: "A", suit: "hearts" }}
                    />
                    <Card
                      size="md"
                      card={{ id: "r-hard-6", rank: "6", suit: "spades" }}
                    />
                    <Card
                      size="md"
                      card={{ id: "r-hard-10", rank: "10", suit: "clubs" }}
                    />
                  </div>
                  <figcaption>
                    <strong>Soft 17 becomes Hard 17</strong>
                    With the Ace now locked at 1, any card above 4 will bust.
                  </figcaption>
                </figure>
              </>
            )}

            {activeTab === "turn" && (
              <>
                <h2>Your Turn</h2>
                <p>
                  On your turn you choose how to play your cards. Any total over
                  21 is an immediate <strong>Bust</strong> and forfeits the
                  wager, even if the dealer later busts too.
                </p>

                <div className="rules-action-grid">
                  <div className="rules-action-card">
                    <div className="rules-action-header">
                      <Icon name="cards" size={15} />
                      <h3>Hit</h3>
                    </div>
                    <p>
                      Draw one more card from the shoe. You may hit repeatedly
                      until you choose to stand or exceed 21.
                    </p>
                  </div>

                  <div className="rules-action-card">
                    <div className="rules-action-header">
                      <Icon name="hand" size={15} />
                      <h3>Stand</h3>
                    </div>
                    <p>
                      Keep your current total and end your turn. Play moves to
                      the next hand or to the dealer.
                    </p>
                  </div>

                  <div className="rules-action-card">
                    <div className="rules-action-header">
                      <Icon name="coins" size={15} />
                      <h3>Double Down</h3>
                    </div>
                    <p>
                      Double your wager on an opening two-card hand in exchange
                      for <strong>exactly one more card</strong>, then stand
                      automatically.
                    </p>
                  </div>

                  <div className="rules-action-card">
                    <div className="rules-action-header">
                      <Icon name="clone" size={15} />
                      <h3>Split Pair</h3>
                    </div>
                    <p>
                      When dealt two cards of equal value, post a matching wager
                      to separate them into two independent hands.
                    </p>
                  </div>
                </div>

                <div className="rules-figures-row">
                  <figure className="rules-figure">
                    <div className="rules-hand rules-hand-overlap">
                      <Card
                        size="md"
                        card={{ id: "r-dbl-1", rank: "6", suit: "clubs" }}
                      />
                      <Card
                        size="md"
                        card={{ id: "r-dbl-2", rank: "5", suit: "diamonds" }}
                      />
                    </div>
                    <figcaption>
                      <strong>Prime Double · Hard 11</strong>
                      Any 10-value card lands on 21 — the signature double-down
                      spot.
                    </figcaption>
                  </figure>

                  <figure className="rules-figure">
                    <div className="rules-hand rules-hand-spaced">
                      <Card
                        size="md"
                        card={{ id: "r-sp-1", rank: "8", suit: "spades" }}
                      />
                      <Card
                        size="md"
                        card={{ id: "r-sp-2", rank: "8", suit: "hearts" }}
                      />
                    </div>
                    <figcaption>
                      <strong>Always Split 8s &amp; Aces</strong>
                      Turning a stiff 16 into two fresh 8-starts cuts your house
                      edge dramatically.
                    </figcaption>
                  </figure>
                </div>
              </>
            )}

            {activeTab === "payouts" && (
              <>
                <h2>Dealer Rules &amp; Payouts</h2>
                <p>
                  Unlike players, the dealer follows fixed house mechanics with
                  no discretion to double, split, or stand early:
                </p>

                <ul className="rules-list">
                  <li>
                    <strong>6-Deck Shoe:</strong> Every table deals from a
                    standard 6-deck shoe (312 cards) with a cut card.
                  </li>
                  <li>
                    <strong>Draws to 16 &amp; Hits Soft 17 (H17):</strong> The
                    dealer must hit any hand totaling 16 or less and always{" "}
                    <strong>hits on Soft 17</strong> (<code>A + 6</code>), while
                    always <strong>standing on Hard 17</strong> or higher.
                  </li>
                  <li>
                    <strong>Insurance:</strong> When the dealer shows an Ace,
                    you may place a side bet of up to half your wager paying 2:1
                    if the dealer holds a natural Blackjack.
                  </li>
                </ul>

                <h3>Payout Reference</h3>
                <div className="rules-table-wrap">
                  <table className="rules-table">
                    <thead>
                      <tr>
                        <th scope="col">Outcome</th>
                        <th scope="col">Payout</th>
                        <th scope="col">Example ($100 Wager)</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Natural Blackjack (A + 10-value)</td>
                        <td>
                          <span className="rules-payout-badge rules-payout-gold">
                            3:2
                          </span>
                        </td>
                        <td>Wins $150 ($250 returned)</td>
                      </tr>
                      <tr>
                        <td>Standard Win / Dealer Busts</td>
                        <td>
                          <span className="rules-payout-badge">1:1</span>
                        </td>
                        <td>Wins $100 ($200 returned)</td>
                      </tr>
                      <tr>
                        <td>Insurance (Dealer has Blackjack)</td>
                        <td>
                          <span className="rules-payout-badge">2:1</span>
                        </td>
                        <td>$50 side bet wins $100</td>
                      </tr>
                      <tr>
                        <td>Push (Equal hand totals)</td>
                        <td>
                          <span className="rules-payout-badge">Push</span>
                        </td>
                        <td>Original $100 returned</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {activeTab === "strategy" && (
              <>
                <h2>Basic Strategy Quick Reference</h2>
                <p>
                  Basic Strategy is the mathematically optimal move for every
                  hand against the dealer&apos;s upcard under{" "}
                  <strong>6-Deck H17 (Dealer Hits Soft 17)</strong> rules.
                </p>

                <div className="strategy-legend" aria-label="Strategy key">
                  <span className="strategy-key">
                    <span className="strategy-chip strat-H">H</span> Hit
                  </span>
                  <span className="strategy-key">
                    <span className="strategy-chip strat-S">S</span> Stand
                  </span>
                  <span className="strategy-key">
                    <span className="strategy-chip strat-D">D</span> Double
                    (else Hit; Stand on A,7–A,8)
                  </span>
                  <span className="strategy-key">
                    <span className="strategy-chip strat-P">P</span> Split
                  </span>
                </div>

                <div className="strategy-tables-stack">
                  <StrategyTableBlock
                    title="Hard Totals"
                    rows={HARD_STRATEGY}
                  />
                  <StrategyTableBlock
                    title="Soft Totals"
                    rows={SOFT_STRATEGY}
                  />
                  <StrategyTableBlock title="Pairs" rows={PAIR_STRATEGY} />
                </div>
              </>
            )}
          </article>
        </div>

        <div className="btn-row rules-footer">
          <ButtonLink to="/" label="Home" />
        </div>
      </div>
    </section>
  );
}
