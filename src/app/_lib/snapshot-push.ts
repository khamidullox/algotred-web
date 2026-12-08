// When the computer sends a snapshot to the online site (TZ 17.55).
//
// The free Vercel Blob plan counts uploads: 2,000 a month, and a store that
// goes over is closed for 30 days. A snapshot a minute would be 43,000. So the
// computer looks at the terminal every minute but sends only when what the
// rule says has changed, and otherwise once an hour; a hard cap on sends per
// 24 hours holds the month under the allowance whatever happens. Since TZ 17.60
// the candles and the reports share the allowance (src/app/_lib/cloud-data.ts):
// the heartbeat went from half an hour to an hour and the cap from 58 to 35.
import type { Snapshot } from "./snapshot";

/** How often the computer looks whether there is something to send. */
export const CHECK_EVERY_MS = 60_000;
/** With nothing changed a snapshot still goes this often: the site shows the computer is alive. */
export const HEARTBEAT_MS = 60 * 60_000;
/** A change is not sent sooner than this after the previous send: a state that flickers cannot burn the allowance. */
export const CHANGE_GAP_MS = 5 * 60_000;
/** Sends per rolling 24 hours: 35 × 31 days = 1,085, the snapshot's share of the 2,000 uploads a month of the free plan. */
export const DAILY_CAP = 35;
const DAY_MS = 86_400_000;

/**
 * What the rule says, without the prices that move every minute: the state of
 * every index, the trades of the journal and where the data comes from. Two
 * snapshots with the same fingerprint differ only in freshness.
 */
export function snapshotFingerprint(snapshot: Snapshot): string {
  const { view } = snapshot;
  return JSON.stringify({
    source: view.source.kind === "terminal" ? ["terminal", view.source.stale] : ["files"],
    cards: view.cards.map((card) => [
      card.symbol,
      card.problem,
      card.asOf,
      card.state.kind,
      card.state.kind === "enter" ? card.state.direction : card.state.kind === "flat" ? null : [card.state.position.direction, card.state.position.entryTime],
      card.stopTouchedToday,
    ]),
    journal: view.journal.map((trade) => [trade.symbol, trade.entryTime, trade.exitTime, trade.exitReason]),
  });
}

export interface PushState {
  /** When each snapshot of the last 24 hours was sent, UTC ms. */
  readonly sentAt: readonly number[];
  /** The fingerprint of the last snapshot sent; null before the first one. */
  readonly fingerprint: string | null;
}

export const NO_PUSHES: PushState = { sentAt: [], fingerprint: null };

export type PushDecision =
  | { readonly send: true; readonly why: "first" | "changed" | "heartbeat" | "asked" }
  | { readonly send: false; readonly why: "nothing new" | "cap"; readonly nextAt: number };

/**
 * Whether to send now. `asked` is a send the person started by hand: it skips
 * the waiting but not the cap.
 */
export function pushDecision(state: PushState, fingerprint: string, now: number, asked = false): PushDecision {
  const recent = state.sentAt.filter((time) => time > now - DAY_MS && time <= now);
  const last = recent.at(-1) ?? null;
  if (recent.length >= DAILY_CAP) return { send: false, why: "cap", nextAt: (recent[0] as number) + DAY_MS };
  if (asked) return { send: true, why: "asked" };
  if (last === null || state.fingerprint === null) return { send: true, why: "first" };
  const changed = fingerprint !== state.fingerprint;
  if (changed && now - last >= CHANGE_GAP_MS) return { send: true, why: "changed" };
  if (now - last >= HEARTBEAT_MS) return { send: true, why: "heartbeat" };
  return { send: false, why: "nothing new", nextAt: last + (changed ? CHANGE_GAP_MS : HEARTBEAT_MS) };
}

/** The state after a send at `now`. */
export function afterPush(state: PushState, fingerprint: string, now: number): PushState {
  return { sentAt: [...state.sentAt.filter((time) => time > now - DAY_MS && time <= now), now], fingerprint };
}

/** The state from the text of its file; anything else is "nothing sent yet". */
export function parsePushState(text: string): PushState {
  try {
    const raw = JSON.parse(text) as Partial<PushState> | null;
    if (raw === null || typeof raw !== "object" || !Array.isArray(raw.sentAt)) return NO_PUSHES;
    const sentAt = raw.sentAt.filter((time): time is number => typeof time === "number" && Number.isFinite(time)).sort((a, b) => a - b);
    return { sentAt, fingerprint: typeof raw.fingerprint === "string" ? raw.fingerprint : null };
  } catch {
    return NO_PUSHES;
  }
}

/** A running watcher rewrites its mark at every look; after this long without one it is taken for dead. */
export const WATCHER_SILENT_MS = 3 * CHECK_EVERY_MS;

export interface WatcherMark {
  readonly pid: number;
  /** When the watcher last looked, UTC ms. */
  readonly at: number;
}

/** The text a watcher keeps in its mark file. */
export function watcherMark(pid: number, now: number): string {
  return JSON.stringify({ pid, at: now } satisfies WatcherMark);
}

/** The mark from the text of its file; null for no file and for anything that is not a mark. */
export function parseWatcherMark(text: string | null): WatcherMark | null {
  if (text === null) return null;
  try {
    const raw = JSON.parse(text) as Partial<WatcherMark> | null;
    if (raw === null || typeof raw !== "object") return null;
    const { pid, at } = raw;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
    if (typeof at !== "number" || !Number.isFinite(at)) return null;
    return { pid, at };
  } catch {
    return null;
  }
}

/**
 * True when a watcher is at work: its mark is fresh. A mark far in the future
 * (the clock was moved) counts as dead too, so that it cannot block a start for ever.
 */
export function watcherAlive(text: string | null, now: number): boolean {
  const mark = parseWatcherMark(text);
  return mark !== null && Math.abs(now - mark.at) < WATCHER_SILENT_MS;
}
