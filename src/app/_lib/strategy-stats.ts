// How the rule the customer trades by hand did on the two check periods, for
// the tiles and the curve of the "Signals" page. Server-side only: reads the
// saved runs of Rsi2ReversionIndexD1At9Tashkent on `test` and `holdout`
// (TZ 17.49). Nothing is run here. `dev`, the period the rule was found on, is
// left out on purpose: these are the numbers on data the rule had not seen.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Config } from "../../config";
import type { BacktestResult } from "../../engine/types";
import { rsi2ReversionIndexD1At9Tashkent } from "../../strategies/rsi2-reversion-d1";

const DATASETS = ["test", "holdout"] as const;
const YEAR_MS = 365.25 * 86_400_000;

export interface StrategyStats {
  readonly strategy: string;
  /** The span of the two check periods, UTC ms. */
  readonly from: number;
  readonly to: number;
  /** Where `holdout` begins, UTC ms: drawn as a mark on the curve. */
  readonly holdoutFrom: number;
  readonly trades: number;
  readonly wins: number;
  /** All in R after costs. */
  readonly meanR: number;
  readonly sumR: number;
  readonly avgWinR: number;
  readonly avgLossR: number;
  /** The deepest fall of the running sum from its earlier peak, a positive number. */
  readonly maxDrawdownR: number;
  readonly tradesPerYear: number;
  /** The running sum of R after each trade, by exit time. */
  readonly curve: readonly { readonly time: number; readonly sum: number }[];
}

let cache: { key: string; stats: StrategyStats | null } | null = null;

function latestRun(reportsDir: string, dataset: string, name: string): string | null {
  const dir = path.join(reportsDir, dataset);
  if (!existsSync(dir)) return null;
  const folder = readdirSync(dir).filter((item) => item.endsWith(`_${name}`)).sort().at(-1);
  return folder === undefined ? null : path.join(dir, folder, "run.json");
}

/** Null when a saved run of either period is missing. */
export function loadStrategyStats(config: Config): StrategyStats | null {
  const name = rsi2ReversionIndexD1At9Tashkent.name;
  const files = DATASETS.map((dataset) => latestRun(config.reportsDir, dataset, name));
  if (files.some((file) => file === null)) return null;
  const key = (files as string[]).map((file) => `${file}:${statSync(file).mtimeMs}`).join("|");
  if (cache?.key === key) return cache.stats;

  const runs = (files as string[]).map((file) => JSON.parse(readFileSync(file, "utf8")) as BacktestResult);
  const trades = runs.flatMap((run) => run.trades).sort((a, b) => a.exitTime - b.exitTime);
  const [test, holdout] = runs as [BacktestResult, BacktestResult];
  let stats: StrategyStats | null = null;
  if (trades.length > 0) {
    const rs = trades.map((trade) => trade.rMultiple);
    const wins = rs.filter((value) => value > 0);
    const losses = rs.filter((value) => value <= 0);
    const mean = (values: readonly number[]): number => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);
    let sum = 0, peak = 0, drawdown = 0;
    const curve = trades.map((trade) => {
      sum += trade.rMultiple;
      peak = Math.max(peak, sum);
      drawdown = Math.max(drawdown, peak - sum);
      return { time: trade.exitTime, sum };
    });
    const from = test.span.start;
    const to = holdout.span.end;
    stats = {
      strategy: name,
      from,
      to,
      holdoutFrom: holdout.span.start,
      trades: rs.length,
      wins: wins.length,
      meanR: mean(rs),
      sumR: sum,
      avgWinR: mean(wins),
      avgLossR: mean(losses),
      maxDrawdownR: drawdown,
      tradesPerYear: rs.length / ((to - from) / YEAR_MS),
      curve,
    };
  }
  cache = { key, stats };
  return stats;
}
