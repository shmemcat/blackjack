import { useEffect, useRef, useState } from "react";
import { useApp } from "../context/AppContext";
import { Icon } from "./Icon";

export function AudioPopover() {
  const {
    sfxVolume,
    sfxMuted,
    setSfxVolume,
    toggleSfxMuted,
    musicVolume,
    musicMuted,
    setMusicVolume,
    toggleMusicMuted,
  } = useApp();

  const [open, setOpen] = useState(false);
  const [bouncing, setBouncing] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const allMuted = sfxMuted && musicMuted;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const handleToggle = () => {
    setOpen((prev) => !prev);
    setBouncing(false);
    requestAnimationFrame(() => setBouncing(true));
  };

  return (
    <div className="audio-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="nav-icon-btn"
        aria-label="Sound and Lounge Jazz settings"
        aria-expanded={open}
        aria-controls="blackjack-audio-popover"
        onClick={handleToggle}
      >
        <span
          className="nav-icon-bounce"
          data-bouncing={bouncing ? "true" : "false"}
          onAnimationEnd={() => setBouncing(false)}
        >
          <Icon name={allMuted ? "music-slash" : "music-note"} size={19} />
        </span>
      </button>

      {open && (
        <div
          id="blackjack-audio-popover"
          className="audio-popover"
          role="group"
          aria-label="Audio mixer"
        >
          <div className="audio-popover-inner">
            <div className="volume-row">
              <button
                type="button"
                className="volume-toggle"
                aria-label={sfxMuted ? "Unmute sound effects" : "Mute sound effects"}
                aria-pressed={!sfxMuted}
                onClick={toggleSfxMuted}
              >
                <Icon name={sfxMuted ? "volume-slash" : "volume"} size={14} />
              </button>
              <input
                type="range"
                aria-label="Sound effects volume"
                min="0"
                max="1"
                step="0.01"
                value={sfxMuted ? 0 : sfxVolume}
                onChange={(e) => setSfxVolume(Number(e.target.value))}
              />
            </div>

            <div className="volume-row">
              <button
                type="button"
                className="volume-toggle"
                aria-label={musicMuted ? "Unmute Lounge Jazz" : "Mute Lounge Jazz"}
                aria-pressed={!musicMuted}
                onClick={toggleMusicMuted}
              >
                <Icon
                  name={musicMuted ? "music-slash" : "music-note"}
                  size={14}
                />
              </button>
              <input
                type="range"
                aria-label="Lounge Jazz volume"
                min="0"
                max="1"
                step="0.01"
                value={musicMuted ? 0 : musicVolume}
                onChange={(e) => setMusicVolume(Number(e.target.value))}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
