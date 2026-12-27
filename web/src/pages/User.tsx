import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/Buttons";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import { createEmptyPracticeStats } from "../game/practice";
import { AchievementIconSvg } from "../lib/achievementIconData";
import {
  ACHIEVEMENT_UPDATED_EVENT,
  fetchUserStats,
  type ApiStatSummary,
  type ApiUserStatistics,
} from "../lib/blackjackApi";
import { type AchievementItem } from "../lib/mockData";
import { cardsLink } from "../lib/links";
import "../styles/account.css";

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

const EMPTY_STAT_SUMMARY: ApiStatSummary = {
  roundsPlayed: 0,
  roundsWon: 0,
  handsPlayed: 0,
  handsWon: 0,
  handsLost: 0,
  handsPushed: 0,
  winRate: "—",
  blackjacks: 0,
  doublesWon: 0,
  splitsWon: 0,
  currentStreak: 0,
  bestStreak: 0,
  bestStrategyStreak: 0,
  peakBankrollCents: 0,
  peakBankroll: "$0",
  bestShoeNetCents: 0,
  bestShoeNet: "$0",
  strategyAccuracy: "—",
  netProfitCents: 0,
  netProfit: "$0",
};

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
  onConfirm: (password: string) => Promise<void>;
}) {
  const [confirmStep, setConfirmStep] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, busy]);

  useEffect(() => {
    if (confirmStep) {
      passwordRef.current?.focus();
    }
  }, [confirmStep]);

  const handleConfirmSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError("Please enter your password.");
      passwordRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onConfirm(password);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not delete your account.",
      );
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-account-title"
      aria-describedby="delete-account-description"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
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
            onSubmit={(e) => {
              void handleConfirmSubmit(e);
            }}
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
            <Button
              type="submit"
              label={busy ? "Deleting…" : "Delete"}
              variant="danger"
              disabled={busy}
            />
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
            disabled={busy}
            onClick={onClose}
          />
        </div>
      </div>
    </div>
  );
}

export function User() {
  const { user, signIn, signOut, deleteAccount } = useApp();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnTo = searchParams.get("returnTo");

  const [usernameInput, setUsernameInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [fieldError, setFieldError] = useState<{
    field: "username" | "password" | "form";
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

  const [statsBundle, setStatsBundle] = useState<ApiUserStatistics | null>(null);
  const [statsError, setStatsError] = useState("");

  const loadStats = useCallback(async (signal?: AbortSignal) => {
    if (!user) {
      setStatsBundle(null);
      return;
    }
    try {
      setStatsError("");
      const data = await fetchUserStats(signal);
      setStatsBundle(data);
    } catch (err) {
      if (signal?.aborted) return;
      setStatsError(
        err instanceof Error
          ? err.message
          : "Unable to load your statistics right now.",
      );
    }
  }, [user]);

  useEffect(() => {
    const controller = new AbortController();
    void loadStats(controller.signal);

    const onRefresh = () => {
      void loadStats();
    };
    window.addEventListener("focus", onRefresh);
    window.addEventListener(ACHIEVEMENT_UPDATED_EVENT, onRefresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", onRefresh);
      window.removeEventListener(ACHIEVEMENT_UPDATED_EVENT, onRefresh);
    };
  }, [loadStats]);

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

  const handleSignInSubmit = async (e: FormEvent) => {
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
    setSigningIn(true);
    setFieldError(null);
    try {
      await signIn(usernameInput.trim(), passwordInput);
      setPasswordInput("");
      if (
        returnTo &&
        returnTo.startsWith("/") &&
        !returnTo.startsWith("//") &&
        !returnTo.includes("\\")
      ) {
        navigate(returnTo, { replace: true });
      }
    } catch (err) {
      setFieldError({
        field: "form",
        message:
          err instanceof Error
            ? err.message
            : "Sign in failed. Please check your credentials.",
      });
    } finally {
      setSigningIn(false);
    }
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
            onSubmit={(e) => {
              void handleSignInSubmit(e);
            }}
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
                  fieldError ? "sign-in-field-error" : undefined
                }
                onChange={(e) => {
                  setUsernameInput(e.target.value);
                  if (fieldError) setFieldError(null);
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
                  fieldError ? "sign-in-field-error" : undefined
                }
                onChange={(e) => {
                  setPasswordInput(e.target.value);
                  if (fieldError) setFieldError(null);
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

            <Button
              type="submit"
              label={signingIn ? "Signing In…" : "Sign In"}
              disabled={signingIn}
            />
          </form>

          <div className="account-links">
            <a className="link" href={cardsLink("user/?view=register")}>
              Create an Account
            </a>
            <a className="link" href={cardsLink("user/?view=recover")}>
              Forgot Password?
            </a>
            <a className="link" href={cardsLink("user/?view=resend")}>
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

  const practiceStats = statsBundle?.practice ?? createEmptyPracticeStats();
  const userAchievements = statsBundle?.achievements ?? [];
  const fmtPracticePct = (correct: number, total: number) =>
    total > 0 ? `${Math.round((correct / total) * 100)}%` : "—";

  const activeStats: ApiStatSummary =
    statsScope === "all_time"
      ? (statsBundle?.allTime ?? EMPTY_STAT_SUMMARY)
      : selectedPreset === "Solo"
        ? (statsBundle?.byPreset.Solo ?? EMPTY_STAT_SUMMARY)
        : selectedPreset === "Online"
          ? (statsBundle?.byPreset.Online ?? EMPTY_STAT_SUMMARY)
          : (statsBundle?.allTime ?? EMPTY_STAT_SUMMARY);

  const isPracticeTab =
    statsScope === "separate" && selectedPreset === "Practice";

  const statColumns: readonly (readonly [string, string | number, boolean?])[][] =
    isPracticeTab
      ? [
          [
            [
              "Highest Streak",
              `${practiceStats.bestStreak} in a row`,
              practiceStats.bestStreak >= 10,
            ],
            ["Current Streak", `${practiceStats.currentStreak} in a row`],
            ["Hands Practiced", practiceStats.totalAnswered.toLocaleString()],
            ["Optimal Plays", practiceStats.totalCorrect.toLocaleString()],
          ],
          [
            [
              "Strategy Acc.",
              fmtPracticePct(
                practiceStats.totalCorrect,
                practiceStats.totalAnswered,
              ),
            ],
            [
              "Hard Totals",
              fmtPracticePct(
                practiceStats.byCategory.hard.correct,
                practiceStats.byCategory.hard.answered,
              ),
            ],
            [
              "Soft Totals",
              fmtPracticePct(
                practiceStats.byCategory.soft.correct,
                practiceStats.byCategory.soft.answered,
              ),
            ],
            [
              "Pairs",
              fmtPracticePct(
                practiceStats.byCategory.pairs.correct,
                practiceStats.byCategory.pairs.answered,
              ),
            ],
          ],
        ]
      : [
          [
            ["Hands Played", activeStats.handsPlayed.toLocaleString()],
            ["Hands Won", activeStats.handsWon.toLocaleString()],
            ["Win Rate", activeStats.winRate],
            ["Natural 21s", activeStats.blackjacks.toLocaleString()],
            ["Best Win Streak", `${activeStats.bestStreak} wins`],
          ],
          [
            [
              "Net Bankroll",
              activeStats.netProfit,
              activeStats.netProfit.startsWith("+"),
            ],
            ["Peak Bankroll", activeStats.peakBankroll],
            [
              "Practice Best Streak",
              `${practiceStats.bestStreak} in a row`,
              practiceStats.bestStreak >= 10,
            ],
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

        {statsError && (
          <p role="alert" className="account-error">
            {statsError}
          </p>
        )}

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
            {userAchievements.map((ach) => (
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
          <Button
            label="Sign Out"
            onClick={() => {
              void signOut();
            }}
          />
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
          onConfirm={async (password) => {
            await deleteAccount(password);
            setDeleteModalOpen(false);
          }}
        />
      )}
    </section>
  );
}
