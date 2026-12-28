import { useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import {
  BlackjackApiError,
  joinOnlineLobby,
  type ServerRoomView,
} from "../lib/blackjackApi";
import { readStoredGuestName } from "../lib/lobbyStore";
import "../styles/lobby.css";

/**
 * Legacy `/game/lobby/:code` route: waiting lobbies have been replaced by
 * direct 6-seat drop-in online tables, so visiting a shared lobby link
 * immediately joins (or spectates) `/room/:code`.
 */
export function LobbyPage() {
  const { code = "" } = useParams<{ code: string }>();
  const upperCode = code.toUpperCase();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, authLoading, setWalletFromServer } = useApp();

  const navState =
    (location.state as { room?: ServerRoomView; guestName?: string } | null) ??
    null;

  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!upperCode) return;
    if (navState?.room && navState.room.code === upperCode) {
      navigate(`/room/${upperCode}`, {
        replace: true,
        state: { mode: "online", room: navState.room },
      });
      return;
    }
    if (authLoading) return;

    let active = true;
    setError("");

    async function dropIn() {
      try {
        const room = await joinOnlineLobby(
          upperCode,
          user
            ? undefined
            : navState?.guestName || readStoredGuestName() || undefined,
        );
        if (!active) return;
        setWalletFromServer(room.wallet);
        navigate(`/room/${room.code}`, {
          replace: true,
          state: { mode: "online", room },
        });
      } catch (err) {
        if (!active) return;
        if (err instanceof BlackjackApiError) {
          setError(err.message);
        } else {
          setError(
            err instanceof Error ? err.message : "Unable to join this table.",
          );
        }
      }
    }

    void dropIn();
    return () => {
      active = false;
    };
  }, [upperCode, user, authLoading, navState, navigate, retryCount, setWalletFromServer]);

  if (error) {
    return (
      <section className="page lobby-page">
        <PageTitle title="TABLE UNAVAILABLE" longTitle />
        <div className="page-body lobby-body">
          <p role="alert" className="lobby-error">
            {error}
          </p>
          <div className="btn-stack">
            <Button
              label="Try Again"
              onClick={() => setRetryCount((n) => n + 1)}
            />
            <ButtonLink to="/play" label="Back to Play" variant="secondary" />
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="page lobby-page">
      <PageTitle title="JOINING TABLE" longTitle />
      <div className="page-body lobby-body">
        <p className="lobby-status" role="status">
          Joining table {upperCode}…
        </p>
      </div>
    </section>
  );
}
