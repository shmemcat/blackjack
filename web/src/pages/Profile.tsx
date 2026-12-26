import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Button, ButtonLink } from "../components/Buttons";
import { Icon, ProfileIconSvg } from "../components/Icon";
import { PageTitle } from "../components/PageTitle";
import { useApp } from "../context/AppContext";
import {
  DEFAULT_PROFILE_ICON,
  PROFILE_ICONS,
  PROFILE_ICON_CATEGORIES,
} from "../lib/profileIconData";
import "../styles/profile.css";

export function Profile() {
  const { user, updateProfile, pushToast } = useApp();

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [emailInput, setEmailInput] = useState(user?.email ?? "");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEmailInput(user?.email ?? "");
  }, [user?.email]);

  const choices = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return PROFILE_ICONS;
    return PROFILE_ICONS.filter((icon) =>
      `${icon.label} ${icon.category}`.toLowerCase().includes(query),
    );
  }, [filter]);

  if (!user) {
    return (
      <section className="page profile-page">
        <PageTitle title="PROFILE" />

        <div className="page-body profile-body">
          <div className="profile-guest-prompt">
            <span className="profile-guest-circle" aria-hidden="true">
              <Icon name="user" size={30} />
            </span>
            <p className="profile-guest-copy">
              Sign in to customize your profile icon and account email.
            </p>
          </div>

          <div className="btn-stack profile-actions">
            <ButtonLink to="/user?returnTo=%2Fprofile" label="Sign In" />
            <ButtonLink to="/user" label="Back" variant="secondary" />
            <ButtonLink to="/" label="Home" variant="secondary" />
          </div>
        </div>
      </section>
    );
  }

  const currentIconKey = user.profileIcon ?? DEFAULT_PROFILE_ICON;
  const selected = PROFILE_ICONS.find((icon) => icon.key === currentIconKey);

  const trimmedEmail = emailInput.trim();
  const emailDirty =
    trimmedEmail.length > 0 &&
    trimmedEmail.toLowerCase() !== (user.email ?? "").toLowerCase();

  const handleSelectIcon = async (key: string, label: string) => {
    if (key === currentIconKey || saving) return;
    setSaving(true);
    setErrorMessage("");
    try {
      await updateProfile({ profileIcon: key });
      setStatusMessage(`Profile icon updated to ${label}.`);
      pushToast({
        title: "Profile icon updated",
        message: `Now wearing ${label}.`,
        icon: "check-circle",
      });
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not update profile icon.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEmail = async (e: FormEvent) => {
    e.preventDefault();
    if (!emailDirty || saving) return;
    setSaving(true);
    setErrorMessage("");
    try {
      await updateProfile({ email: trimmedEmail });
      setStatusMessage("Email updated. Please check your inbox to verify.");
      pushToast({
        title: "Email updated",
        message: "Verification email sent.",
        icon: "check-circle",
      });
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not update email.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="page profile-page">
      <PageTitle title="PROFILE" />

      <div className="page-body profile-body">
        <h2>Profile Icon</h2>
        <div className="profile-preview">
          <button
            type="button"
            className="profile-preview-circle"
            aria-label="Toggle icon picker"
            aria-expanded={open}
            aria-controls="profile-icon-picker"
            onClick={() => setOpen((wasOpen) => !wasOpen)}
          >
            <ProfileIconSvg iconKey={user.profileIcon} />
          </button>
          <strong>{selected?.label ?? "Default"}</strong>
          <span className="preference-hint">
            {open ? "tap to close" : "tap to change"}
          </span>
        </div>

        {open && (
          <div className="profile-picker" id="profile-icon-picker">
            <label className="sr-only" htmlFor="icon-search">
              Find an icon
            </label>
            <input
              id="icon-search"
              type="search"
              placeholder="Find an icon…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <div className="profile-picker-scroll">
              {PROFILE_ICON_CATEGORIES.map((category) => {
                const icons = choices.filter(
                  (icon) => icon.category === category,
                );
                return (
                  icons.length > 0 && (
                    <section key={category}>
                      <h3>{category}</h3>
                      <div className="profile-icon-grid">
                        {icons.map((icon) => (
                          <button
                            type="button"
                            key={icon.key}
                            title={icon.label}
                            aria-label={icon.label}
                            aria-pressed={currentIconKey === icon.key}
                            disabled={saving}
                            onClick={() => {
                              void handleSelectIcon(icon.key, icon.label);
                            }}
                          >
                            <ProfileIconSvg iconKey={icon.key} />
                          </button>
                        ))}
                      </div>
                    </section>
                  )
                );
              })}
              {!choices.length && (
                <p className="profile-picker-empty">
                  No icons found. Try another name.
                </p>
              )}
            </div>
          </div>
        )}

        <section
          className="profile-email"
          aria-labelledby="profile-email-heading"
        >
          <h2 id="profile-email-heading">Email</h2>

          <form
            className="profile-email-row"
            onSubmit={(e) => {
              void handleSaveEmail(e);
            }}
          >
            <label className="sr-only" htmlFor="profile-email">
              Email address
            </label>
            <input
              id="profile-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              maxLength={255}
              value={emailInput}
              onChange={(e) => {
                setEmailInput(e.target.value);
                if (statusMessage) setStatusMessage("");
                if (errorMessage) setErrorMessage("");
              }}
            />
            <Button
              type="submit"
              label={saving ? "Saving…" : "Save"}
              size="compact"
              className="profile-email-save"
              disabled={!emailDirty || saving}
            />
          </form>

          <p
            className={`profile-verification ${
              user.emailVerified ? "verified" : "not-verified"
            }`}
          >
            <Icon
              name={user.emailVerified ? "check-circle" : "triangle-exclamation"}
              size={14}
            />
            <span>{user.emailVerified ? "Verified" : "Not verified"}</span>
          </p>
        </section>

        {errorMessage && (
          <p className="account-error" role="alert">
            {errorMessage}
          </p>
        )}

        {statusMessage && (
          <p className="profile-status-msg" role="status">
            {statusMessage}
          </p>
        )}

        <div className="btn-stack profile-actions">
          <ButtonLink to="/user" label="Back" />
          <ButtonLink to="/" label="Home" />
        </div>
      </div>
    </section>
  );
}
