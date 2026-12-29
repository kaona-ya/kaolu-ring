import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { FloatPortal } from "./StudioShell";

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

interface Props {
  /** Name read by a screen reader when the window opens. */
  label: string;
  onClose: () => void;
  /** Classes of the card itself. */
  className?: string;
  /** False when a click next to the card must not close it. */
  closeOnBackdrop?: boolean;
  children: ReactNode;
}

/**
 * Window shown above the Studio: Escape closes it, Tab stays inside, and the focus goes back to the
 * control that opened it.
 */
export function StudioDialog({ label, onClose, className = "", closeOnBackdrop = true, children }: Props) {
  const card = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    card.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      const root = card.current;
      // A list or a menu opened from this window handles its own keys first.
      if (!root || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return e.preventDefault();
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      if (!root.contains(at)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (at === first || at === root)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <FloatPortal>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        onMouseDown={(e) => {
          if (closeOnBackdrop && e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={card}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          tabIndex={-1}
          className={`k-card-elevated kg-float shadow-2xl animate-wheel-bloom focus:outline-none ${className}`}
        >
          {children}
        </div>
      </div>
    </FloatPortal>
  );
}
