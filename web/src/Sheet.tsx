import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "./Icon";

// Bottom sheet for add and edit forms. Closes on Escape, the close button, or a tap on the backdrop.
// Focus moves into the sheet when it opens and goes back to the trigger when it closes.
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const sheetRef = useRef<HTMLElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first =
      sheetRef.current?.querySelector<HTMLElement>("input, select, textarea") ?? sheetRef.current?.querySelector<HTMLElement>("button");
    first?.focus();
    return () => returnTo?.focus();
  }, []);

  // iOS: the keyboard shrinks the visual viewport and pans it, but a fixed element stays in the layout viewport.
  // The sheet is drawn higher than where it takes taps. Pinning the backdrop to the visual viewport keeps both in one place.
  // iOS also keeps drawing the caret where the field was before the sheet moved, so after each move the caret is
  // redrawn by setting the selection again, and the field is scrolled into view inside the sheet.
  useEffect(() => {
    const vv = window.visualViewport;
    const backdrop = backdropRef.current;
    const sheet = sheetRef.current;
    if (!vv || !backdrop || !sheet) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = `${vv.offsetTop}px`;
        const height = `${vv.height}px`;
        if (backdrop.style.top === top && backdrop.style.height === height) return;
        backdrop.style.top = top;
        backdrop.style.height = height;
        refreshCaret(sheet);
      });
    };
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    sheet.addEventListener("focusin", fit);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
      sheet.removeEventListener("focusin", fit);
    };
  }, []);

  // The page behind the sheet does not scroll while it is open. With nothing to scroll, iOS does not pan the page
  // under the sheet when the keyboard opens, which is what left the caret behind. The scroll position comes back on close.
  useEffect(() => lockPageScroll(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div ref={backdropRef} className="sheet-backdrop" onClick={onClose}>
      <section
        ref={sheetRef}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-grip" aria-hidden="true" />
        <header className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

// Redraws the caret of the focused field in the sheet and keeps the field in view. Exported for tests.
export function refreshCaret(sheet: HTMLElement): void {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || !sheet.contains(field)) return;
  field.scrollIntoView({ block: "nearest" });
  try {
    const { selectionStart, selectionEnd, selectionDirection } = field;
    if (selectionStart !== null && selectionEnd !== null) {
      field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
    }
  } catch {
    // Date, time and number inputs have no text selection. Their caret is drawn by the system picker.
  }
}

function lockPageScroll(): () => void {
  const body = document.body;
  const y = window.scrollY;
  const saved = { position: body.style.position, top: body.style.top, width: body.style.width, overflow: body.style.overflow };
  body.style.position = "fixed";
  body.style.top = `-${y}px`;
  body.style.width = "100%";
  body.style.overflow = "hidden";
  return () => {
    Object.assign(body.style, saved);
    window.scrollTo(0, y);
  };
}
