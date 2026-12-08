// The deposit and the risk per trade a visitor types in, kept in this browser only.
// The "Signals" page and the chart's long and short positions (TZ 17.62) share them.
import { useSyncExternalStore } from "react";

export interface RiskDefaults {
  readonly deposit: number;
  readonly riskPct: number;
  readonly currency: string;
}

export interface Stored {
  deposit?: number;
  riskPct?: number;
}

const KEY = "algotred.signals.risk";
const listeners = new Set<() => void>();
/** Used when the browser gives no storage: the values then live until the page is closed. */
let memory = "";

function snapshot(): string {
  try {
    return window.localStorage.getItem(KEY) ?? "";
  } catch {
    return memory;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function saveRisk(value: Stored | null): void {
  memory = value === null ? "" : JSON.stringify(value);
  try {
    if (value === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, memory);
  } catch {
    // No storage: `memory` holds the value.
  }
  for (const listener of listeners) listener();
}

function parse(text: string): Stored {
  if (text === "") return {};
  try {
    const raw = JSON.parse(text) as Stored;
    const positive = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined);
    const deposit = positive(raw.deposit);
    const riskPct = positive(raw.riskPct);
    return { ...(deposit === undefined ? {} : { deposit }), ...(riskPct === undefined ? {} : { riskPct: Math.min(riskPct, 100) }) };
  } catch {
    return {};
  }
}

/** The deposit and the risk in use: what was typed in this browser, else the page's defaults. */
export function useRisk(defaults: RiskDefaults): { deposit: number; riskPct: number; own: Stored } {
  // The server and the first paint show the defaults; the stored values come right after.
  const own = parse(useSyncExternalStore(subscribe, snapshot, () => ""));
  return { deposit: own.deposit ?? defaults.deposit, riskPct: own.riskPct ?? defaults.riskPct, own };
}
