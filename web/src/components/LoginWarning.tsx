import { Link } from "react-router-dom";
import { useApp } from "../context/AppContext";
import { Icon } from "./Icon";

export interface LoginWarningProps {
  forceShow?: boolean;
}

export function LoginWarning({ forceShow = false }: LoginWarningProps) {
  const { user } = useApp();

  if (user && !forceShow) return null;

  return (
    <aside className="login-warning" aria-label="Guest notice">
      <div className="login-warning-title">
        <Icon
          name="exclamation-circle"
          size={20}
          className="login-warning-icon"
        />
        <span>Pssst</span>
      </div>
      <p className="login-warning-copy">
        We noticed you&apos;re playing as Guest. If you&apos;d like to save your
        bankroll history, statistics, and achievements across Cards games,
        don&apos;t forget to{" "}
        <Link to="/user" className="link">
          sign in
        </Link>
        .
      </p>
    </aside>
  );
}
