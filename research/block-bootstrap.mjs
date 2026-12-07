// The confidence interval of the confirmed rule when its trades are not taken
// as independent (TZ 17.54). The report's bootstrap reshuffles single trades;
// the trades of Rsi2ReversionIndexD1 come in bunches, because the indices fall
// together. Here whole calendar weeks, and whole months, of entries are
// reshuffled with all their trades. Only the saved runs are read.
// Usage: node research/block-bootstrap.mjs [strategy name]
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const NAME = process.argv[2] ?? "Rsi2ReversionIndexD1";
const REPEATS = 10000;
const DAY = 86_400_000;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function load(dataset) {
  const dir = path.join("reports", dataset);
  const folder = readdirSync(dir).filter((item) => item.endsWith(`_${NAME}`)).sort().at(-1);
  if (folder === undefined) throw new Error(`no saved run of ${NAME} on ${dataset}`);
  return JSON.parse(readFileSync(path.join(dir, folder, "run.json"), "utf8")).trades.map((trade) => ({ time: trade.entryTime, r: trade.rMultiple }));
}

// 1970-01-01 was a Thursday: three days on, the weeks start on Monday.
const weekOf = (trade) => Math.floor((trade.time / DAY + 3) / 7);
const monthOf = (trade) => new Date(trade.time).toISOString().slice(0, 7);

/** Groups of trades that are drawn together. */
function blocks(trades, keyOf) {
  const map = new Map();
  for (const trade of trades) map.set(keyOf(trade), [...(map.get(keyOf(trade)) ?? []), trade.r]);
  return [...map.values()];
}

/** The mean of a resample of whole blocks: the sum of R over the number of trades drawn. */
function interval(groups, seed) {
  const random = mulberry32(seed);
  const means = [];
  for (let repeat = 0; repeat < REPEATS; repeat++) {
    let sum = 0, count = 0;
    for (let draw = 0; draw < groups.length; draw++) {
      const group = groups[Math.floor(random() * groups.length)];
      for (const r of group) sum += r;
      count += group.length;
    }
    means.push(sum / count);
  }
  means.sort((a, b) => a - b);
  return {
    low: means[Math.floor(0.025 * REPEATS)],
    high: means[Math.ceil(0.975 * REPEATS) - 1],
    notAbove: means.filter((value) => value <= 0).length / REPEATS,
  };
}

const signed = (value) => `${value >= 0 ? "+" : ""}${value.toFixed(3)}`;
const show = (result) => `${signed(result.low)} .. ${signed(result.high)}  (at or under zero in ${(100 * result.notAbove).toFixed(1)}% of draws)`;

const sets = { dev: load("dev"), test: load("test"), holdout: load("holdout") };
sets["test + holdout"] = [...sets.test, ...sets.holdout];
sets["all three"] = [...sets.dev, ...sets.test, ...sets.holdout];

console.log(`${NAME}: 95% interval of the mean R after costs, ${REPEATS} draws`);
for (const [name, trades] of Object.entries(sets)) {
  const mean = trades.reduce((sum, trade) => sum + trade.r, 0) / trades.length;
  const weeks = blocks(trades, weekOf);
  const months = blocks(trades, monthOf);
  console.log(`${name}: ${trades.length} trades in ${weeks.length} weeks and ${months.length} months, mean R ${signed(mean)}; most trades in one week ${Math.max(...weeks.map((group) => group.length))}`);
  console.log(`  single trades:   ${show(interval(trades.map((trade) => [trade.r]), 1))}`);
  console.log(`  blocks of weeks: ${show(interval(weeks, 1))}`);
  console.log(`  blocks of months: ${show(interval(months, 1))}`);
}
