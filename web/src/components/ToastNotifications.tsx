import { useApp } from "../context/AppContext";
import { Icon } from "./Icon";

export function ToastNotifications() {
  const { toasts, dismissToast } = useApp();

  if (!toasts.length) return null;

  const visible = toasts.slice(-3);

  return (
    <div
      className="toast-stack"
      role="status"
      aria-live="polite"
      aria-atomic="false"
    >
      {visible.map((toast) => (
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
    </div>
  );
}
