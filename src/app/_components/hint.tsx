"use client";

// A question mark that explains a term in plain words: on hover, on keyboard
// focus, and on tap. The explanation is placed with fixed coordinates so that
// a table or a card that clips its content cannot cut it off, and it is kept
// inside the screen.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

const GAP = 8;
const EDGE = 12;

export function Hint({ title, children }: { title?: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  const position = useCallback(() => {
    const anchor = button.current?.getBoundingClientRect();
    const box = pop.current?.getBoundingClientRect();
    if (anchor === undefined || box === undefined) return;
    const left = Math.min(Math.max(EDGE, anchor.left + anchor.width / 2 - box.width / 2), window.innerWidth - box.width - EDGE);
    // Under the mark; above it when there is no room below.
    const below = anchor.bottom + GAP;
    const top = below + box.height + EDGE > window.innerHeight ? Math.max(EDGE, anchor.top - GAP - box.height) : below;
    setPlace({ left, top });
  }, []);

  useEffect(() => {
    if (!open) return;
    position();
    const close = (): void => setOpen(false);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") close();
    };
    // The page moved under a fixed box: simpler to close than to chase it.
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, position]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="hint"
        aria-label={title === undefined ? "Подсказка" : `Подсказка: ${title}`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(event) => {
          // A tap focuses the mark first, which opens it; a second tap closes it.
          event.preventDefault();
          if (event.detail > 0 && document.activeElement === button.current && open && !matchMedia("(hover: hover)").matches) setOpen(false);
          else setOpen(true);
        }}
      >
        ?
      </button>
      {open && (
        <span
          ref={pop}
          id={id}
          role="tooltip"
          className="hint-pop"
          style={place === null ? { left: 0, top: 0, visibility: "hidden" } : { left: place.left, top: place.top }}
        >
          {title !== undefined && <strong>{title}</strong>}
          {children}
        </span>
      )}
    </>
  );
}
