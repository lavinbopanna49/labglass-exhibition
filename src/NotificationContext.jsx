import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import "./Notification.css";

const NotificationContext = createContext(null);

export function NotificationProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [promptValue, setPromptValue] = useState("");
  const toastTimers = useRef(new Map());
  const dialogResolver = useRef(null);
  const nextToastId = useRef(1);

  const dismissToast = useCallback((id) => {
    const timer = toastTimers.current.get(id);
    if (timer) clearTimeout(timer);
    toastTimers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback((message, type = "info", duration = 4200) => {
    const id = nextToastId.current++;
    const toast = {
      id,
      message: String(message ?? ""),
      type: ["success", "error", "warning", "info"].includes(type) ? type : "info",
    };
    setToasts((current) => [...current, toast]);
    if (duration > 0) {
      const timer = setTimeout(() => dismissToast(id), duration);
      toastTimers.current.set(id, timer);
    }
    return id;
  }, [dismissToast]);

  const closeDialog = useCallback((result) => {
    const resolve = dialogResolver.current;
    dialogResolver.current = null;
    setDialog(null);
    setPromptValue("");
    if (resolve) resolve(result);
  }, []);

  const confirm = useCallback((options = {}) => {
    if (dialogResolver.current) {
      dialogResolver.current(false);
      dialogResolver.current = null;
    }
    return new Promise((resolve) => {
      dialogResolver.current = resolve;
      setDialog({
        kind: "confirm",
        title: options.title || "Are you sure?",
        message: options.message || "Please confirm that you want to continue.",
        confirmText: options.confirmText || "Confirm",
        cancelText: options.cancelText || "Cancel",
        variant: options.variant === "danger" ? "danger" : "primary",
      });
    });
  }, []);

  const prompt = useCallback((options = {}) => {
    if (dialogResolver.current) {
      dialogResolver.current(null);
      dialogResolver.current = null;
    }
    setPromptValue(options.initialValue || "");
    return new Promise((resolve) => {
      dialogResolver.current = resolve;
      setDialog({
        kind: "prompt",
        title: options.title || "Enter a value",
        message: options.message || "",
        label: options.label || "Value",
        placeholder: options.placeholder || "",
        confirmText: options.confirmText || "Continue",
        cancelText: options.cancelText || "Cancel",
        required: options.required !== false,
      });
    });
  }, []);

  useEffect(() => () => {
    toastTimers.current.forEach((timer) => clearTimeout(timer));
    toastTimers.current.clear();
    if (dialogResolver.current) dialogResolver.current(false);
  }, []);

  const value = { notify, confirm, prompt, dismissToast };

  return (
    <NotificationContext.Provider value={value}>
      {children}
      <div className="hs-toast-region" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <div className={`hs-toast hs-toast-${toast.type}`} key={toast.id} role={toast.type === "error" ? "alert" : "status"}>
            <span className="hs-toast-label">{toast.type}</span>
            <p>{toast.message}</p>
            <button type="button" className="hs-toast-close" onClick={() => dismissToast(toast.id)} aria-label="Dismiss notification">×</button>
          </div>
        ))}
      </div>

      {dialog && (
        <div className="hs-dialog-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeDialog(dialog.kind === "prompt" ? null : false);
        }}>
          <section className="hs-dialog" role="dialog" aria-modal="true" aria-labelledby="hs-dialog-title">
            <div className={`hs-dialog-mark ${dialog.variant === "danger" ? "is-danger" : ""}`}>
              {dialog.kind === "prompt" ? "INPUT" : dialog.variant === "danger" ? "!" : "?"}
            </div>
            <h2 id="hs-dialog-title">{dialog.title}</h2>
            {dialog.message && <p className="hs-dialog-message">{dialog.message}</p>}
            {dialog.kind === "prompt" && (
              <form onSubmit={(event) => {
                event.preventDefault();
                if (dialog.required && !promptValue.trim()) return;
                closeDialog(promptValue);
              }}>
                <label className="hs-dialog-input-label">{dialog.label}</label>
                <input autoFocus value={promptValue} onChange={(event) => setPromptValue(event.target.value)} placeholder={dialog.placeholder} />
                <div className="hs-dialog-actions">
                  <button type="button" className="hs-dialog-cancel" onClick={() => closeDialog(null)}>{dialog.cancelText}</button>
                  <button type="submit" className="hs-dialog-confirm">{dialog.confirmText}</button>
                </div>
              </form>
            )}
            {dialog.kind === "confirm" && (
              <div className="hs-dialog-actions">
                <button type="button" className="hs-dialog-cancel" onClick={() => closeDialog(false)}>{dialog.cancelText}</button>
                <button type="button" className={`hs-dialog-confirm ${dialog.variant === "danger" ? "is-danger" : ""}`} onClick={() => closeDialog(true)}>{dialog.confirmText}</button>
              </div>
            )}
          </section>
        </div>
      )}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error("useNotifications must be used inside NotificationProvider.");
  }
  return context;
}
