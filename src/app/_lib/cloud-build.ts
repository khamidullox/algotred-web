// Builds at home what goes to the online site besides the snapshot (TZ 17.60):
// the terminal's candles for the "Chart" page and the saved reports for the
// "Reports" page. Server-side and home-side only: it reads files.
//
// Candles: only the ones the MT5 indicator passed on, only after the end of the
// hidden holdout set, the newest CLOUD_MAX_BARS of every series. The project's
// own exports in the data folder never leave the computer.
// Reports: report.json of every run, with the news section worked out here for
// older reports. run.json (the trades) stays home: the candles online do not
// cover the periods of the runs.
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { DATASETS, symbolNames, type Config, type Dataset } from "../../config";
import { eventsBetween, symbolCurrencies } from "../../data/calendar";
import { symbolSpec } from "../../engine/symbols";
import { CLOUD_MAX_BARS, CLOUD_TIMEFRAMES, type CloudCandles, type CloudReportItem, type CloudReports, type CloudRow } from "./cloud-data";
import type { NewsItem } from "./api-types";
import { getChartCalendar, getHoldoutRange } from "./data-store";
import { getLiveSeries } from "./live-series";
import type { FeedRead } from "../../signals/terminal-feed";
import { chartMoney } from "./chart-contracts";
import { isRunId, listRuns, newsForRun, readReport } from "./reports-store";

/** The candles to send, or null when the hidden set is unknown: then nothing is sent at all. */
export function buildCloudCandles(config: Config, liveDir: string | null, now: number, feed: FeedRead = { kind: "absent" }): CloudCandles | null {
  const hidden = getHoldoutRange(config);
  if (hidden === null) return null;
  const zone = config.brokerTimeZone;
  const symbols: CloudCandles["symbols"][number][] = [];
  const money = chartMoney(config, feed);
  for (const symbol of symbolNames(config)) {
    const series: Partial<Record<(typeof CLOUD_TIMEFRAMES)[number], CloudRow[]>> = {};
    for (const timeframe of CLOUD_TIMEFRAMES) {
      const bars = getLiveSeries(liveDir, symbol, timeframe, zone)?.bars ?? [];
      const after = bars.filter((bar) => bar.time >= hidden.end).slice(-CLOUD_MAX_BARS);
      if (after.length === 0) continue;
      series[timeframe] = after.map((bar): CloudRow => [bar.time / 1000, bar.open, bar.high, bar.low, bar.close, bar.tickVolume, bar.spreadPoints]);
    }
    const contract = money.contracts[symbol];
    if (Object.keys(series).length > 0) symbols.push({ symbol, digits: symbolSpec(config, symbol).digits, ...(contract === undefined ? {} : { contract }), series });
  }
  // The news the chart can show: important and medium, exact time, after the hidden set (TZ 17.61).
  const currencies = [...new Set(symbols.flatMap((item) => symbolCurrencies(item.symbol)))];
  const news = eventsBetween(getChartCalendar(config, liveDir).events, hidden.end, Number.POSITIVE_INFINITY, {
    currencies,
    minImportance: "MODERATE",
  }).map(
    (event): NewsItem => ({
      time: event.time / 1000,
      currency: event.currency,
      code: event.code,
      name: event.name,
      importance: event.importance,
      unit: event.unit,
      multiplier: event.multiplier,
      actual: event.actual,
      forecast: event.forecast,
      previous: event.previous,
    }),
  );
  return { version: 1, pushedAt: now, zone, hiddenFrom: hidden.start, hiddenTo: hidden.end, symbols, news, account: money.account };
}

/**
 * What the saved reports are, read from the disk without opening them: the
 * runs and the size and time of their files. Looked at every minute; the
 * reports are built only when it changes.
 */
export function reportsFingerprint(config: Config): string {
  const parts: string[] = [];
  for (const dataset of DATASETS as readonly Dataset[]) {
    const directory = path.resolve(config.reportsDir, dataset);
    if (!existsSync(directory)) continue;
    for (const name of readdirSync(directory).sort()) {
      const id = `${dataset}/${name}`;
      if (!isRunId(id)) continue;
      for (const file of ["run.json", "report.json"]) {
        try {
          const stat = statSync(path.join(directory, name, file));
          parts.push(`${id}/${file}:${stat.size}:${Math.round(stat.mtimeMs)}`);
        } catch {
          // A run without that file.
        }
      }
    }
  }
  return parts.join("|");
}

export function buildCloudReports(config: Config, now: number): CloudReports {
  const items: CloudReportItem[] = listRuns(config).map((summary) => {
    const report = readReport(config, summary.id);
    const news = report === null ? null : (report.news ?? newsForRun(config, summary.id));
    return { summary, report, news };
  });
  return { version: 1, pushedAt: now, items };
}

export function pack(value: unknown): Buffer {
  return gzipSync(JSON.stringify(value), { level: 9 });
}
