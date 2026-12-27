import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { Icon, ProfileIconSvg } from "../components/Icon";
import { LoginWarning } from "../components/LoginWarning";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import {
  BlackjackApiError,
  connectBlackjackSocket,
  fetchRoomState,
  invalidateBlackjackSession,
  joinOnlineLobby,
  sendRoomCommand,
  type ServerRoomView,
} from "../lib/blackjackApi";
import { readStoredGuestName } from "../lib/lobbyStore";
import { resumeOnWake } from "../lib/socketResume";
import { playTableSound } from "../lib/soundEffects";
import { TablePage } from "./TablePage";
import "../styles/lobby.css";

function LobbySharing({ code }: { code: string }) {
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
  const url = `${window.location.origin}${basePath}/game/lobby/${code}`;

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setError("");
    } catch {
      setError("Copy didn’t work. Select and copy the field instead.");
    }
  };

  return (
    <div className="lobby-info">
      {(
        [
          ["Code", code],
          ["URL", url],
        ] as const
      ).map(([label, value]) => (
        <div className="lobby-copy-row" key={label}>
          <label htmlFor={`bj-lobby-${label}`}>{label}</label>
          <input
            id={`bj-lobby-${label}`}
            value={value}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
          />
          <button
            type="button"
            className="lobby-copy-btn"
            aria-label={`Copy ${label}`}
            onClick={() => {
              void copy(value, label);
            }}
          >
            <Icon name={copied === label ? "check" : "copy"} size={15} />
          </button>
        </div>
      ))}
      <span className="sr-only" role="status">
        {copied ? `${copied} copied.` : ""}
      </span>
      {error && (
        <p role="alert" className="lobby-message">
          {error}
        </p>
      )}
    </div>
  );
}

export function LobbyPage() {
  const { code = "" } = useParams<{ code: string }>();
  const upperCode = code.toUpperCase();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, sfxVolume, sfxMuted, refreshAccount, refreshSavedGames } =
    useApp();

  const navState =
    (location.state as { room?: ServerRoomView; guestName?: string } | null) ??
    null;

  const [room, setRoom] = useState<ServerRoomView | null>(
    navState?.room && navState.room.code === upperCode ? navState.room : null,
  );
  const [loading, setLoading] = useState(!room);
  const [error, setError] = useState("");
  const [removedByHost, setRemovedByHost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preferBots, setPreferBots] = useState(false);
  const leavingRef = useRef(false);

  // Load or join the lobby on mount and when signed-in identity changes
  useEffect(() => {
    if (!upperCode) return;
    let active = true;
    leavingRef.current = false;

    async function loadOrJoin() {
      setLoading((prev) => prev && !room);
      setError("");
      setRemovedByHost(false);
      try {
        const fetched = await fetchRoomState(upperCode);
        if (active) setRoom(fetched);
      } catch (err) {
        if (!active) return;
        if (
          err instanceof BlackjackApiError &&
          err.code === "ACCOUNT_DELETED"
        ) {
          setError("This account has been deleted.");
          setRoom(null);
          return;
        }
        if (err instanceof BlackjackApiError && err.code === "NOT_SEATED") {
          if (err.reason === "removed_by_host") {
            setRemovedByHost(true);
            setError("The host removed you from this lobby.");
            setRoom(null);
            return;
          }
          try {
            const joined = await joinOnlineLobby(
              upperCode,
              user
                ? undefined
                : navState?.guestName || readStoredGuestName() || undefined,
            );
            if (active) {
              setRoom(joined);
              void refreshSavedGames();
            }
            return;
          } catch (joinErr) {
            if (active) {
              if (
                joinErr instanceof BlackjackApiError &&
                joinErr.reason === "removed_by_host"
              ) {
                setRemovedByHost(true);
                setError("The host removed you from this lobby.");
              } else {
                setError(
                  joinErr instanceof Error
                    ? joinErr.message
                    : "Unable to join this lobby.",
                );
              }
              setRoom(null);
            }
            return;
          }
        }
        setError(
          err instanceof Error ? err.message : "Could not load this lobby.",
        );
        setRoom(null);
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadOrJoin();
    return () => {
      active = false;
    };
  }, [upperCode, user?.id, navState?.guestName, refreshSavedGames]);

  // Live Socket.IO subscription with wake resilience & 3s HTTP polling fallback
  useEffect(() => {
    if (!upperCode || !room || room.status !== "lobby" || room.closed) return;
    let alive = true;
    let removed = false;
    let signedInRecoveryInFlight = false;
    let socketConnected = false;
    let socketLive = false;
    let reconnectTimer: number | undefined;
    let pollingInFlight = false;

    const acceptRoom = (incoming: ServerRoomView) => {
      if (!alive || removed || incoming.code !== upperCode) return;
      setRoom((prev) =>
        !prev || incoming.revision >= prev.revision ? incoming : prev,
      );
    };

    const handleRemoved = (reason?: string | null) => {
      if (!alive || removed) return;

      if (reason === "signed_in") {
        socketLive = false;
        socketConnected = false;
        if (reconnectTimer !== undefined) {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
        socket.disconnect();
        invalidateBlackjackSession();
        if (signedInRecoveryInFlight) return;
        signedInRecoveryInFlight = true;
        void (async () => {
          try {
            await refreshAccount();
          } catch {
            // Continue verifying room state even if account refresh fails
          }
          if (!alive || removed) {
            signedInRecoveryInFlight = false;
            return;
          }
          try {
            const fetched = await fetchRoomState(upperCode);
            if (!alive || removed) return;
            acceptRoom(fetched);
            if (fetched.status === "lobby" && !fetched.closed) {
              if (!socket.connected) {
                socket.connect();
              } else {
                joinRoom();
              }
            }
          } catch (err) {
            if (!alive || removed) return;
            if (
              err instanceof BlackjackApiError &&
              (err.code === "NOT_SEATED" || err.code === "ACCOUNT_DELETED")
            ) {
              handleRemoved(
                err.code === "ACCOUNT_DELETED"
                  ? "account_deleted"
                  : err.reason === "signed_in"
                    ? undefined
                    : err.reason,
              );
            } else {
              removed = true;
              setError(
                err instanceof Error
                  ? err.message
                  : "Could not refresh this lobby after signing in.",
              );
              setRoom(null);
              void refreshSavedGames();
            }
          } finally {
            signedInRecoveryInFlight = false;
          }
        })();
        return;
      }

      removed = true;
      socketLive = false;
      socketConnected = false;
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      socket.disconnect();

      if (reason === "left" && leavingRef.current) {
        return;
      }

      if (reason === "removed_by_host") {
        setRemovedByHost(true);
        setError("The host removed you from this lobby.");
      } else if (reason === "account_deleted") {
        setError("This account has been deleted.");
      } else if (reason === "left") {
        setError("You left this lobby.");
      } else {
        setError("You are no longer seated in this lobby.");
      }
      setRoom(null);
      void refreshSavedGames();
    };

    const pollLobby = async () => {
      if (!alive || removed || pollingInFlight) return;
      pollingInFlight = true;
      try {
        const fetched = await fetchRoomState(upperCode);
        acceptRoom(fetched);
      } catch (err) {
        if (!alive || removed || signedInRecoveryInFlight) return;
        if (
          err instanceof BlackjackApiError &&
          (err.code === "NOT_SEATED" || err.code === "ACCOUNT_DELETED")
        ) {
          handleRemoved(
            err.code === "ACCOUNT_DELETED" ? "account_deleted" : err.reason,
          );
        }
      } finally {
        pollingInFlight = false;
      }
    };

    const pollInterval = window.setInterval(() => {
      if (!socketLive && !removed && !signedInRecoveryInFlight) {
        void pollLobby();
      }
    }, 3000);

    const socket = connectBlackjackSocket({
      onAuthError: () => {
        socketLive = false;
      },
    });

    const joinRoom = () => {
      if (!alive || removed) return;
      socket.emit(
        "blackjack:join",
        { code: upperCode },
        (ack?: {
          room?: ServerRoomView;
          error?: string;
          code?: string;
          reason?: string;
        }) => {
          if (!alive || removed || signedInRecoveryInFlight) return;
          if (ack?.room) {
            socketLive = true;
            acceptRoom(ack.room);
          } else if (
            ack?.code === "NOT_SEATED" ||
            ack?.code === "ACCOUNT_DELETED"
          ) {
            handleRemoved(
              ack.code === "ACCOUNT_DELETED" ? "account_deleted" : ack.reason,
            );
          } else {
            socketLive = false;
          }
        },
      );
    };

    socket.on("connect", () => {
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      socketConnected = true;
      joinRoom();
    });
    socket.on("disconnect", () => {
      socketConnected = false;
      socketLive = false;
    });
    socket.on("connect_error", () => {
      socketConnected = false;
      socketLive = false;
      if (
        alive &&
        !removed &&
        !signedInRecoveryInFlight &&
        !socket.active &&
        reconnectTimer === undefined
      ) {
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = undefined;
          if (alive && !removed && !signedInRecoveryInFlight) socket.connect();
        }, 2000);
      }
    });
    socket.on("blackjack:state", acceptRoom);
    socket.on(
      "blackjack:removed",
      (info?: { code?: string; reason?: string }) => {
        if (!info?.code || info.code === upperCode) {
          handleRemoved(info?.reason);
        }
      },
    );

    if (socket.connected) {
      socketConnected = true;
      joinRoom();
    }

    const stopWake = resumeOnWake(
      () => {
        if (!alive || removed || signedInRecoveryInFlight) return;
        socketLive = false;
        socket.disconnect();
        socket.connect();
        void pollLobby();
      },
      () => {
        if (!alive || removed || signedInRecoveryInFlight) return;
        if (socketConnected && socket.connected) joinRoom();
        else socket.connect();
        void pollLobby();
      },
    );

    return () => {
      alive = false;
      socketConnected = false;
      socketLive = false;
      window.clearInterval(pollInterval);
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      stopWake();
      socket.emit("blackjack:leave", { code: upperCode });
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [upperCode, room?.status, room?.closed, refreshAccount, refreshSavedGames]);

  // Play join chime when a new human player joins this lobby
  const humanCount = room ? room.seats.filter((s) => !s.isBot).length : 0;
  const previousPlayers = useRef<{ code: string; count: number } | null>(null);
  useEffect(() => {
    const activeCode =
      room && room.status === "lobby" && !room.closed ? room.code : null;
    const prev = previousPlayers.current;
    previousPlayers.current = activeCode
      ? { code: activeCode, count: humanCount }
      : null;
    if (activeCode && prev?.code === activeCode && humanCount > prev.count) {
      playTableSound("join", sfxVolume, sfxMuted);
    }
  }, [room, humanCount, sfxVolume, sfxMuted]);

  // Transition directly into the live server-backed table once host starts
  if (room && room.status === "playing" && !room.closed) {
    return <TablePage serverRoom={room} />;
  }

  if (loading) {
    return (
      <section className="page lobby-page">
        <PageTitle title="GAME LOBBY" longTitle />
        <div className="page-body lobby-body">
          <p role="status" className="lobby-message">
            Loading lobby <strong>{upperCode}</strong>…
          </p>
        </div>
      </section>
    );
  }

  if (!room) {
    return (
      <section className="page lobby-page">
        <PageTitle
          title={removedByHost ? "REMOVED FROM LOBBY" : "GAME LOBBY"}
          longTitle
        />
        <div className="page-body lobby-body">
          <p role="alert" className="lobby-message">
            {removedByHost
              ? "The host removed you from this lobby."
              : error || (
                  <>
                    We couldn&apos;t find lobby{" "}
                    <strong>{upperCode || "—"}</strong>. Check the code or
                    create a new table.
                  </>
                )}
          </p>
          <div className="btn-stack">
            <ButtonLink to="/game/create" label="Create Game" />
            <ButtonLink to="/play" label="Back to Play" variant="secondary" />
          </div>
        </div>
      </section>
    );
  }

  const isHost = room.isHost;
  const fillBots = room.seats.length < 2 || preferBots;
  const missing = room.capacity - room.seats.length;
  const canStart = isHost && (room.seats.length >= 2 || fillBots) && !busy;

  async function handleLeave(closeAll: boolean) {
    if (!room || busy) return;
    setBusy(true);
    setError("");
    if (!closeAll) {
      leavingRef.current = true;
    }
    try {
      await sendRoomCommand(room.code, {
        action: closeAll ? "close" : "leave",
        revision: room.revision,
        actionToken: room.actionTokens[closeAll ? "close" : "leave"],
      });
      await refreshSavedGames();
      navigate("/play");
    } catch (err) {
      if (
        !closeAll &&
        err instanceof BlackjackApiError &&
        err.code === "NOT_SEATED" &&
        err.reason === "left"
      ) {
        await refreshSavedGames();
        navigate("/play");
        return;
      }
      leavingRef.current = false;
      if (
        err instanceof BlackjackApiError &&
        (err.code === "NOT_SEATED" || err.code === "ACCOUNT_DELETED")
      ) {
        if (
          err.code === "ACCOUNT_DELETED" ||
          err.reason === "account_deleted"
        ) {
          setError("This account has been deleted.");
        } else if (err.reason === "removed_by_host") {
          setRemovedByHost(true);
          setError("The host removed you from this lobby.");
        } else {
          setError("You are no longer seated in this lobby.");
        }
        setRoom(null);
        void refreshSavedGames();
        return;
      }
      setError(
        err instanceof Error ? err.message : "Could not update the lobby.",
      );
      setBusy(false);
    }
  }

  async function handleRemovePlayer(seatId: string) {
    if (!room || !isHost || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await sendRoomCommand(room.code, {
        action: "remove_player",
        seatId,
        revision: room.revision,
        ...(room.actionTokens.remove_player
          ? { actionToken: room.actionTokens.remove_player }
          : {}),
      });
      setRoom(updated);
    } catch (err) {
      if (err instanceof BlackjackApiError && err.state) {
        setRoom(err.state);
      }
      setError(
        err instanceof Error ? err.message : "Could not remove that player.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleStart() {
    if (!room || !canStart) return;
    setBusy(true);
    setError("");
    try {
      const started = await sendRoomCommand(room.code, {
        action: "start",
        fillBots,
        revision: room.revision,
        actionToken: room.actionTokens.start,
      });
      setRoom(started);
      void refreshSavedGames();
    } catch (err) {
      if (err instanceof BlackjackApiError && err.state) {
        setRoom(err.state);
      }
      setError(
        err instanceof Error ? err.message : "Could not start the table.",
      );
      setBusy(false);
    }
  }

  return (
    <section className="page lobby-page">
      <PageTitle
        title={room.closed ? "LOBBY CLOSED" : "GAME LOBBY"}
        longTitle
      />

      <div className="page-body lobby-body">
        {room.closed ? (
          <div className="btn-stack">
            <p role="status" className="lobby-message">
              {room.closedReason === "empty"
                ? "Everyone left this lobby. It has closed."
                : "The host closed this lobby."}
            </p>
            <ButtonLink to="/play" label="Back to Play" />
            <ButtonLink to="/" label="Home" variant="secondary" />
          </div>
        ) : (
          <div className="lobby-wrap">
            <LobbySharing code={room.code} />

            <ol
              className="lobby-seats"
              data-seats={room.capacity}
              aria-label="Players in lobby"
            >
              {Array.from({ length: room.capacity }, (_, i) => {
                const player = room.seats[i];
                const mine = i === room.mySeatIndex;
                const canRemove = Boolean(
                  isHost && player && !mine && !player.isBot && i !== 0,
                );
                return (
                  <li
                    key={i}
                    className="lobby-seat"
                    data-empty={!player}
                    data-mine={mine}
                    aria-label={`Seat ${i + 1}: ${player?.displayName || "Open seat"}${
                      mine ? " (you)" : ""
                    }`}
                  >
                    <span className="lobby-seat-icon">
                      {player?.isBot ? (
                        <Icon name="robot" size={20} />
                      ) : (
                        <ProfileIconSvg
                          iconKey={player?.iconKey || "user"}
                          size={20}
                        />
                      )}
                    </span>
                    <span className="lobby-seat-name" title={player?.displayName}>
                      {player?.displayName || "Open seat"}
                    </span>
                    <small className="lobby-seat-status">
                      {player ? (
                        <>
                          {i === 0 ? (
                            <>
                              <Icon name="crown-solid" size={11} /> Host
                              {mine ? " · You" : ""}
                            </>
                          ) : mine ? (
                            "You"
                          ) : player.connected ? (
                            "Here"
                          ) : (
                            "Joining…"
                          )}
                        </>
                      ) : (
                        "Waiting…"
                      )}
                    </small>
                    {canRemove && player && (
                      <button
                        type="button"
                        className="lobby-seat-remove"
                        aria-label={`Remove ${player.displayName} from lobby`}
                        disabled={busy}
                        onClick={() => {
                          void handleRemovePlayer(player.id);
                        }}
                      >
                        Remove
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>

            {error && (
              <p role="alert" className="lobby-message">
                {error}
              </p>
            )}

            <div className="lobby-start">
              {isHost ? (
                <>
                  {missing > 0 && (
                    <fieldset className="lobby-options">
                      <legend>Empty seats</legend>
                      <div>
                        <label>
                          <input
                            type="radio"
                            name="emptySeats"
                            checked={!fillBots}
                            disabled={room.seats.length < 2}
                            onChange={() => setPreferBots(false)}
                          />
                          Just {room.seats.length}{" "}
                          {room.seats.length === 1 ? "player" : "players"}
                        </label>
                        <label>
                          <input
                            type="radio"
                            name="emptySeats"
                            checked={fillBots}
                            onChange={() => setPreferBots(true)}
                          />
                          Fill with bots
                        </label>
                      </div>
                    </fieldset>
                  )}

                  <Button
                    label={busy ? "Starting…" : "Start Game"}
                    disabled={!canStart}
                    onClick={() => {
                      void handleStart();
                    }}
                  />
                </>
              ) : (
                <p role="status" className="lobby-message">
                  Waiting for the host to start…
                </p>
              )}
            </div>

            <LoginWarning />

            <div className="lobby-actions" data-host={isHost}>
              <Button
                label="Leave Lobby"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  void handleLeave(false);
                }}
              />
              {isHost && (
                <Button
                  label="Close Lobby"
                  disabled={busy}
                  onClick={() => {
                    void handleLeave(true);
                  }}
                />
              )}
              <div className="lobby-home">
                <ButtonLink to="/" label="Home" variant="secondary" />
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
