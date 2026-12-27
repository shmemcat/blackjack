import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { CardBackArt } from "../components/CardBackArt";
import { Icon } from "../components/Icon";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import {
  CARD_BACKS,
  type CardBackId,
  type UserOptions,
} from "../lib/mockData";
import {
  createTurnSoundPlayer,
  normalizeTurnSound,
  TURN_SOUNDS,
  type TurnSoundName,
} from "../lib/turnSound";
import "../styles/options.css";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function getSystemReducedMotion(): boolean {
  return window.matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false;
}

function subscribeSystemReducedMotion(listener: () => void) {
  const media = window.matchMedia?.(REDUCED_MOTION_QUERY);
  if (!media) return () => {};
  if (media.addEventListener) {
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }
  media.addListener?.(listener);
  return () => media.removeListener?.(listener);
}

function CardBackLibrary({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialogRef.current;
    if (!element) return;
    const previous = document.activeElement as HTMLElement | null;
    if (!element.open) {
      element.showModal();
    }
    element
      .querySelector<HTMLInputElement>("input:checked:not(:disabled)")
      ?.focus();
    return () => {
      if (element.open) element.close();
      previous?.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="opt-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const bounds = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < bounds.left ||
            event.clientX > bounds.right ||
            event.clientY < bounds.top ||
            event.clientY > bounds.bottom
          ) {
            onClose();
          }
        }
      }}
    >
      <h2 id={titleId}>Choose a Card Back</h2>
      {children}
      <div className="opt-dialog-actions">
        <Button label="Close" onClick={onClose} />
      </div>
    </dialog>
  );
}

export function Options() {
  const { user, options, updateOptions } = useApp();
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [player] = useState(createTurnSoundPlayer);
  const [previewError, setPreviewError] = useState("");
  const systemReduced = useSyncExternalStore(
    subscribeSystemReducedMotion,
    getSystemReducedMotion,
  );

  useEffect(() => () => player.stop(), [player]);
  useEffect(() => {
    if (!options.turnSoundEnabled) player.stop();
  }, [options.turnSoundEnabled, player]);

  const cardBackGroupId = useId();
  const displayHeadingId = useId();
  const displayGroupId = useId();
  const totalHeadingId = useId();
  const totalGroupId = useId();
  const practiceChartHeadingId = useId();
  const practiceChartGroupId = useId();
  const volumeId = useId();
  const motionHeadingId = useId();
  const motionDescId = useId();
  const motionGroupId = useId();

  const currentBack =
    CARD_BACKS.find((b) => b.id === options.cardBack) ?? CARD_BACKS[0];

  const otherBacks = useMemo<readonly [CardBackId, CardBackId]>(() => {
    const alternatives = CARD_BACKS.filter((b) => b.id !== currentBack.id).map(
      (b) => b.id,
    );
    return [alternatives[0] ?? currentBack.id, alternatives[1] ?? currentBack.id];
  }, [currentBack.id]);

  const cardBackDisplayChoices: readonly {
    id: UserOptions["cardBackDisplay"];
    title: ReactNode;
    description: string;
    backs: readonly [CardBackId, CardBackId, CardBackId];
  }[] = [
    {
      id: "mine",
      title: "One design everywhere",
      description: "Use your card back throughout the site.",
      backs: [currentBack.id, currentBack.id, currentBack.id],
    },
    {
      id: "host",
      title: (
        <span>
          Table host’s <br />
          design
        </span>
      ),
      description: "Show the card back chosen by the table host.",
      backs: [currentBack.id, otherBacks[0], otherBacks[1]],
    },
  ];

  const showHandTotal = options.showHandTotal ?? true;
  const showPracticeStrategyChart = options.showPracticeStrategyChart ?? false;
  const { sound: turnSoundChoice, volume: turnSoundVolume } =
    normalizeTurnSound({
      sound: options.turnSoundChoice,
      volume: options.turnSoundVolume,
    });
  const volumePct = Math.round(turnSoundVolume * 100);

  const previewTurnSound = () => {
    if (!options.turnSoundEnabled) return;
    setPreviewError("");
    player.play(turnSoundChoice, turnSoundVolume, undefined, () =>
      setPreviewError("Unable to preview this sound. Please try again."),
    );
  };

  return (
    <section className="page">
      <PageTitle title="OPTIONS" />

      <div className="opt-body">
        {!user && (
          <p className="opt-guest-note">
            Preferences are saved locally in preview mode.{" "}
            <Link className="link" to="/user">
              Sign in
            </Link>{" "}
            to view your account dashboard.
          </p>
        )}

        {/* 1. Card Back */}
        <section className="opt-section" aria-label="Card back">
          <h2>Card Back</h2>
          <div className="opt-cardback-compact">
            <span className="opt-cardback-preview" aria-hidden="true">
              <CardBackArt design={currentBack.id} />
            </span>
            <div className="opt-cardback-details">
              <h3>{currentBack.name}</h3>
              <Button
                label="Change design"
                onClick={() => setLibraryOpen(true)}
              />
            </div>
          </div>

          {libraryOpen && (
            <CardBackLibrary onClose={() => setLibraryOpen(false)}>
              <fieldset className="opt-cardback-choices">
                <legend className="opt-sr-only">Card back design</legend>
                {CARD_BACKS.map((back) => {
                  const selected = currentBack.id === back.id;
                  return (
                    <label
                      key={back.id}
                      className="opt-cardback-choice"
                      data-selected={selected}
                    >
                      <input
                        type="radio"
                        name={cardBackGroupId}
                        value={back.id}
                        checked={selected}
                        onChange={(event) => {
                          const input = event.currentTarget;
                          updateOptions({ cardBack: back.id });
                          if (input.isConnected) input.focus();
                        }}
                      />
                      <span className="opt-cardback-thumb" aria-hidden="true">
                        <CardBackArt design={back.id} />
                      </span>
                      <span className="opt-cardback-choice-name">
                        {back.name}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            </CardBackLibrary>
          )}
        </section>

        {/* 2. Card Back Display */}
        <section className="opt-section" aria-labelledby={displayHeadingId}>
          <h2 id={displayHeadingId}>Card Back Display</h2>
          <fieldset
            className="opt-tile-choices"
            aria-label="How to display card backs"
          >
            {cardBackDisplayChoices.map((choice) => {
              const selected = options.cardBackDisplay === choice.id;
              return (
                <label
                  key={choice.id}
                  className="opt-tile-choice"
                  data-selected={selected}
                >
                  <input
                    type="radio"
                    name={displayGroupId}
                    value={choice.id}
                    checked={selected}
                    aria-labelledby={`${displayGroupId}-${choice.id}-title`}
                    aria-describedby={`${displayGroupId}-${choice.id}-desc`}
                    onChange={() =>
                      updateOptions({ cardBackDisplay: choice.id })
                    }
                  />
                  <span
                    className="opt-tile-title"
                    id={`${displayGroupId}-${choice.id}-title`}
                  >
                    {choice.title}
                  </span>
                  <span className="opt-mini-backs" aria-hidden="true">
                    {choice.backs.map((backId, index) => (
                      <span className="opt-mini-card" key={index}>
                        <CardBackArt design={backId} />
                      </span>
                    ))}
                  </span>
                  <span
                    className="opt-tile-desc"
                    id={`${displayGroupId}-${choice.id}-desc`}
                  >
                    {choice.description}
                  </span>
                </label>
              );
            })}
          </fieldset>
        </section>

        {/* 3. Hand Total (Show / Hide cards-in-play total) */}
        <section className="opt-section" aria-labelledby={totalHeadingId}>
          <h2 id={totalHeadingId}>Hand Total</h2>
          <fieldset
            className="opt-tile-choices"
            aria-label="Show or hide hand total"
          >
            <label className="opt-tile-choice" data-selected={showHandTotal}>
              <input
                type="radio"
                name={totalGroupId}
                value="show"
                checked={showHandTotal}
                aria-labelledby={`${totalGroupId}-show-title`}
                aria-describedby={`${totalGroupId}-show-desc`}
                onChange={() => updateOptions({ showHandTotal: true })}
              />
              <span
                className="opt-tile-title"
                id={`${totalGroupId}-show-title`}
              >
                Show hand total
              </span>
              <span className="opt-total-preview" aria-hidden="true">
                Soft 18
              </span>
              <span className="opt-tile-desc" id={`${totalGroupId}-show-desc`}>
                Display the running total of your cards in play.
              </span>
            </label>

            <label className="opt-tile-choice" data-selected={!showHandTotal}>
              <input
                type="radio"
                name={totalGroupId}
                value="hide"
                checked={!showHandTotal}
                aria-labelledby={`${totalGroupId}-hide-title`}
                aria-describedby={`${totalGroupId}-hide-desc`}
                onChange={() => updateOptions({ showHandTotal: false })}
              />
              <span
                className="opt-tile-title"
                id={`${totalGroupId}-hide-title`}
              >
                Hide hand total
              </span>
              <span
                className="opt-total-preview opt-total-preview-hidden"
                aria-hidden="true"
              >
                Hidden
              </span>
              <span className="opt-tile-desc" id={`${totalGroupId}-hide-desc`}>
                Practice counting your cards in play without a live total.
              </span>
            </label>
          </fieldset>
        </section>

        {/* 4. Practice Strategy Chart (Show / Hide basic strategy button in Strategy Practice) */}
        <section
          className="opt-section"
          aria-labelledby={practiceChartHeadingId}
        >
          <h2 id={practiceChartHeadingId}>Practice Strategy Chart</h2>
          <fieldset
            className="opt-tile-choices"
            aria-label="Show or hide strategy chart button during Strategy Practice"
          >
            <label
              className="opt-tile-choice"
              data-selected={!showPracticeStrategyChart}
            >
              <input
                type="radio"
                name={practiceChartGroupId}
                value="hide"
                checked={!showPracticeStrategyChart}
                aria-labelledby={`${practiceChartGroupId}-hide-title`}
                aria-describedby={`${practiceChartGroupId}-hide-desc`}
                onChange={() =>
                  updateOptions({ showPracticeStrategyChart: false })
                }
              />
              <span
                className="opt-tile-title opt-tile-title-stacked"
                id={`${practiceChartGroupId}-hide-title`}
              >
                <span>Hide chart</span>
                <span className="opt-tile-sublabel">(Default)</span>
              </span>
              <span className="opt-strategy-preview" aria-hidden="true">
                <span className="opt-mini-icon-btn opt-mini-icon-btn-hidden">
                  <span className="opt-mini-hidden-dash" />
                </span>
                <span className="opt-mini-icon-btn">
                  <Icon name="bars" size={13} />
                </span>
              </span>
              <span
                className="opt-tile-desc"
                id={`${practiceChartGroupId}-hide-desc`}
              >
                Test your memory without the chart button during practice.
              </span>
            </label>

            <label
              className="opt-tile-choice"
              data-selected={showPracticeStrategyChart}
            >
              <input
                type="radio"
                name={practiceChartGroupId}
                value="show"
                checked={showPracticeStrategyChart}
                aria-labelledby={`${practiceChartGroupId}-show-title`}
                aria-describedby={`${practiceChartGroupId}-show-desc`}
                onChange={() =>
                  updateOptions({ showPracticeStrategyChart: true })
                }
              />
              <span
                className="opt-tile-title opt-tile-title-stacked"
                id={`${practiceChartGroupId}-show-title`}
              >
                <span>Show chart</span>
                <span className="opt-tile-sublabel opt-tile-sublabel-spacer" aria-hidden="true">
                  &nbsp;
                </span>
              </span>
              <span className="opt-strategy-preview" aria-hidden="true">
                <span className="opt-mini-icon-btn opt-mini-icon-btn-accent">
                  <Icon name="receipt" size={12} />
                </span>
                <span className="opt-mini-icon-btn">
                  <Icon name="bars" size={13} />
                </span>
              </span>
              <span
                className="opt-tile-desc"
                id={`${practiceChartGroupId}-show-desc`}
              >
                Keep the basic strategy button next to the menu in practice.
              </span>
            </label>
          </fieldset>
        </section>

        {/* 5. Turn Indicator */}
        <section className="opt-section" aria-label="Turn indicator">
          <h2>Turn Indicator</h2>
          <label className="opt-turn-toggle">
            <input
              type="checkbox"
              checked={options.turnSoundEnabled}
              onChange={(event) => {
                player.stop();
                setPreviewError("");
                updateOptions({ turnSoundEnabled: event.target.checked });
              }}
            />
            <span>Play a sound when it’s my turn</span>
          </label>

          {options.turnSoundEnabled && (
            <div className="opt-turn-controls">
              <div className="opt-turn-selector-row">
                <div className="opt-select-wrap">
                  <select
                    aria-label="Turn indicator sound"
                    value={turnSoundChoice}
                    onChange={(event) => {
                      const nextSound = event.target.value as TurnSoundName;
                      player.stop();
                      setPreviewError("");
                      updateOptions({
                        turnSoundChoice:
                          nextSound as UserOptions["turnSoundChoice"],
                      });
                    }}
                  >
                    {TURN_SOUNDS.map((sound) => (
                      <option key={sound.value} value={sound.value}>
                        {sound.label}
                      </option>
                    ))}
                  </select>
                  <Icon
                    name="chevron-down"
                    size={12}
                    className="opt-select-chevron"
                  />
                </div>

                <Button
                  className="opt-preview-btn"
                  aria-label="Preview sound"
                  onClick={previewTurnSound}
                >
                  <Icon
                    name="play"
                    size={12}
                    className="opt-preview-icon"
                  />
                  <span className="btn-label">Preview</span>
                </Button>
              </div>

              <div className="opt-turn-volume">
                <div className="opt-turn-volume-heading">
                  <label htmlFor={volumeId}>Turn sound volume</label>
                  <output htmlFor={volumeId}>{volumePct}%</output>
                </div>
                <input
                  id={volumeId}
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  className="opt-volume-slider"
                  style={{ "--vol-pct": `${volumePct}%` } as CSSProperties}
                  value={volumePct}
                  onChange={(event) => {
                    const level = Number(event.target.value) / 100;
                    player.setVolume(level);
                    updateOptions({ turnSoundVolume: level });
                  }}
                />
              </div>
            </div>
          )}

          {previewError && (
            <p className="opt-turn-error" role="alert">
              {previewError}
            </p>
          )}
        </section>

        {/* 5. Animations (only shown when device requests reduced motion) */}
        {systemReduced && (
          <section
            className="opt-section animation-option"
            aria-labelledby={motionHeadingId}
          >
            <h2 id={motionHeadingId}>Animations</h2>
            <p id={motionDescId} className="animation-option-hint">
              Your device has requested reduced motion. Choose whether to show
              animations in this game.
            </p>
            <div
              className="animation-option-choices"
              role="radiogroup"
              aria-labelledby={motionHeadingId}
              aria-describedby={motionDescId}
            >
              <label>
                <input
                  type="radio"
                  name={motionGroupId}
                  value="system"
                  checked={!options.motionOverride}
                  onChange={() => updateOptions({ motionOverride: false })}
                />
                <span>Keep animations disabled (default)</span>
              </label>

              <label>
                <input
                  type="radio"
                  name={motionGroupId}
                  value="override"
                  checked={options.motionOverride}
                  onChange={() => updateOptions({ motionOverride: true })}
                />
                <span>Show website animations</span>
              </label>
            </div>
          </section>
        )}

        {/* 6. Footer Stack */}
        <div className="btn-stack opt-footer">
          <ButtonLink to="/user" label="Back" />
          <ButtonLink to="/" label="Home" />
        </div>
      </div>
    </section>
  );
}
