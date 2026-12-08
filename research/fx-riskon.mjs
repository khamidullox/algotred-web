// Risk currencies on the days of the confirmed index rule (TZ 17.65). Dev only:
// nothing after 2021-12-08 is read.
//
// The signals are the saved dev trades of Rsi2ReversionIndexD1At9Tashkent
// (entry and exit at 04:00 UTC). A bought index means the "risk" side of each
// pair is bought, a sold index means it is sold. Pairs: AUDJPY, NZDJPY, CADJPY
// (built from two dollar pairs on the same hour), AUDUSD, NZDUSD, USDJPY. The
// basket is the mean of the six on a signal.
//
// Windows: "index" (out when the index trade is out), and 1, 3, 5 trading days
// (out at the same hour). Two signal sets: US500 only, and all three indices.
// One position per pair and cell: a signal while a position is open is skipped.
//
// Costs from the config: half the spread of the hourly bar (not below the
// floor) on every fill of every leg, slippage and commission on every leg,
// swaps of both legs for every night, three on Wednesday. The control draws,
// for every real trade, a random dev trading day with the same entry hour,
// hold length and side; 2000 sets.
//
// Usage: node research/fx-riskon.mjs           the grid
//        node research/fx-riskon.mjs detail    the decision cell by pair and by year
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08";
const RUN = "reports/dev/2026-11-27_09-22-09_Rsi2ReversionIndexD1At9Tashkent/trades.csv";
const LEGS = {
  AUDJPY: [["AUDUSD", 1], ["USDJPY", 1]],
  NZDJPY: [["NZDUSD", 1], ["USDJPY", 1]],
  CADJPY: [["USDCAD", -1], ["USDJPY", 1]],
  AUDUSD: [["AUDUSD", 1]],
  NZDUSD: [["NZDUSD", 1]],
  USDJPY: [["USDJPY", 1]],
};
const PAIRS = Object.keys(LEGS);
const WINDOWS = ["index", 1, 3, 5];
const SETS = { US500: (s) => s === "US500", all: () => true };
const REPEATS = 2000;

const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
function tOf(xs) {
  if (xs.length < 3) return NaN;
  const m = mean(xs);
  const sd = Math.sqrt(mean(xs.map((x) => (x - m) ** 2)) * (xs.length / (xs.length - 1)));
  return sd === 0 ? NaN : m / (sd / Math.sqrt(xs.length));
}
const f = (x, d = 1) => (!Number.isFinite(x) ? "n/a" : (x >= 0 ? "+" : "") + x.toFixed(d));
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const dayNumber = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400e3;
const weekdayOf = (day) => (day + 4) % 7;

// ------------------------------------------------------------------ hourly bars of the dollar pairs, keyed "YYYY-MM-DD HH:00" by the server
function loadLeg(symbol) {
  const own = config.symbols[symbol];
  const point = 10 ** -own.digits, pip = point * 10;
  const floor = own.minSpreadPoints ?? config.costs.minSpreadPoints;
  const commission = (own.commissionPerLotRoundTrip ?? config.costs.commissionPerLotRoundTrip) / own.contractSize;
  const usdBase = own.usdSide === "base";
  const bars = new Map();
  const lines = readFileSync(`${config.dataDir}/${symbol}_H1.csv`, "utf8").split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].split("\t");
    if (p.length < 9) continue;
    const date = p[0].replaceAll(".", "-");
    if (date > TO) break; // nothing after the end of dev is read
    const open = +p[2];
    bars.set(`${date} ${p[1].slice(0, 5)}`, { open, half: (Math.max(+p[8], floor) * point) / 2 / open });
  }
  return {
    symbol, bars,
    fixed: (price) => (2 * config.costs.slippagePips * pip + (usdBase ? commission * price : commission)) / price,
    swapLong: own.swapLongPips * pip, swapShort: own.swapShortPips * pip,
  };
}
const LEG = Object.fromEntries(["AUDUSD", "NZDUSD", "USDCAD", "USDJPY"].map((s) => [s, loadLeg(s)]));

/** Rollovers between two server dates: one for the end of every weekday, three for the end of Wednesday. */
function nights(a, b) {
  let n = 0;
  for (let d = dayNumber(a); d < dayNumber(b); d++) { const wd = weekdayOf(d); if (wd >= 1 && wd <= 5) n += wd === 3 ? 3 : 1; }
  return n;
}
/** One pair from server time a to server time b on the risk side times dir: move, costs, swaps in basis points; null when a bar is missing. */
function priced(pair, a, b, dir) {
  let bp = 0, cost = 0, swap = 0;
  for (const [symbol, sign] of LEGS[pair]) {
    const L = LEG[symbol], x = L.bars.get(a), y = L.bars.get(b);
    if (!x || !y) return null;
    const side = sign * dir;
    bp += side * Math.log(y.open / x.open) * 1e4;
    cost += (x.half + y.half + L.fixed(x.open)) * 1e4;
    swap += ((-(side > 0 ? L.swapLong : L.swapShort) * nights(a.slice(0, 10), b.slice(0, 10))) / x.open) * 1e4;
  }
  return { bp, cost, swap };
}

// ------------------------------------------------------------------ trading hours: the server hours that have a bar in every leg
const HOURS = [...LEG.USDJPY.bars.keys()].filter((k) => ["AUDUSD", "NZDUSD", "USDCAD"].every((s) => LEG[s].bars.has(k)));
const HOUR_INDEX = new Map(HOURS.map((k, i) => [k, i]));
/** The same server hour k trading days later (the first day that has that hour). */
function later(key, k) {
  const hour = key.slice(11), dates = [];
  let day = dayNumber(key.slice(0, 10));
  for (let tries = 0; dates.length < k && tries < 20; tries++) {
    day++;
    const d = new Date(day * 86400e3).toISOString().slice(0, 10);
    if (HOUR_INDEX.has(`${d} ${hour}`)) dates.push(d);
  }
  return dates.length === k ? `${dates.at(-1)} ${hour}` : null;
}

// ------------------------------------------------------------------ the index trades
const lines = readFileSync(RUN, "utf8").split(/\r?\n/).filter((l) => l.trim() !== "");
const head = lines[0].split(",");
const col = (name) => head.indexOf(name);
const INDEX_TRADES = lines.slice(1).map((l) => {
  const c = l.split(",");
  return { symbol: c[col("symbol")], dir: c[col("direction")] === "BUY" ? 1 : -1, entry: c[col("entry_server")], exit: c[col("exit_server")] };
}).filter((t) => t.exit.slice(0, 10) <= TO).sort((a, b) => a.entry.localeCompare(b.entry));

/** The trades of one pair in one cell: [{entry, exit, dir, bp, cost, swap}], one position at a time. */
function tradesOf(pair, set, window) {
  const out = [];
  let busyUntil = "";
  for (const t of INDEX_TRADES) {
    if (!SETS[set](t.symbol) || t.entry < busyUntil) continue;
    const exit = window === "index" ? t.exit : later(t.entry, window);
    if (!exit) continue;
    const p = priced(pair, t.entry, exit, t.dir);
    if (!p) continue;
    out.push({ entry: t.entry, exit, dir: t.dir, ...p });
    busyUntil = exit;
  }
  return out;
}
/** Basket: per signal entry, the mean of the pairs that traded it. */
function basketOf(byPair) {
  const m = new Map();
  for (const pair of PAIRS) for (const t of byPair[pair]) {
    if (!m.has(t.entry)) m.set(t.entry, { entry: t.entry, exit: t.exit, dir: t.dir, list: [] });
    m.get(t.entry).list.push(t);
  }
  return [...m.values()].map((b) => ({ entry: b.entry, exit: b.exit, dir: b.dir, n: b.list.length, bp: mean(b.list.map((t) => t.bp)), cost: mean(b.list.map((t) => t.cost)), swap: mean(b.list.map((t) => t.swap)) }))
    .sort((a, b) => a.entry.localeCompare(b.entry));
}

// ------------------------------------------------------------------ control: random days, same hour, hold length (in hours of the list) and side
let seed = 20261208;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
function control(basket) {
  // the hold of each real trade as a number of trading days between entry and exit at the entry hour (exit may be at another hour: keep calendar distance in list positions)
  const holds = basket.map((t) => [HOUR_INDEX.get(t.entry), HOUR_INDEX.get(t.exit), t.dir]).filter(([a, b]) => a !== undefined && b !== undefined);
  const real = mean(basket.map((t) => t.bp));
  let beaten = 0;
  const means = [];
  for (let r = 0; r < REPEATS; r++) {
    const xs = [];
    for (const [a, b, dir] of holds) {
      const len = b - a, hour = HOURS[a].slice(11);
      let k, tries = 0;
      do { k = Math.floor(rnd() * (HOURS.length - len)); tries++; } while (HOURS[k].slice(11) !== hour && tries < 500);
      const xsPair = PAIRS.map((pair) => priced(pair, HOURS[k], HOURS[k + len], dir)).filter(Boolean);
      if (xsPair.length > 0) xs.push(mean(xsPair.map((p) => p.bp)));
    }
    const m = mean(xs);
    means.push(m);
    if (real > m) beaten++;
  }
  return { share: beaten / REPEATS, randomMean: mean(means) };
}

function row(label, ts) {
  const net = ts.map((t) => t.bp - t.cost - t.swap), noSwap = ts.map((t) => t.bp - t.cost);
  const half = Math.floor(ts.length / 2);
  return [
    pad(label, 9), lpad(ts.length, 4),
    lpad(f(mean(ts.map((t) => t.bp))), 7), lpad(f(tOf(ts.map((t) => t.bp)), 2), 6),
    lpad(f(mean(ts.map((t) => t.cost))), 6), lpad(f(mean(ts.map((t) => t.swap))), 6),
    lpad(f(mean(noSwap)), 7), lpad(f(mean(net)), 7), lpad(f(tOf(net), 2), 6),
    lpad(f(mean(ts.slice(0, half).map((t) => t.bp))), 7), lpad(f(mean(ts.slice(half).map((t) => t.bp))), 7),
  ].join(" ");
}
const HEAD = [pad("pair", 9), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 6), lpad("swap", 6), lpad("noSwap", 7), lpad("net", 7), lpad("tNet", 6), lpad("half1", 7), lpad("half2", 7)].join(" ");

const mode = process.argv[2] ?? "grid";
console.log(`index trades on dev used: ${INDEX_TRADES.length} (exit not after ${TO}); hours with all legs: ${HOURS.length}`);
console.log("bp = move on the risk side before costs, basis points of the price; cost = spread, slippage, commission of all legs; swap = swaps of all legs (positive = paid); net = bp - cost - swap; t by trades; halves by time, before costs\n");

for (const set of Object.keys(SETS)) for (const window of WINDOWS) {
  const decision = set === "all" && window === "index";
  if (mode === "detail" && !decision) continue;
  const byPair = Object.fromEntries(PAIRS.map((p) => [p, tradesOf(p, set, window)]));
  const basket = basketOf(byPair);
  const c = control(basket);
  console.log(`== set ${set}, window ${window}${decision ? "   <- decision cell" : ""}`);
  console.log(HEAD);
  for (const p of PAIRS) console.log(row(p, byPair[p]));
  console.log(row("basket", basket));
  const months = basket.length > 1 ? (dayNumber(basket.at(-1).entry.slice(0, 10)) - dayNumber(basket[0].entry.slice(0, 10))) / 30.4375 : NaN;
  console.log(`control: the real basket beats ${(c.share * 100).toFixed(1)}% of ${REPEATS} random sets before costs (random mean ${f(c.randomMean)} bp); signals a month ${f(basket.length / months, 2)}; pairs positive after costs ${PAIRS.filter((p) => mean(byPair[p].map((t) => t.bp - t.cost - t.swap)) > 0).length} of 6\n`);
  if (mode === "detail") {
    const years = new Map();
    for (const t of basket) { const y = t.entry.slice(0, 4); if (!years.has(y)) years.set(y, []); years.get(y).push(t); }
    console.log("by year (basket):");
    console.log(HEAD);
    for (const [y, ts] of years) console.log(row(y, ts));
    console.log("\nby side of the index:");
    console.log(HEAD);
    console.log(row("buy", basket.filter((t) => t.dir > 0)));
    console.log(row("sell", basket.filter((t) => t.dir < 0)));
  }
}
