// What the computer sends to the online site besides the snapshot of the
// signals (TZ 17.60): the terminal's candles for the "Chart" page and the
// saved reports for the "Reports" page. Formats, their checks, and when each
// is sent. Pure: no files, no network.
//
// The free Vercel Blob plan allows 2,000 uploads a month and closes a store
// that goes over for 30 days. The three kinds share it:
//   snapshot  at most 35 a day (src/app/_lib/snapshot-push.ts)  1,085 a month
//   candles   at most 24 a day, one an hour at most               744 a month
//   reports   at most 40 in any 31 days, only when one changed     40 a month
// 1,869 in all at the very worst.
import { CHART_ONLY_TIMEFRAMES, TIMEFRAMES, type AnyTimeframe } from "../../config";
import type { Report } from "../../report/build-report";
import type { NewsBreakdown } from "../../report/news";
import type { NewsItem, RunSummary } from "./api-types";
import type { PushState } from "./snapshot-push";

export const CLOUD_TIMEFRAMES: readonly AnyTimeframe[] = [...TIMEFRAMES, ...CHART_ONLY_TIMEFRAMES];

/** The newest closed candles of each series that go online; older ones stay home. */
export const CLOUD_MAX_BARS = 3000;

/** One candle: open time (UTC seconds), open, high, low, close, tick volume, spread in points. */
export type CloudRow = readonly [number, number, number, number, number, number, number];

export interface CloudCandles {
  readonly version: 1;
  readonly pushedAt: number;
  /** The broker's server time zone. */
  readonly zone: string;
  /** The hidden holdout set, UTC ms: online nothing before its end is ever sent. */
  readonly hiddenFrom: number;
  readonly hiddenTo: number;
  readonly symbols: readonly {
    readonly symbol: string;
    readonly digits: number;
    /** One lot of the instrument from the config, for the money of positions on the chart (TZ 17.62). Absent in files sent before. */
    readonly contractSize?: number;
    readonly usdSide?: "quote" | "base";
    readonly series: Partial<Record<AnyTimeframe, readonly CloudRow[]>>;
  }[];
  /** The config's deposit and risk per trade: the chart's positions use them until the person types their own (TZ 17.62). */
  readonly account?: { readonly deposit: number; readonly riskPct: number };
  /**
   * Important and medium news with an exact time after the hidden set, for
   * the currencies of the instruments, oldest first (TZ 17.61). Time in UTC
   * seconds, as the chart asks for it. Absent in files sent before.
   */
  readonly news?: readonly NewsItem[];
}

export interface CloudReportItem {
  readonly summary: RunSummary;
  readonly report: Report | null;
  /** The news section, worked out at home for reports older than it. */
  readonly news: NewsBreakdown | null;
}

export interface CloudReports {
  readonly version: 1;
  readonly pushedAt: number;
  readonly items: readonly CloudReportItem[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function isRow(value: unknown): value is CloudRow {
  return Array.isArray(value) && value.length === 7 && value.every(finite);
}

const IMPORTANCES: readonly string[] = ["NONE", "LOW", "MODERATE", "HIGH"];
const orNull = (value: unknown): boolean => value === null || finite(value);

function isNews(value: unknown, hiddenTo: number): boolean {
  return (
    isObject(value) &&
    finite(value.time) &&
    value.time * 1000 >= hiddenTo &&
    typeof value.currency === "string" &&
    typeof value.code === "string" &&
    typeof value.name === "string" &&
    IMPORTANCES.includes(value.importance as string) &&
    finite(value.unit) &&
    finite(value.multiplier) &&
    orNull(value.actual) &&
    orNull(value.forecast) &&
    orNull(value.previous)
  );
}

/** The candles from their JSON text, or null when the text is not them. */
export function parseCloudCandles(text: string): CloudCandles | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(raw) || raw.version !== 1 || !finite(raw.pushedAt) || typeof raw.zone !== "string") return null;
  if (!finite(raw.hiddenFrom) || !finite(raw.hiddenTo) || !Array.isArray(raw.symbols)) return null;
  for (const item of raw.symbols as unknown[]) {
    if (!isObject(item) || typeof item.symbol !== "string" || !/^[A-Za-z0-9]{1,16}$/.test(item.symbol) || !finite(item.digits) || !isObject(item.series)) {
      return null;
    }
    if (item.contractSize !== undefined && !(finite(item.contractSize) && (item.contractSize as number) > 0)) return null;
    if (item.usdSide !== undefined && item.usdSide !== "quote" && item.usdSide !== "base") return null;
    for (const [timeframe, rows] of Object.entries(item.series)) {
      if (!CLOUD_TIMEFRAMES.includes(timeframe as AnyTimeframe) || !Array.isArray(rows) || !rows.every(isRow)) return null;
      // Nothing from the hidden set, and the candles in order.
      let last = Number.NEGATIVE_INFINITY;
      for (const row of rows as CloudRow[]) {
        if (row[0] * 1000 < (raw.hiddenTo as number) || row[0] <= last) return null;
        last = row[0];
      }
    }
  }
  if (raw.account !== undefined) {
    const account = raw.account;
    if (!isObject(account) || !finite(account.deposit) || !finite(account.riskPct) || (account.deposit as number) <= 0 || (account.riskPct as number) <= 0) return null;
  }
  if (raw.news !== undefined) {
    if (!Array.isArray(raw.news) || !raw.news.every((item) => isNews(item, raw.hiddenTo as number))) return null;
    // In order of time, as the chart's search needs them.
    if (raw.news.some((item, index) => index > 0 && (item as NewsItem).time < (raw.news as NewsItem[])[index - 1]!.time)) return null;
  }
  return raw as unknown as CloudCandles;
}

/** The reports from their JSON text, or null when the text is not them. */
export function parseCloudReports(text: string): CloudReports | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(raw) || raw.version !== 1 || !finite(raw.pushedAt) || !Array.isArray(raw.items)) return null;
  const ok = (raw.items as unknown[]).every(
    (item) =>
      isObject(item) &&
      isObject(item.summary) &&
      typeof item.summary.id === "string" &&
      /^(dev|test|holdout)\/[\w-]+$/.test(item.summary.id) &&
      (item.report === null || isObject(item.report)) &&
      (item.news === null || isObject(item.news)),
  );
  return ok ? (raw as unknown as CloudReports) : null;
}

/**
 * What the candles say, without when they were sent: the last candle of every
 * series, and the news with their figures (a release that came out is news too).
 */
export function candlesFingerprint(candles: CloudCandles): string {
  return JSON.stringify([
    candles.symbols.map((item) => [
      item.symbol,
      CLOUD_TIMEFRAMES.map((timeframe) => item.series[timeframe]?.at(-1)?.[0] ?? null),
      item.contractSize ?? null,
      item.usdSide ?? null,
    ]),
    candles.account ?? null,
    (candles.news ?? []).map((item) => [item.time, item.currency, item.code, item.actual, item.forecast]),
  ]);
}

// --- When to send -------------------------------------------------------------

const DAY_MS = 86_400_000;
export const CANDLES_EVERY_MS = 60 * 60_000;
export const CANDLES_DAILY_CAP = 24;
export const REPORTS_GAP_MS = 10 * 60_000;
export const REPORTS_MONTHLY_CAP = 40;
export const REPORTS_WINDOW_MS = 31 * DAY_MS;

export interface DataPushState {
  readonly candles: PushState;
  readonly reports: PushState;
}

export const NO_DATA_PUSHES: DataPushState = { candles: { sentAt: [], fingerprint: null }, reports: { sentAt: [], fingerprint: null } };

const within = (sentAt: readonly number[], now: number, window: number): number[] => sentAt.filter((time) => time > now - window && time <= now);

/** New candles go once an hour at most, and never more than the daily cap. */
export function candlesDue(state: PushState, fingerprint: string, now: number): boolean {
  const recent = within(state.sentAt, now, DAY_MS);
  if (recent.length >= CANDLES_DAILY_CAP) return false;
  if (state.fingerprint === fingerprint) return false;
  const last = recent.at(-1);
  return last === undefined || now - last >= CANDLES_EVERY_MS;
}

/** Reports go when one of them changed, ten minutes apart at least, at most 40 in any 31 days. */
export function reportsDue(state: PushState, fingerprint: string, now: number): boolean {
  const recent = within(state.sentAt, now, REPORTS_WINDOW_MS);
  if (recent.length >= REPORTS_MONTHLY_CAP) return false;
  if (state.fingerprint === fingerprint) return false;
  const last = recent.at(-1);
  return last === undefined || now - last >= REPORTS_GAP_MS;
}

/** The state after a send at `now`, keeping the sends of the last `window` ms. */
export function afterDataPush(state: PushState, fingerprint: string, now: number, window: number): PushState {
  return { sentAt: [...within(state.sentAt, now, window), now], fingerprint };
}

export function parseDataPushState(text: string): DataPushState {
  const read = (value: unknown): PushState => {
    if (!isObject(value) || !Array.isArray(value.sentAt)) return { sentAt: [], fingerprint: null };
    return {
      sentAt: (value.sentAt as unknown[]).filter(finite).sort((a, b) => a - b),
      fingerprint: typeof value.fingerprint === "string" ? value.fingerprint : null,
    };
  };
  try {
    const raw = JSON.parse(text) as unknown;
    if (!isObject(raw)) return NO_DATA_PUSHES;
    return { candles: read(raw.candles), reports: read(raw.reports) };
  } catch {
    return NO_DATA_PUSHES;
  }
}
