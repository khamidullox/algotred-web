// The trades of the rule over the last days, for the "Signals" page: what a
// person who was away has missed. Server-side only.
//
// Where the terminal passes hourly candles (TZ 17.52), the trades come from
// the engine running the very rule the customer trades by hand,
// Rsi2ReversionIndexD1At9Tashkent (TZ 17.49): entries and exits at 09:00
// Tashkent time, results after costs. Elsewhere they come from the page's
// daily replay (TZ 17.20): entries and exits at the day's open, before costs.
import { DateTime } from "luxon";
import type { Config, Timeframe } from "../../config";
import type { Bar } from "../../data/types";
import { runBacktest, type SymbolData } from "../../engine/backtest";
import type { Direction } from "../../engine/types";
import type { DailyPosition, DailyTrade } from "../../signals/daily-state";
import { rsi2ReversionIndexD1At9Tashkent } from "../../strategies/rsi2-reversion-d1";

/** How many calendar days back the page looks. */
export const JOURNAL_DAYS = 14;
const DAY_MS = 86_400_000;
/** History the engine walks before the window, so that a trade open at its start is there. */
const LEAD_DAYS = 45;

export interface JournalTrade {
  readonly symbol: string;
  readonly title: string;
  readonly digits: number;
  readonly direction: Direction;
  /** Open time of the daily candle whose close gave the signal, UTC ms; null when unknown. */
  readonly signalDay: number | null;
  readonly entryTime: number;
  readonly entryPrice: number;
  readonly stopLoss: number;
  /** Null while the position is open. */
  readonly exitTime: number | null;
  readonly exitPrice: number | null;
  readonly exitReason: "stop" | "strategy" | null;
  /** In R; for an open position, at the last price. */
  readonly r: number;
  /** "hour": the engine, orders at 09:00 Tashkent, R after costs. "open": the daily replay, at the day's open, R before costs. */
  readonly method: "hour" | "open";
}

/** The first moment the page looks at: the start of the server day `JOURNAL_DAYS` before `now`. */
export function journalFrom(now: number, zone: string): number {
  return DateTime.fromMillis(now, { zone }).startOf("day").minus({ days: JOURNAL_DAYS }).toMillis();
}

const touches = (from: number) => (trade: { entryTime: number; exitTime: number | null }): boolean =>
  trade.entryTime >= from || trade.exitTime === null || trade.exitTime >= from;

/** The last daily candle that opened before the day of `time`. */
function signalDayOf(daily: readonly Bar[], time: number, zone: string): number | null {
  const day = DateTime.fromMillis(time, { zone }).startOf("day").toMillis();
  let found: number | null = null;
  for (const bar of daily) {
    if (bar.time >= day) break;
    found = bar.time;
  }
  return found;
}

/** The daily replay's trades and its open position, in the window. */
export function dailyJournal(input: {
  readonly symbol: string;
  readonly title: string;
  readonly digits: number;
  readonly zone: string;
  readonly from: number;
  readonly daily: readonly Bar[];
  readonly trades: readonly DailyTrade[];
  readonly position: DailyPosition | null;
}): JournalTrade[] {
  const { symbol, title, digits, zone, daily } = input;
  const closed = input.trades.map(
    (trade): JournalTrade => ({
      symbol,
      title,
      digits,
      direction: trade.direction,
      signalDay: signalDayOf(daily, trade.entryTime, zone),
      entryTime: trade.entryTime,
      entryPrice: trade.entryPrice,
      stopLoss: trade.stopLoss,
      exitTime: trade.exitTime,
      exitPrice: trade.exitPrice,
      exitReason: trade.exitReason,
      r: trade.r,
      method: "open",
    }),
  );
  const held = input.position;
  const last = daily.at(-1);
  const open: JournalTrade[] =
    held === null || last === undefined
      ? []
      : [
          {
            symbol,
            title,
            digits,
            direction: held.direction,
            signalDay: signalDayOf(daily, held.entryTime, zone),
            entryTime: held.entryTime,
            entryPrice: held.entryPrice,
            stopLoss: held.stopLoss,
            exitTime: null,
            exitPrice: null,
            exitReason: null,
            r: ((held.direction === "BUY" ? 1 : -1) * (last.close - held.entryPrice)) / Math.abs(held.entryPrice - held.stopLoss),
            method: "open",
          },
        ];
  return [...closed, ...open].filter(touches(input.from));
}

export interface HourlyInput {
  readonly symbol: string;
  readonly title: string;
  readonly digits: number;
  /** The daily candles, all of them: the rule needs 200 closes. */
  readonly daily: readonly Bar[];
  /** The terminal's hourly and 15-minute candles. */
  readonly hourly: readonly Bar[];
  readonly quarter: readonly Bar[];
}

/**
 * The frozen 09:00 Tashkent rule run by the engine over the terminal's
 * candles, symbol by symbol; null for a symbol it cannot run (not in the
 * rule's list or the config, or no hourly candles in the window). The run
 * uses a very large account, so that the minimum lot never drops a signal:
 * the lot is the customer's to choose, the R does not depend on it.
 */
export function hourlyJournal(config: Config, inputs: readonly HourlyInput[], from: number): Map<string, JournalTrade[]> {
  const strategy = rsi2ReversionIndexD1At9Tashkent;
  const result = new Map<string, JournalTrade[]>();
  const zone = config.brokerTimeZone;
  const usable = inputs.filter(
    (input) =>
      (strategy.symbols ?? []).includes(input.symbol) &&
      config.symbols[input.symbol] !== undefined &&
      input.hourly.length > 0 &&
      (input.hourly.at(-1) as Bar).time >= from,
  );
  for (const input of usable) {
    const data: SymbolData = {
      symbol: input.symbol,
      bars: { D1: input.daily, H1: input.hourly, M15: input.quarter } as Record<Timeframe, readonly Bar[]>,
    };
    const span = {
      start: Math.max(from - LEAD_DAYS * DAY_MS, (input.hourly[0] as Bar).time),
      end: (input.hourly.at(-1) as Bar).time + 3_600_000,
    };
    const run = runBacktest({
      data: [data],
      strategy: { ...strategy, symbols: [input.symbol] },
      span,
      config: { ...config, initialCapitalUsd: 10_000_000 },
    });
    result.set(
      input.symbol,
      run.trades
        .map((trade): JournalTrade => {
          const open = trade.exitReason === "end-of-data";
          return {
            symbol: input.symbol,
            title: input.title,
            digits: input.digits,
            direction: trade.direction,
            signalDay: signalDayOf(input.daily, trade.entryTime, zone),
            entryTime: trade.entryTime,
            entryPrice: trade.entryPrice,
            stopLoss: trade.stopLoss,
            exitTime: open ? null : trade.exitTime,
            exitPrice: open ? null : trade.exitPrice,
            exitReason: open ? null : trade.exitReason === "stop" || trade.exitReason === "breakeven" ? "stop" : "strategy",
            r: trade.rMultiple,
            method: "hour",
          };
        })
        .filter(touches(from)),
    );
  }
  return result;
}
