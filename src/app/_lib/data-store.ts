// Server-side access to the data files for pages and route handlers.
// Nothing here computes anything about the market: it reads files and calls the engine.
import { statSync } from "node:fs";
import type { Config, SymbolName, Timeframe } from "../../config";
import { joinCalendars, readCalendar, type CalendarInput } from "../../data/calendar";
import { allSeries, seriesFileName, seriesFilePath } from "../../data/files";
import { readSeriesInput, type SeriesInput } from "../../data/load";
import { splitCommonRange, SplitError } from "../../data/split";
import type { SeriesId } from "../../data/types";
import { validateData, type ValidationReport } from "../../data/validate";
import { defaultLiveDir, getLiveCalendar } from "./live-series";

export interface SeriesFile {
  symbol: SymbolName;
  timeframe: Timeframe;
  file: string;
  present: boolean;
  sizeBytes: number;
  modifiedMs: number;
}

function signature(config: Config, id: SeriesId): string {
  try {
    const stat = statSync(seriesFilePath(config, id));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

export function listSeriesFiles(config: Config): SeriesFile[] {
  return allSeries(config).map((id) => {
    const base = {
      symbol: id.symbol,
      timeframe: id.timeframe,
      file: seriesFileName(id),
    };
    try {
      const stat = statSync(seriesFilePath(config, id));
      return {
        ...base,
        present: true,
        sizeBytes: stat.size,
        modifiedMs: stat.mtimeMs,
      };
    } catch {
      return { ...base, present: false, sizeBytes: 0, modifiedMs: 0 };
    }
  });
}

// Parsing a 12-year M15 file takes about a second, so the last few results are
// kept while the file on disk is unchanged.
const MAX_CACHED_SERIES = 2;
const seriesCache = new Map<string, { key: string; input: SeriesInput }>();

export function getSeries(config: Config, id: SeriesId): SeriesInput {
  const name = seriesFileName(id);
  const key = `${config.brokerTimeZone}|${signature(config, id)}`;
  const cached = seriesCache.get(name);
  if (cached?.key === key) {
    return cached.input;
  }
  const input = readSeriesInput(config, id);
  seriesCache.delete(name);
  seriesCache.set(name, { key, input });
  while (seriesCache.size > MAX_CACHED_SERIES) {
    const oldest = seriesCache.keys().next().value;
    if (oldest === undefined) break;
    seriesCache.delete(oldest);
  }
  return input;
}

// The calendar takes a second or two to parse: kept while the file is unchanged.
let calendarCache: { key: string; calendar: CalendarInput } | null = null;

export function getCalendar(config: Config): CalendarInput {
  const file = config.calendar?.file;
  let key = "none";
  if (file !== undefined) {
    try {
      const stat = statSync(file);
      key = `${file}|${stat.mtimeMs}:${stat.size}|${config.calendar?.exportOffsetHours ?? ""}`;
    } catch {
      key = `${file}|missing`;
    }
  }
  if (calendarCache?.key === key) return calendarCache.calendar;
  const calendar = readCalendar(config);
  calendarCache = { key, calendar };
  return calendar;
}

/**
 * The calendar the chart shows (TZ 17.61): the project's export joined with
 * the fresh news the MT5 indicator writes since 1.50. Backtests and reports
 * keep to getCalendar: the project's export only.
 */
export function getChartCalendar(config: Config, liveDir: string | null = defaultLiveDir()): CalendarInput {
  const project = getCalendar(config);
  const fresh = getLiveCalendar(liveDir);
  if (fresh.length === 0) return project;
  return { file: project.file, events: joinCalendars(project.events, fresh) };
}

let reportCache: { key: string; report: ValidationReport } | null = null;

export function getValidationReport(config: Config): ValidationReport {
  const key = [
    config.brokerTimeZone,
    config.dataDir,
    ...allSeries(config).map((id) => signature(config, id)),
  ].join("|");
  if (reportCache?.key === key) {
    return reportCache.report;
  }
  const report = validateData(config);
  reportCache = { key, report };
  return report;
}

/**
 * The hidden holdout set [start, end), UTC ms, from the validated D1/H1/M15
 * files; null when the split is unknown (TZ section 6). Charts never show it.
 */
export function getHoldoutRange(config: Config): { start: number; end: number } | null {
  const report = getValidationReport(config);
  if (report.commonRange === null) return null;
  try {
    const split = splitCommonRange(report.commonRange, config.brokerTimeZone, config.datasets);
    return { start: split.holdout.start, end: split.holdout.end };
  } catch (error) {
    if (error instanceof SplitError) return null;
    throw error;
  }
}
