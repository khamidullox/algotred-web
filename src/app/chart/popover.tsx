"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Free space kept between a panel and the edge of the window, px. */
const EDGE = 8;

/**
 * A button that opens a small panel under itself: the menus of the chart's bar
 * and the settings of an indicator. The panel closes on a click outside, on
 * Escape (the focus goes back to the button) and when its content asks to.
 * A panel that would stick out of the window is moved sideways into it: on a
 * phone the button may stand at either edge.
 */
export function Popover({
  button,
  buttonClass = "tv-btn",
  title,
  name,
  panelClass,
  up = false,
  end = false,
  children,
}: {
  /** What stands inside the button. */
  button: ReactNode;
  buttonClass?: string;
  /** The tooltip of the button. */
  title?: string;
  /** What the panel is, for a screen reader; also names a button that shows only an icon. */
  name: string;
  panelClass?: string;
  /** Opens above the button: for the lower panes of the chart. */
  up?: boolean;
  /** Lines the panel up with the button's right edge. */
  end?: boolean;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const shown = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const fit = (): void => {
      const node = shown.current;
      if (node === null) return;
      node.style.left = "";
      node.style.right = "";
      const rect = node.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      let shift = 0;
      if (rect.right > width - EDGE) shift = width - EDGE - rect.right;
      if (rect.left + shift < EDGE) shift = EDGE - rect.left;
      if (shift === 0) return;
      // The place is set from the left edge, whichever edge the stylesheet counts from.
      node.style.left = `${Math.round(node.offsetLeft + shift)}px`;
      node.style.right = "auto";
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent): void => {
      if (root.current !== null && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const panel = ["tv-pop", up ? "up" : "", end ? "end" : "", panelClass ?? ""].filter((item) => item !== "").join(" ");
  return (
    <span className="tv-menu" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={open ? `${buttonClass} open` : buttonClass}
        title={title}
        aria-label={name}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {button}
      </button>
      {open && (
        <div ref={shown} className={panel} role="dialog" aria-label={name}>
          {typeof children === "function" ? children(() => setOpen(false)) : children}
        </div>
      )}
    </span>
  );
}
