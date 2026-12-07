// The snapshot the computer sends to the online site (TZ 17.55): everything
// the "Signals" page shows, already computed at home, where the terminal's
// candles and the engine are. The online site only draws it.
//
// What is left out on purpose: the account's balance (the deposit is typed in
// the browser instead) and the paths of local files.
import type { Config } from "../../config";
import { loadSignals, type SignalsView } from "./signals-store";
import { loadStrategyStats, type StrategyStats } from "./strategy-stats";

export interface Snapshot {
  readonly version: 1;
  /** When the computer built it, UTC ms. */
  readonly pushedAt: number;
  /** The broker's server time zone: dates are printed in it. */
  readonly zone: string;
  readonly view: SignalsView;
  readonly stats: StrategyStats | null;
}

/** Larger than any real snapshot by an order of magnitude. */
export const SNAPSHOT_MAX_BYTES = 2_000_000;

export function buildSnapshot(config: Config, now: number, feedDir: string | null, liveDir: string | null): Snapshot {
  const view = loadSignals(config, now, feedDir, liveDir);
  return {
    version: 1,
    pushedAt: now,
    zone: config.brokerTimeZone,
    view: {
      ...view,
      // The defaults of the risk form online are the config's, never the account's.
      accountSize: config.initialCapitalUsd,
      riskUsd: (config.initialCapitalUsd * config.riskPerTradePct) / 100,
      cards: view.cards.map((card) => ({
        ...card,
        file: null,
        // The lot is counted in the browser from the typed deposit; the one counted from the balance stays home.
        sizing: card.sizing === null ? null : { ...card.sizing, lots: 0 },
      })),
    },
    stats: loadStrategyStats(config),
  };
}

/** The snapshot from its JSON text, or null when the text is not one. */
export function parseSnapshot(text: string): Snapshot | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const own = raw as Partial<Snapshot>;
  const view = own.view as Partial<SignalsView> | undefined;
  const ok =
    own.version === 1 &&
    typeof own.pushedAt === "number" &&
    Number.isFinite(own.pushedAt) &&
    typeof own.zone === "string" &&
    typeof view === "object" &&
    view !== null &&
    Array.isArray(view.cards) &&
    Array.isArray(view.journal) &&
    typeof view.journalFrom === "number" &&
    typeof view.currency === "string" &&
    typeof view.accountSize === "number" &&
    typeof view.riskPct === "number" &&
    typeof view.source === "object" &&
    view.source !== null;
  return ok ? (raw as Snapshot) : null;
}
