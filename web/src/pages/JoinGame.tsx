import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { LoginWarning } from "../components/LoginWarning";
import { PageTitle } from "../components/PageTitle";
import "../styles/play.css";

const SAMPLE_ROOM = {
  code: "VELVET",
  seats: "4/6 seats",
  rules: "6-Deck H17",
};

export function JoinGame() {
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  function sanitizeCode(raw: string) {
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = sanitizeCode(code);
    if (cleaned.length < 4) {
      setError("Enter a 6-letter room code, or select the open sample table below.");
      return;
    }
    setError(null);
    navigate(`/room/${cleaned}`);
  }

  function handleJoinSample() {
    setCode(SAMPLE_ROOM.code);
    setError(null);
    navigate(`/room/${SAMPLE_ROOM.code}`);
  }

  return (
    <section className="page join-page">
      <PageTitle title="JOIN GAME" longTitle />

      <div className="page-body">
        <div className="join-card">
          <form className="join-form" onSubmit={handleSubmit} noValidate>
            <label htmlFor="room-code-input" className="join-label">
              Room Code
            </label>

            <input
              id="room-code-input"
              type="text"
              className="join-code-input"
              value={code}
              onChange={(e) => {
                setCode(sanitizeCode(e.target.value));
                if (error) setError(null);
              }}
              placeholder="VELVET"
              maxLength={6}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-describedby={error ? "join-code-error" : undefined}
            />

            {error && (
              <p id="join-code-error" className="join-error" role="alert">
                {error}
              </p>
            )}

            <Button type="submit" label="Join Table" fullWidth />
          </form>

          <div className="join-divider" aria-hidden="true">
            <span>Open Sample Table</span>
          </div>

          <button
            type="button"
            className="join-sample-room"
            onClick={handleJoinSample}
          >
            <span className="join-sample-room-main">
              <span className="join-sample-code">
                <Icon name="crown-solid" size={14} />
                {SAMPLE_ROOM.code}
              </span>
              <span className="join-sample-meta">
                {SAMPLE_ROOM.seats} · {SAMPLE_ROOM.rules}
              </span>
            </span>

            <span className="join-sample-cta">
              Fill &amp; Join
              <Icon name="play" size={11} />
            </span>
          </button>
        </div>

        <LoginWarning />

        <div className="join-footer">
          <ButtonLink to="/play" label="Back" variant="secondary" />
        </div>
      </div>
    </section>
  );
}
