import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { LoginWarning } from "../components/LoginWarning";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import {
  createOnlineLobby,
  createSoloRoom,
  type ServerRoomView,
} from "../lib/blackjackApi";
import {
  readStoredGuestName,
  writeStoredGuestName,
} from "../lib/lobbyStore";
import "../styles/play.css";

export type TableMode = "solo" | "online" | "practice";

export interface CreateTableRouteState {
  mode: TableMode;
  bankroll: number;
  fresh?: boolean;
  room?: ServerRoomView;
}

const PLAYERS_STORAGE_KEY = "blackjack.players.v1";

function readStoredPlayers(): number {
  try {
    const raw = localStorage.getItem(PLAYERS_STORAGE_KEY);
    if (raw) {
      const n = Number(JSON.parse(raw));
      if (Number.isInteger(n) && n >= 2 && n <= 6) return n;
    }
  } catch {
    // Ignore storage errors
  }
  return 6;
}

const MODE_OPTIONS: readonly { id: Exclude<TableMode, "practice">; label: string }[] = [
  { id: "solo", label: "Solo vs Dealer" },
  { id: "online", label: "Online Table" },
];

const BANKROLL_OPTIONS = [500, 1000, 2500, 5000] as const;
const PLAYER_COUNT_OPTIONS = [2, 3, 4, 5, 6] as const;

export function CreateGame() {
  const navigate = useNavigate();
  const { user, refreshSavedGames } = useApp();

  const [mode, setMode] = useState<Exclude<TableMode, "practice">>("solo");
  const [bankroll, setBankroll] = useState<number>(1000);
  const [players, setPlayers] = useState<number>(readStoredPlayers);
  const [guestName, setGuestName] = useState<string>(readStoredGuestName);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  function handleSelectPlayers(count: number) {
    setPlayers(count);
    try {
      localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(count));
    } catch {
      // Ignore storage errors
    }
  }

  async function handleStartTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");

    try {
      if (mode === "online") {
        const cleanGuest = guestName.trim();
        if (!user && cleanGuest) {
          writeStoredGuestName(cleanGuest);
        }
        const room = await createOnlineLobby({
          capacity: players,
          bankroll,
          guestName: user ? undefined : cleanGuest || undefined,
        });
        void refreshSavedGames();
        navigate(`/game/lobby/${room.code}`, { state: { room } });
        return;
      }

      const room = await createSoloRoom(bankroll);
      void refreshSavedGames();
      const routeState: CreateTableRouteState = {
        mode: "solo",
        bankroll,
        room,
      };
      navigate(`/room/${room.code}`, { state: routeState });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to create table. Please try again.",
      );
      setSubmitting(false);
    }
  }

  return (
    <section className="page create-page">
      <PageTitle title="CREATE GAME" longTitle />

      <form
        className="setup-form create-setup page-body"
        onSubmit={(e) => {
          void handleStartTable(e);
        }}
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

        {mode === "online" && !user && (
          <label className="create-name-field">
            <span>Your name</span>
            <input
              type="text"
              value={guestName}
              maxLength={24}
              placeholder="Guest"
              autoComplete="nickname"
              onChange={(e) => setGuestName(e.target.value)}
            />
          </label>
        )}

        {mode === "online" && (
          <fieldset className="create-fieldset">
            <legend>Players</legend>
            <div className="create-players-segmented">
              {PLAYER_COUNT_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={players === n}
                  onClick={() => handleSelectPlayers(n)}
                >
                  {n} Players
                </button>
              ))}
            </div>
          </fieldset>
        )}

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

        {error && (
          <p role="alert" className="join-error">
            {error}
          </p>
        )}

        <div className="btn-stack create-actions">
          <Button
            type="submit"
            disabled={submitting}
            label={
              submitting
                ? "Creating…"
                : mode === "online"
                  ? "Create Lobby"
                  : "Start Table"
            }
          />
          <ButtonLink to="/play" label="Back" variant="secondary" />
        </div>

        <LoginWarning />
      </form>
    </section>
  );
}
