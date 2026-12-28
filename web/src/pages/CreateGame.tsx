import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { LoginWarning } from "../components/LoginWarning";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import { MIN_BET } from "../game/engine";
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
type CreateGameType = "solo" | "bots" | "online";

export interface CreateTableRouteState {
  mode: TableMode;
  bankroll?: number;
  botCount?: number;
  fresh?: boolean;
  room?: ServerRoomView;
}

const BOTS_STORAGE_KEY = "blackjack.bots.v1";

function readStoredBotCount(): number {
  try {
    const raw = localStorage.getItem(BOTS_STORAGE_KEY);
    if (raw) {
      const n = Number(JSON.parse(raw));
      if (Number.isInteger(n) && n >= 1 && n <= 5) return n;
    }
  } catch {
    // Ignore storage errors
  }
  return 2;
}

const GAME_TYPE_OPTIONS: readonly { id: CreateGameType; label: string }[] = [
  { id: "solo", label: "Solo" },
  { id: "bots", label: "Versus Bots" },
  { id: "online", label: "Online" },
];

const BOT_COUNT_OPTIONS = [1, 2, 3, 4, 5] as const;

export function CreateGame() {
  const navigate = useNavigate();
  const { user, wallet, claimDaily, refreshWallet, setWalletFromServer } = useApp();

  useEffect(() => {
    void refreshWallet();
  }, [refreshWallet]);

  const [gameType, setGameType] = useState<CreateGameType>("solo");
  const [botCount, setBotCount] = useState<number>(readStoredBotCount);
  const [guestName, setGuestName] = useState<string>(readStoredGuestName);
  const [submitting, setSubmitting] = useState(false);
  const [claimingDaily, setClaimingDaily] = useState(false);
  const [error, setError] = useState("");

  const balance = wallet ? wallet.balance : user ? 5000 : 1000;
  const isBroke = balance < MIN_BET;
  const dailyAvailable = Boolean(user && wallet?.dailyAvailable);

  function handleSelectBotCount(count: number) {
    setBotCount(count);
    try {
      localStorage.setItem(BOTS_STORAGE_KEY, JSON.stringify(count));
    } catch {
      // Ignore storage errors
    }
  }

  async function handleStartTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || isBroke) return;
    setSubmitting(true);
    setError("");

    try {
      if (gameType === "online") {
        const cleanGuest = guestName.trim();
        if (!user && cleanGuest) {
          writeStoredGuestName(cleanGuest);
        }
        const room = await createOnlineLobby({
          guestName: user ? undefined : cleanGuest || undefined,
        });
        setWalletFromServer(room.wallet);
        navigate(`/room/${room.code}`, {
          state: { mode: "online", room } satisfies CreateTableRouteState,
        });
        return;
      }

      const bots = gameType === "bots" ? botCount : 0;
      const room = await createSoloRoom(bots);
      setWalletFromServer(room.wallet);
      navigate(`/room/${room.code}`, {
        state: {
          mode: "solo",
          botCount: bots,
          room,
        } satisfies CreateTableRouteState,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to create table. Please try again.",
      );
      setSubmitting(false);
    }
  }

  async function handleClaimDaily() {
    if (!dailyAvailable || claimingDaily) return;
    setClaimingDaily(true);
    setError("");
    try {
      await claimDaily();
    } finally {
      setClaimingDaily(false);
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
          <legend>Game Type</legend>
          <div className="setup-radio-choices create-radio-bar">
            {GAME_TYPE_OPTIONS.map((opt) => (
              <label key={opt.id}>
                <input
                  type="radio"
                  name="tableMode"
                  value={opt.id}
                  checked={gameType === opt.id}
                  onChange={() => setGameType(opt.id)}
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {gameType === "bots" && (
          <fieldset className="create-fieldset">
            <legend>Bots</legend>
            <div className="create-players-segmented">
              {BOT_COUNT_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={botCount === n}
                  onClick={() => handleSelectBotCount(n)}
                >
                  {n} {n === 1 ? "Bot" : "Bots"}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {gameType === "online" && !user && (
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

        {isBroke && (
          <p role="alert" className="join-error">
            {user
              ? dailyAvailable
                ? "You're out of chips. Claim your Daily $1,000 below to start a table."
                : "You're out of chips. Come back tomorrow for your Daily $1,000."
              : "You're out of guest chips. Sign in for a $5,000 permanent bankroll and Daily $1,000."}
          </p>
        )}

        {error && (
          <p role="alert" className="join-error">
            {error}
          </p>
        )}

        <div className="btn-stack create-actions">
          {isBroke && dailyAvailable ? (
            <Button
              type="button"
              variant="gold"
              disabled={claimingDaily}
              label={claimingDaily ? "Claiming…" : "Daily $1,000"}
              onClick={() => {
                void handleClaimDaily();
              }}
            />
          ) : (
            <Button
              type="submit"
              disabled={submitting || isBroke}
              label={
                submitting
                  ? "Starting…"
                  : gameType === "online"
                    ? "Open Table"
                    : "Start Table"
              }
            />
          )}
          <ButtonLink to="/play" label="Back" variant="secondary" />
        </div>

        <LoginWarning />
      </form>
    </section>
  );
}
