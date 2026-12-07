// What the rule the customer trades by hand (Rsi2ReversionIndexD1At9Tashkent,
// TZ 17.49) did on the most recent days. The engine runs the frozen strategy on
// the project's export files joined with the candles the MT5 indicator passes
// on (TZ 17.52), and the trades that touch the chosen days are printed. Only
// the R of a trade is reported: the lot depends on the account, so the run
// uses a large account on which the minimum lot never blocks a signal.
// Nasdaq is not in the strategy's list; its signals are read off the daily
// feed with the same rules, for reference.
// Usage: npx tsx research/recent-signals.ts [from date, default ten days ago]
import { readFileSync } from "node:fs";
import path from "node:path";
import { DateTime } from "luxon";
import { loadConfig, TIMEFRAMES, type Timeframe } from "../src/config";
import { readSeriesInput } from "../src/data/load";
import { decodeMt5File, parseMt5Csv } from "../src/data/mt5-csv";
import { createServerTimeConverter, formatInZone } from "../src/data/time";
import type { Bar } from "../src/data/types";
import { runBacktest, type SymbolData } from "../src/engine/backtest";
import type { SymbolSpec } from "../src/engine/symbols";
import { defaultLiveDir, getLiveSeries } from "../src/app/_lib/live-series";
import { replayDaily } from "../src/signals/daily-state";
import { defaultFeedDir } from "../src/signals/terminal-feed";
import { rsi2ReversionIndexD1, rsi2ReversionIndexD1At9Tashkent } from "../src/strategies/rsi2-reversion-d1";

const base = loadConfig();
const config = { ...base, initialCapitalUsd: 10_000_000 };
const zone = config.brokerTimeZone;
const strategy = rsi2ReversionIndexD1At9Tashkent;
const from = DateTime.fromISO(process.argv[2] ?? DateTime.now().setZone(zone).minus({ days: 10 }).toISODate() ?? "", { zone }).startOf("day");
if (!from.isValid) throw new Error("give the first day as YYYY-MM-DD");
const server = (ms: number): string => formatInZone(ms, zone, "dd.LL.yyyy HH:mm");
const tashkent = (ms: number): string => DateTime.fromMillis(ms, { zone: "Asia/Tashkent" }).toFormat("dd.LL HH:mm");
const liveDir = defaultLiveDir();

/** The project's files up to the first candle from the terminal, then the terminal's candles. */
function joined(symbol: string, timeframe: Timeframe): Bar[] {
  const files = readSeriesInput(config, { symbol, timeframe }).parsed?.bars ?? [];
  const live = getLiveSeries(liveDir, symbol, timeframe, zone)?.bars ?? [];
  const first = live[0]?.time ?? Number.POSITIVE_INFINITY;
  return [...files.filter((bar) => bar.time < first), ...live];
}

const data: SymbolData[] = (strategy.symbols ?? []).map((symbol) => ({
  symbol,
  bars: Object.fromEntries(TIMEFRAMES.map((timeframe) => [timeframe, joined(symbol, timeframe)])) as Record<Timeframe, Bar[]>,
}));
// Up to the close of the last hourly candle every instrument has.
const end = Math.min(...data.map((own) => (own.bars.H1.at(-1)?.time ?? 0) + 3_600_000));
// Months of trading before the window, so that a position open at its start is there.
const start = from.minus({ months: 3 }).toMillis();
const result = runBacktest({ data, strategy, span: { start, end }, config, options: { costMultiplier: 1 } });

console.log(`${strategy.name}: days from ${from.toFormat("dd.LL.yyyy")} to ${server(end)} server time (Europe/Athens)`);
const recent = result.trades.filter((trade) => trade.exitTime >= from.toMillis() || trade.entryTime >= from.toMillis());
if (recent.length === 0) console.log("  no trade entered or left in these days");
for (const trade of recent) {
  const open = trade.exitReason === "end-of-data";
  // The decision is the last daily close before the entry day (the engine's signalTime is when the held order went out).
  const entryDay = DateTime.fromMillis(trade.entryTime, { zone }).startOf("day").toMillis();
  const daily = data.find((own) => own.symbol === trade.symbol)?.bars.D1 ?? [];
  const decided = daily.filter((bar) => bar.time < entryDay).at(-1);
  console.log(
    `  ${trade.symbol} ${trade.direction}: signal at the close of ${decided === undefined ? "?" : formatInZone(decided.time, zone, "dd.LL.yyyy")}, ` +
      `in ${server(trade.entryTime)} (Tashkent ${tashkent(trade.entryTime)}) at ${trade.entryPrice.toFixed(2)}, stop ${trade.stopLoss.toFixed(2)}; ` +
      (open
        ? `STILL OPEN at ${trade.exitPrice.toFixed(2)}, ${trade.rMultiple >= 0 ? "+" : ""}${trade.rMultiple.toFixed(2)} R so far`
        : `out ${server(trade.exitTime)} (Tashkent ${tashkent(trade.exitTime)}) at ${trade.exitPrice.toFixed(2)} by ${trade.exitReason}, ${trade.rMultiple >= 0 ? "+" : ""}${trade.rMultiple.toFixed(2)} R after costs`),
  );
}
const skipped = result.skipped.filter((skip) => skip.signalTime >= from.toMillis());
for (const skip of skipped) console.log(`  skipped ${skip.symbol} ${skip.direction} at ${server(skip.signalTime)}: ${skip.reason} ${skip.detail}`);

// Nasdaq: the daily feed, the same rules, entry and exit at the day's open (TZ 17.20).
const feedDir = defaultFeedDir();
if (feedDir !== null) {
  try {
    const meta = JSON.parse(readFileSync(path.join(feedDir, "feed.json"), "utf8")) as { symbols: { symbol: string; file: string; dayOpen: boolean }[] };
    const nasdaq = meta.symbols.find((own) => own.symbol === "USTEC" || own.symbol === "NDX100" || own.symbol === "NAS100");
    if (nasdaq !== undefined) {
      const all = parseMt5Csv(decodeMt5File(readFileSync(path.join(feedDir, nasdaq.file))), { timeframe: "D1", toUtc: createServerTimeConverter(zone) }).bars;
      const bars = nasdaq.dayOpen ? all.slice(0, -1) : all;
      const spec: SymbolSpec = { symbol: nasdaq.symbol, digits: 2, point: 0.01, pip: 0.1, contractSize: 1, usdSide: "quote" };
      const replay = replayDaily(rsi2ReversionIndexD1, nasdaq.symbol, spec, zone, bars);
      const trades = replay.trades.filter((trade) => trade.exitTime >= from.toMillis() || trade.entryTime >= from.toMillis());
      console.log(`Nasdaq (${nasdaq.symbol}, not in the strategy's list; daily candles, entry at the day's open): ${trades.length === 0 ? "no trade in these days" : ""}`);
      for (const trade of trades) {
        console.log(`  ${trade.direction}: in ${formatInZone(trade.entryTime, zone, "dd.LL.yyyy")} at ${trade.entryPrice.toFixed(2)}, out ${formatInZone(trade.exitTime, zone, "dd.LL.yyyy")} by ${trade.exitReason}, ${trade.r >= 0 ? "+" : ""}${trade.r.toFixed(2)} R before costs`);
      }
      console.log(`  now: ${replay.state.kind}`);
    }
  } catch (error) {
    console.log(`Nasdaq: feed not readable (${(error as Error).message})`);
  }
}
