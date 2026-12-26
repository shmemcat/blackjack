import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useApp } from "../context/AppContext";
import { Icon } from "./Icon";

const MAX_VISIBLE_TOASTS = 3;

export function ToastNotifications() {
  const { toasts, dismissToast } = useApp();
  const [portalTarget, setPortalTarget] = useState<HTMLElement>(() =>
    typeof document !== "undefined" ? document.body : (null as unknown as HTMLElement),
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    // Native modal dialogs cover content outside their top layer; portal into the topmost open <dialog>.
    let currentTarget: HTMLElement = document.body;
    const updateTarget = () => {
      const dialogs =
        document.querySelectorAll<HTMLDialogElement>("dialog[open]");
      const target = dialogs[dialogs.length - 1] ?? document.body;
      if (target === currentTarget) return;
      currentTarget = target;
      setPortalTarget(target);
    };

    const observer = new MutationObserver(updateTarget);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    updateTarget();
    return () => observer.disconnect();
  }, []);

  if (!toasts.length || !portalTarget) return null;

  const visible = toasts.slice(0, MAX_VISIBLE_TOASTS);
  const extra = toasts.length - visible.length;

  return createPortal(
    <div
      className="toast-stack"
      role="status"
      aria-live="polite"
      aria-atomic="false"
    >
      {visible.map((toast, index) => (
        <div key={toast.id} className="toast-item">
          <Icon
            name={toast.icon ?? "sparkles"}
            size={20}
            className="toast-icon"
          />
          <div className="toast-body">
            <div className="toast-title">{toast.title}</div>
            {toast.message && (
              <div className="toast-message">{toast.message}</div>
            )}
            {index === visible.length - 1 && extra > 0 && (
              <div className="toast-more">+{extra} more</div>
            )}
          </div>
          <button
            type="button"
            className="toast-dismiss"
            aria-label="Dismiss notification"
            onClick={() => dismissToast(toast.id)}
          >
            <Icon name="xmark" size={13} />
          </button>
        </div>
      ))}
    </div>,
    portalTarget,
  );
}
