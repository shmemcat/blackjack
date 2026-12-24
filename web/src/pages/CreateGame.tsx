import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { LoginWarning } from "../components/LoginWarning";
import { PageTitle } from "../components/PageTitle";
import "../styles/play.css";

export type TableMode = "solo" | "online" | "practice";

export interface CreateTableRouteState {
  mode: TableMode;
  bankroll: number;
}

const MODE_OPTIONS: readonly { id: TableMode; label: string }[] = [
  { id: "solo", label: "Solo vs Dealer" },
  { id: "online", label: "Online Table" },
  { id: "practice", label: "Strategy Practice" },
];

const BANKROLL_OPTIONS = [500, 1000, 2500, 5000] as const;

export function CreateGame() {
  const navigate = useNavigate();

  const [mode, setMode] = useState<TableMode>("solo");
  const [bankroll, setBankroll] = useState<number>(1000);

  function handleStartTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const routeState: CreateTableRouteState = {
      mode,
      bankroll,
    };

    navigate("/table", { state: routeState });
  }

  return (
    <section className="page create-page">
      <PageTitle title="CREATE GAME" longTitle />

      <form
        className="setup-form create-setup page-body"
        onSubmit={handleStartTable}
      >
        <fieldset className="create-fieldset">
          <legend>Mode</legend>
          <div className="setup-radio-choices create-radio-bar">
            {MODE_OPTIONS.map((opt) => (
              <label key={opt.id}>
                <input
                  type="radio"
                  name="tableMode"
                  value={opt.id}
                  checked={mode === opt.id}
                  onChange={() => setMode(opt.id)}
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="create-fieldset">
          <legend>Starting Bankroll</legend>
          <div className="setup-radio-choices create-radio-bar">
            {BANKROLL_OPTIONS.map((amount) => (
              <label key={amount}>
                <input
                  type="radio"
                  name="startingBankroll"
                  value={amount}
                  checked={bankroll === amount}
                  onChange={() => setBankroll(amount)}
                />
                <span>${amount.toLocaleString()}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="btn-stack create-actions">
          <Button type="submit" label="Start Table" />
          <ButtonLink to="/play" label="Back" variant="secondary" />
        </div>

        <LoginWarning />
      </form>
    </section>
  );
}
