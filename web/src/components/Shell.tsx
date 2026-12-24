import { useEffect, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useApp } from "../context/AppContext";
import { GearOverlay } from "./GearOverlay";
import { ArtistSignature, Icon } from "./Icon";
import { Navbar } from "./Navbar";
import { ToastNotifications } from "./ToastNotifications";

const CARDS_HUB_URL = import.meta.env.DEV
  ? "http://localhost:3000/"
  : "https://cards.shmem.dev/";

const ROUTE_TITLES: Record<string, string> = {
  "/play": "Play",
  "/game/create": "Create Table",
  "/game/join": "Join Table",
  "/table": "Table",
  "/leaderboard": "Leaderboard",
  "/rules": "Rules",
  "/about": "About",
  "/profile": "Profile",
  "/options": "Options",
};

export function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { user } = useApp();

  const isHome = pathname === "/";
  const isTable = pathname === "/table" || pathname.startsWith("/room/");

  useEffect(() => {
    let pageLabel = ROUTE_TITLES[pathname];
    if (!pageLabel && pathname === "/") {
      pageLabel = "";
    } else if (!pageLabel && pathname === "/user") {
      pageLabel = user ? "Account" : "Sign In";
    } else if (!pageLabel && pathname.startsWith("/room/")) {
      pageLabel = `Room ${pathname.replace("/room/", "").toUpperCase()}`;
    } else if (!pageLabel) {
      pageLabel = "Not Found";
    }

    document.title = pageLabel ? `${pageLabel} | Blackjack` : "Blackjack";

    if (!isTable) {
      window.scrollTo(0, 0);
    }
  }, [pathname, user, isTable]);

  const frameClass = [
    "site-frame",
    isHome ? "site-home" : isTable ? "table-frame" : "site-page",
  ].join(" ");

  return (
    <>
      <div className={frameClass}>
        <a className="skip-link" href="#main">
          Skip to content
        </a>

        <Navbar />
        <GearOverlay />

        <main id="main" tabIndex={-1}>
          {children}
        </main>

        {isHome && (
          <a
            className="cards-hub-link"
            href={CARDS_HUB_URL}
            aria-label="Cards hub"
            title="Back to Cards Hub"
          >
            <Icon name="cards" size={28} />
          </a>
        )}

        {!isTable && (
          <a
            className="artist-signature-link"
            href="https://github.com/shmemcat"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="shmemcat on GitHub"
            title="shmemcat on GitHub"
          >
            <ArtistSignature />
          </a>
        )}
      </div>

      <ToastNotifications />
    </>
  );
}
