import { useEffect } from "react";

export function Toast({
  message,
  onClose,
}: {
  message: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const t = setTimeout(onClose, 10_000);
    return () => clearTimeout(t);
  }, [message, onClose]);
  return (
    <div
      role="status"
      className="fixed right-4 bottom-4 z-10 flex max-w-sm items-start gap-3 rounded-lg border border-border-strong bg-panel2 px-4 py-3 text-sm text-text-primary shadow-lg"
    >
      <span className="flex-1">{message}</span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onClose}
        className="cursor-pointer text-text-muted hover:text-text-primary"
      >
        ×
      </button>
    </div>
  );
}
