import { Link, useLocation } from "react-router-dom";
import { useApp } from "../context/AppContext";
import { Icon } from "./Icon";

export interface LoginWarningProps {
  forceShow?: boolean;
}

// Shared Cards LoginWarning, matching Golf and Hand & Foot.
export function LoginWarning({ forceShow = false }: LoginWarningProps) {
  const { user } = useApp();
  const location = useLocation();

  if (user && !forceShow) return null;

  return (
    <div className="login-warning">
      <h2>
        <Icon name="exclamation-circle" size={24} />
        Pssst
      </h2>
      <span>We noticed you&apos;re not signed in!</span>
      <span>
        If you wish to save your game data,
        <br />
        don&apos;t forget to{" "}
        <Link
          className="link"
          to={`/user?returnTo=${encodeURIComponent(location.pathname)}`}
        >
          sign in.
        </Link>
      </span>
    </div>
  );
}
