import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { LoginWarning } from "../components/LoginWarning";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import { joinOnlineLobby } from "../lib/blackjackApi";
import {
  readStoredGuestName,
  writeStoredGuestName,
} from "../lib/lobbyStore";
import "../styles/play.css";

export function JoinGame() {
  const { user, refreshSavedGames } = useApp();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [name, setName] = useState(readStoredGuestName);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  function sanitizeCode(raw: string) {
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const cleaned = sanitizeCode(code);
    if (cleaned.length !== 6) {
      setError("Enter a 6-character lobby code.");
      return;
    }

    const cleanName = name.trim();
    if (!user && cleanName) {
      writeStoredGuestName(cleanName);
    }

    setSubmitting(true);
    setError("");
    try {
      const room = await joinOnlineLobby(
        cleaned,
        user ? undefined : cleanName || undefined,
      );
      void refreshSavedGames();
      if (room.status === "playing") {
        navigate(`/room/${room.code}`, { state: { mode: "online", room } });
      } else {
        navigate(`/game/lobby/${room.code}`, { state: { room } });
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not join that lobby. Check the code and try again.",
      );
      setSubmitting(false);
    }
  }

  return (
    <section className="page join-page">
      <PageTitle title="JOIN GAME" longTitle />

      <form
        className="setup-form join-setup page-body"
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        noValidate
      >
        <div className="join-intro">
          <h2>Enter the lobby code</h2>
          <p id="lobby-code-hint" className="join-hint">
            The game host can provide you with a code, or simply visit the game
            lobby link.
          </p>
        </div>

        <label className="sr-only" htmlFor="lobby-code">
          Lobby Code
        </label>
        <input
          id="lobby-code"
          type="text"
          className="join-code-sister"
          placeholder="Lobby Code"
          aria-describedby="lobby-code-hint"
          required
          minLength={6}
          maxLength={6}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={code}
          onChange={(e) => {
            setCode(sanitizeCode(e.target.value));
            if (error) setError("");
          }}
        />

        {!user && (
          <label className="join-name-field">
            <span>Your name</span>
            <input
              type="text"
              value={name}
              maxLength={24}
              placeholder="Guest"
              autoComplete="nickname"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}

        {error && (
          <p role="alert" className="join-error">
            {error}
          </p>
        )}

        <LoginWarning />

        <div className="btn-stack join-actions">
          <Button
            type="submit"
            label={submitting ? "Joining…" : "Join Game"}
            disabled={code.trim().length !== 6 || submitting}
          />
          <ButtonLink to="/play" label="Back" variant="secondary" />
        </div>
      </form>
    </section>
  );
}
