import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useApp } from "../context/AppContext";
import { Icon } from "./Icon";

const GEAR_ROUTES: Record<string, string | undefined> = {
  "/user": undefined,
  "/profile": "/profile",
  "/options": "/options",
};

const MENU_ITEMS = [
  { to: "/user", label: "Account" },
  { to: "/profile", label: "Profile" },
  { to: "/options", label: "Options" },
] as const;

export function GearOverlay() {
  const { user } = useApp();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!user || !(pathname in GEAR_ROUTES)) {
    return null;
  }

  const items = MENU_ITEMS.filter((item) => item.to !== pathname);

  return (
    <div className="gear-overlay">
      <div className="gear-wrap" ref={wrapRef} data-open={open ? "true" : "false"}>
        <button
          ref={btnRef}
          type="button"
          className="gear-btn"
          aria-label="Account settings menu"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Icon name="gear" size={14} />
        </button>

        <div className="gear-drop" hidden={!open}>
          <div className="gear-drop-inner">
            {items.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="gear-menu-item"
                onClick={() => setOpen(false)}
              >
                {item.label}
              </Link>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
