import { useState, type MouseEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { useApp } from "../context/AppContext";
import { useTheme } from "../context/ThemeContext";
import { AudioPopover } from "./AudioPopover";
import { BlackjackLogo } from "./BlackjackLogo";
import { Icon, ProfileIconSvg } from "./Icon";

export function Navbar() {
  const { pathname } = useLocation();
  const isHome = pathname === "/";
  const { user, requestGuardedNavigation } = useApp();
  const { isDark, toggleTheme } = useTheme();
  const [themeBouncing, setThemeBouncing] = useState(false);

  const handleThemeClick = () => {
    toggleTheme();
    setThemeBouncing(false);
    requestAnimationFrame(() => setThemeBouncing(true));
  };

  const handleGuardedLinkClick = (
    event: MouseEvent<HTMLAnchorElement>,
    to: string,
  ) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if (requestGuardedNavigation && !requestGuardedNavigation(to)) {
      event.preventDefault();
    }
  };

  return (
    <nav className="site-nav" aria-label="Main navigation">
      {isHome ? (
        <span />
      ) : (
        <Link
          to="/"
          className="nav-brand"
          aria-label="Blackjack home"
          onClick={(e) => handleGuardedLinkClick(e, "/")}
        >
          <BlackjackLogo variant="brand" className="nav-brand-icon" />
          <span>Blackjack</span>
        </Link>
      )}

      <div className="nav-actions">
        <AudioPopover />

        <button
          type="button"
          className="nav-icon-btn"
          aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
          onClick={handleThemeClick}
        >
          <span
            className="nav-icon-bounce"
            data-bouncing={themeBouncing ? "true" : "false"}
            onAnimationEnd={() => setThemeBouncing(false)}
          >
            <Icon name={isDark ? "moon" : "sun"} size={19} />
          </span>
        </button>

        <Link
          to="/user"
          className="nav-user"
          aria-label={user ? `${user.name} account` : "Sign in or view account"}
          onClick={(e) => handleGuardedLinkClick(e, "/user")}
        >
          <ProfileIconSvg
            iconKey={user?.profileIcon}
            size={18}
            className="nav-user-icon"
          />
          <span>{user?.name ?? "Guest"}</span>
        </Link>
      </div>
    </nav>
  );
}
