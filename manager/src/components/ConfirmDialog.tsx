import { useEffect, useRef, type ReactNode } from "react";

// The panel's one "are you sure?" — deliberately not window.confirm():
// inside Telegram's Mini App (and Telegram Web's iframe) native dialogs can
// be blocked outright, and that's where managers mostly use the panel.
// A bottom sheet on phones, a centered card on desktop (same as admin/'s
// Modal). Focus starts on the safe button, so a stray Enter or a double tap
// doesn't confirm; Esc and a backdrop tap cancel.
export default function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel = "Отмена",
  onConfirm,
  onCancel,
}: {
  title: string;
  message?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  useEffect(() => {
    cancelButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      className="anim-backdrop fixed inset-0 z-50 flex items-end justify-center bg-ink/30 sm:items-center sm:p-4"
      onClick={onCancel}
      role="presentation"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="anim-modal w-full rounded-t-3xl bg-paper px-5 pt-6 pb-[calc(1.25rem_+_var(--safe-bottom))] shadow-lg sm:max-w-sm sm:rounded-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="confirm-dialog-title" className="font-display text-lg font-semibold text-ink">
          {title}
        </h2>
        {message && <div className="mt-2 text-sm leading-relaxed text-graphite">{message}</div>}
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button ref={cancelButton} type="button" onClick={onCancel} className="btn-secondary w-full sm:w-auto">
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} className="btn-primary w-full sm:w-auto">
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
