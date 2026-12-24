"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function MobileDrawer({ children, onDismiss }: { children: ReactNode; onDismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const overflow = document.body.style.overflow;
    const wide = window.matchMedia("(min-width: 48rem)");
    const dismiss = () => { if (wide.matches) onDismiss(); };
    element.showModal();
    document.body.style.overflow = "hidden";
    wide.addEventListener("change", dismiss);
    dismiss();
    return () => {
      wide.removeEventListener("change", dismiss);
      document.body.style.overflow = overflow;
      element.close();
    };
  }, [onDismiss]);

  return (
    <dialog ref={dialog} aria-label="メニュー" onCancel={onDismiss}
      onClick={event => { if (event.target === event.currentTarget) onDismiss(); }}
      className="fixed inset-0 m-0 h-dvh w-full max-h-none max-w-none bg-transparent p-0 backdrop:bg-black/40">
      {children}
    </dialog>
  );
}
