"use client";

import { useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "./Button";

type ModalProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
};

const FOCUSABLE =
  "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/* Stack modal aktif agar kunci scroll tidak tertimpa saat beberapa modal terbuka
   bertumpuk dan hanya modal paling atas yang merespons tombol keyboard. */
const activeModalStack: string[] = [];
let overflowBeforeLock = "";

function lockBodyScroll(id: string) {
  if (activeModalStack.length === 0) {
    overflowBeforeLock =
      document.body.style.overflow === "hidden" ? "" : document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  if (!activeModalStack.includes(id)) {
    activeModalStack.push(id);
  }
}

function unlockBodyScroll(id: string) {
  const index = activeModalStack.lastIndexOf(id);
  if (index !== -1) {
    activeModalStack.splice(index, 1);
  }
  if (activeModalStack.length === 0) {
    document.body.style.overflow = overflowBeforeLock;
    overflowBeforeLock = "";
  }
}

export function Modal({ open, onClose, title, description, children, footer }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  /* Portal hanya bisa dirender di klien. Tanpa penanda ini, render sisi server
     tidak punya `document` dan akan gagal.

     Dipakai `useSyncExternalStore` dan bukan `useState` + `useEffect`, karena
     pola itu memicu render tambahan yang tidak perlu dan ditolak aturan
     `react-hooks/set-state-in-effect`. Snapshot server `false`, snapshot klien
     `true`, tanpa langganan karena nilainya tidak pernah berubah. */
  const terpasang = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  useEffect(() => {
    if (!open || !terpasang) return;

    const panel = panelRef.current;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    lockBodyScroll(titleId);

    const first = panel?.querySelector<HTMLElement>(FOCUSABLE);
    if (first) first.focus();
    else panel?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (activeModalStack[activeModalStack.length - 1] !== titleId) return;

      if (event.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel) return;

      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const firstItem = items[0];
      const lastItem = items[items.length - 1];

      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      unlockBodyScroll(titleId);
      restoreFocusRef.current?.focus();
    };
  }, [open, terpasang, titleId]);

  if (!open || !terpasang) return null;

  /* Dirender ke body supaya tidak terkurung induk yang punya `display: none`
     atau `transform`. Tanpa ini, modal di dalam tab tersembunyi tidak terlihat. */
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 bg-ink/50" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex max-h-[90dvh] w-full flex-col rounded-t-md bg-surface shadow-modal sm:max-w-2xl sm:rounded-md"
      >
        <div className="flex items-start justify-between gap-4 border-b border-rule px-5 py-3.5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-subtitle font-semibold text-ink">
              {title}
            </h2>
            {description ? <p className="mt-0.5 text-meta text-ink-soft">{description}</p> : null}
          </div>
          <Button variant="ghost" onClick={onClose}>
            Tutup
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex flex-wrap justify-end gap-2.5 border-t border-rule px-5 py-3.5">
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
