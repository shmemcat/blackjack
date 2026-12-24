import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button, ButtonLink } from "../components/Buttons";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import { AchievementIconSvg } from "../lib/achievementIconData";
import {
  ACCOUNT_STATS,
  ACHIEVEMENTS,
  DEFAULT_DEMO_USER,
  type AchievementItem,
} from "../lib/mockData";
import "../styles/account.css";

const CARDS_ORIGIN = import.meta.env.DEV
  ? "http://localhost:3000"
  : "https://cards.shmem.dev";

interface PresetTabMeta {
  key: string;
  label: string;
  mobileLabel: string;
}

const PRESET_TABS: readonly PresetTabMeta[] = [
  { key: "Solo", label: "Solo", mobileLabel: "Solo" },
  { key: "Online", label: "Online", mobileLabel: "Online" },
  { key: "Practice", label: "Strategy Practice", mobileLabel: "Practice" },
];

function BadgeSparkle() {
  return (
    <span className="achievement-sparkle" aria-hidden="true">
      <svg viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M93.781 51.578C95 50.969 96 49.359 96 48c0-1.375-1-2.969-2.219-3.578 0 0-22.868-1.514-31.781-10.422-8.915-8.91-10.438-31.781-10.438-31.781C50.969 1 49.375 0 48 0s-2.969 1-3.594 2.219c0 0-1.5 22.87-10.406 31.781-8.908 8.913-31.781 10.422-31.781 10.422C1 45.031 0 46.625 0 48c0 1.359 1 2.969 2.219 3.578 0 0 22.873 1.51 31.781 10.422 8.906 8.911 10.406 31.781 10.406 31.781C45.031 95 46.625 96 48 96s2.969-1 3.562-2.219c0 0 1.523-22.871 10.438-31.781 8.913-8.908 31.781-10.422 31.781-10.422Z"
          fill="#ffffff"
        />
      </svg>
    </span>
  );
}

function AchievementBadge({
  achievement,
  open,
  onOpenChange,
}: {
  achievement: AchievementItem;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const tooltipId = useId();
  const hidden = Boolean(achievement.secret && !achievement.unlocked);
  const displayName = hidden ? "????" : achievement.name;
  const displayDesc = hidden
    ? "This is a secret achievement"
    : achievement.description;
  const iconTier =
    achievement.unlocked && !achievement.secret ? achievement.tier : undefined;
  const tierLabel =
    !hidden && achievement.tier
      ? achievement.tier.charAt(0).toUpperCase() + achievement.tier.slice(1)
      : null;
  const flavorCopy = !hidden
    ? (achievement.flavorText ?? achievement.flavor)
    : undefined;
  const progressText =
    !hidden && achievement.progress
      ? typeof achievement.progress === "string"
        ? achievement.progress
        : `${achievement.progress.current} / ${achievement.progress.target}`
      : undefined;
  const status = achievement.unlocked
    ? `Unlocked${achievement.tier ? ` · ${achievement.tier}` : ""}`
    : "Locked";

  return (
    <div
      className="achievement-item"
      role="listitem"
      onMouseEnter={() => onOpenChange(true)}
      onMouseLeave={() => onOpenChange(false)}
    >
      <button
        type="button"
        className={`achievement-badge ${
          achievement.unlocked ? "earned" : "locked"
        }${iconTier ? ` ${iconTier}` : ""}`}
        aria-label={
          hidden ? "Secret achievement: Locked" : `${displayName}: ${status}`
        }
        aria-describedby={open ? tooltipId : undefined}
        onFocus={() => onOpenChange(true)}
        onBlur={() => onOpenChange(false)}
        onClick={(e) => {
          e.stopPropagation();
          onOpenChange(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onOpenChange(false);
        }}
      >
        {achievement.unlocked && (
          <>
            <span className="achievement-badge-shine" aria-hidden="true" />
            <BadgeSparkle />
          </>
        )}
        <AchievementIconSvg
          name={hidden ? "question" : achievement.icon}
          size={18}
          className="achievement-badge-icon"
        />
      </button>

      <span
        className={`achievement-label${achievement.unlocked ? "" : " locked"}`}
      >
        {displayName}
      </span>

      {open && (
        <div className="achievement-tooltip" id={tooltipId} role="tooltip">
          {tierLabel && (
            <span
              className={`achievement-tooltip-tier tier-${achievement.tier}`}
            >
              {tierLabel}
            </span>
          )}
          <strong className="achievement-tooltip-name">{displayName}</strong>
          <span className="achievement-tooltip-desc">{displayDesc}</span>
          {flavorCopy && (
            <span className="achievement-tooltip-flavor">{flavorCopy}</span>
          )}
          {!hidden && achievement.unlocked && achievement.unlockedDate && (
            <small className="achievement-tooltip-meta">
              {achievement.unlockedDate}
            </small>
          )}
          {progressText && (
            <small className="achievement-tooltip-meta">{progressText}</small>
          )}
        </div>
      )}
    </div>
  );
}

function DeleteAccountModal({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [confirmStep, setConfirmStep] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (confirmStep) {
      passwordRef.current?.focus();
    }
  }, [confirmStep]);

  const handleConfirmSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError("Please enter your password.");
      passwordRef.current?.focus();
      return;
    }
    setError("");
    onConfirm();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-account-title"
      aria-describedby="delete-account-description"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card delete-account-modal">
        <h2 id="delete-account-title">
          {confirmStep ? "Confirm Deletion" : "Delete Account"}
        </h2>
        <p id="delete-account-description" className="delete-account-message">
          {confirmStep
            ? "Enter your password to permanently delete your shared Cards account across Blackjack, Hearts, Euchre, Golf, and Hand & Foot."
            : "Are you sure? This will delete your shared account and its saved user data across Cards, Blackjack, Hearts, Euchre, Golf, and Hand & Foot. This cannot be undone."}
        </p>

        {confirmStep && (
          <form
            className="delete-account-form"
            aria-label="Confirm deletion"
            noValidate
            onSubmit={handleConfirmSubmit}
          >
            <label className="sr-only" htmlFor="delete-account-password">
              Password
            </label>
            <input
              ref={passwordRef}
              id="delete-account-password"
              name="password"
              type="password"
              autoComplete="current-password"
              placeholder="Password"
              required
              maxLength={1024}
              value={password}
              aria-invalid={!!error}
              aria-describedby={error ? "delete-account-error" : undefined}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError("");
              }}
            />
            {error && (
              <p
                id="delete-account-error"
                role="alert"
                className="account-error"
              >
                {error}
              </p>
            )}
            <Button type="submit" label="Delete" variant="danger" />
          </form>
        )}

        <div className="btn-stack delete-account-buttons">
          {!confirmStep && (
            <Button
              label="Yes"
              variant="danger"
              onClick={() => setConfirmStep(true)}
            />
          )}
          <Button
            label={confirmStep ? "Nevermind" : "No"}
            onClick={onClose}
          />
        </div>
      </div>
    </div>
  );
}

export function User() {
  const { user, signIn, signOut, pushToast } = useApp();

  const [usernameInput, setUsernameInput] = useState(DEFAULT_DEMO_USER.name);
  const [passwordInput, setPasswordInput] = useState("••••••••••••");
  const [fieldError, setFieldError] = useState<{
    field: "username" | "password";
    message: string;
  } | null>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const [statsScope, setStatsScope] = useState<"all_time" | "separate">(
    "all_time",
  );
  const [selectedPreset, setSelectedPreset] = useState<string>(
    PRESET_TABS[0].key,
  );
  const [openAchievementId, setOpenAchievementId] = useState<string | null>(
    null,
  );
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);

  useEffect(() => {
    if (!openAchievementId) return;
    const onPointerDown = () => setOpenAchievementId(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenAchievementId(null);
    };
    document.addEventListener("click", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openAchievementId]);

  const handleSignInSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!usernameInput.trim()) {
      setFieldError({
        field: "username",
        message: "Please enter your username or email.",
      });
      usernameRef.current?.focus();
      return;
    }
    if (!passwordInput) {
      setFieldError({
        field: "password",
        message: "Please enter your password.",
      });
      passwordRef.current?.focus();
      return;
    }
    setFieldError(null);
    signIn(usernameInput.trim());
  };

  if (!user) {
    return (
      <section className="page account-page">
        <PageTitle title="SIGN IN" />

        <div className="page-body account-body">
          <form
            className="signin-form"
            aria-label="Sign in"
            noValidate
            onSubmit={handleSignInSubmit}
          >
            <label htmlFor="signin-username">
              <span className="sr-only">Username or Email</span>
              <input
                ref={usernameRef}
                id="signin-username"
                name="username"
                type="text"
                placeholder="Username or Email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={255}
                required
                value={usernameInput}
                aria-invalid={fieldError?.field === "username"}
                aria-describedby={
                  fieldError?.field === "username"
                    ? "sign-in-field-error"
                    : undefined
                }
                onChange={(e) => {
                  setUsernameInput(e.target.value);
                  if (fieldError?.field === "username") setFieldError(null);
                }}
              />
            </label>

            <label htmlFor="signin-password">
              <span className="sr-only">Password</span>
              <input
                ref={passwordRef}
                id="signin-password"
                name="password"
                type="password"
                placeholder="Password"
                autoComplete="current-password"
                maxLength={1024}
                required
                value={passwordInput}
                aria-invalid={fieldError?.field === "password"}
                aria-describedby={
                  fieldError?.field === "password"
                    ? "sign-in-field-error"
                    : undefined
                }
                onChange={(e) => {
                  setPasswordInput(e.target.value);
                  if (fieldError?.field === "password") setFieldError(null);
                }}
              />
            </label>

            {fieldError && (
              <p
                role="alert"
                id="sign-in-field-error"
                className="account-error"
              >
                {fieldError.message}
              </p>
            )}

            <Button type="submit" label="Sign In" />
          </form>

          <div className="account-links">
            <a
              className="link"
              href={`${CARDS_ORIGIN}/user/?view=register`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Create an Account
            </a>
            <a
              className="link"
              href={`${CARDS_ORIGIN}/user/?view=recover`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Forgot Password?
            </a>
            <a
              className="link"
              href={`${CARDS_ORIGIN}/user/?view=resend`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Resend Verification
            </a>
          </div>
        </div>

        <div className="btn-stack">
          <ButtonLink to="/" label="Home" />
        </div>
      </section>
    );
  }

  const activeStats =
    statsScope === "all_time"
      ? ACCOUNT_STATS.allTime
      : (ACCOUNT_STATS.byPreset[selectedPreset] ?? ACCOUNT_STATS.allTime);

  const statColumns: readonly (readonly [string, string | number, boolean?])[][] =
    [
      [
        ["Hands Played", activeStats.handsPlayed.toLocaleString()],
        ["Hands Won", activeStats.handsWon.toLocaleString()],
        ["Win Rate", activeStats.winRate],
        ["Natural 21s", activeStats.blackjacks.toLocaleString()],
        ["Best Streak", `${activeStats.bestStreak} wins`],
      ],
      [
        [
          "Net Bankroll",
          activeStats.netProfit,
          activeStats.netProfit.startsWith("+"),
        ],
        ["Peak Bankroll", activeStats.peakBankroll],
        ["Strategy Acc.", activeStats.strategyAccuracy],
        ["Doubles Won", activeStats.doublesWon.toLocaleString()],
        ["Splits Won", activeStats.splitsWon.toLocaleString()],
      ],
    ];

  return (
    <section className="page account-page">
      <PageTitle title="USER" />

      <div className="page-body account-body account-dashboard">
        <p className="account-welcome">
          Welcome <strong>{user.name}</strong>!
        </p>

        {/* Statistics View Toggle & Category Tabs */}
        <div
          className="account-view-buttons"
          role="group"
          aria-label="Statistics view"
        >
          <Button
            className="account-toggle-btn"
            label="All Time"
            aria-pressed={statsScope === "all_time"}
            onClick={() => setStatsScope("all_time")}
          />
          <Button
            className="account-toggle-btn"
            label="Separate"
            aria-pressed={statsScope === "separate"}
            onClick={() => setStatsScope("separate")}
          />
        </div>

        {statsScope === "separate" && (
          <div
            className="stats-tabs"
            role="group"
            aria-label="Statistics category"
          >
            {PRESET_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className="stats-tab"
                aria-label={tab.key}
                aria-pressed={selectedPreset === tab.key}
                onClick={() => setSelectedPreset(tab.key)}
              >
                <span className="stats-tab-desktop">{tab.label}</span>
                <span className="stats-tab-mobile" aria-hidden="true">
                  {tab.mobileLabel}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Two-Column Statistics Card */}
        <div className="account-stats" aria-label="Your statistics">
          {statColumns.map((column, colIdx) => (
            <dl key={colIdx}>
              {column.map(([label, value, isPositive]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd className={isPositive ? "stat-value-positive" : undefined}>
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          ))}
        </div>

        {/* Achievements Panel */}
        <section
          className="achievements-panel"
          aria-labelledby="achievements-heading"
        >
          <h2 id="achievements-heading" className="achievements-title">
            Achievements
          </h2>
          <div
            className="achievements-grid"
            role="list"
            aria-label="Blackjack achievements"
          >
            {ACHIEVEMENTS.map((ach) => (
              <AchievementBadge
                key={ach.id}
                achievement={ach}
                open={openAchievementId === ach.id}
                onOpenChange={(next) =>
                  setOpenAchievementId((current) =>
                    next ? ach.id : current === ach.id ? null : current,
                  )
                }
              />
            ))}
          </div>
        </section>

        {/* Bottom Actions Stack + Delete Account */}
        <div className="btn-stack account-actions">
          <Button label="Sign Out" onClick={signOut} />
          <ButtonLink to="/" label="Home" />
        </div>

        <Button
          label="Delete Account"
          variant="danger"
          className="account-delete-btn"
          onClick={() => setDeleteModalOpen(true)}
        />
      </div>

      {deleteModalOpen && (
        <DeleteAccountModal
          onClose={() => setDeleteModalOpen(false)}
          onConfirm={() => {
            setDeleteModalOpen(false);
            pushToast({
              title: "Preview mode",
              message: "Account deletion is disabled in the visual skeleton.",
              icon: "shield-check",
            });
          }}
        />
      )}
    </section>
  );
}
