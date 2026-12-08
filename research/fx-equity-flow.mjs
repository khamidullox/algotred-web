// Whose stock market beat the American one: fund rebalancing and the currency
// (TZ 17.67; Hau and Rey, 2006). Dev only: nothing after 2021-12-08 is read.
//
// For each pair a foreign index in its own currency against the S&P 500:
// EURUSD - EU50, GBPUSD - UK100, USDJPY - JP225, AUDUSD - AUS200.
// R = log growth of the foreign index over L trading days of the S&P 500 minus
// that of the S&P 500 (the foreign close is the last one not after the date).
// z = R / standard deviation of R over the 250 days before (at least 120).
// z >= Z: the foreign currency is sold; z <= -Z: bought ("main" side, from the
// source). The other side with its own swaps. Entry the next server trading
// day at 04:00 UTC, out at the same hour H trading days later; one position
// per pair and cell. Costs as in fx-riskon.mjs. Control: the signal dates of
// each pair shifted in time by 130 trading days or more (circular), 1000 shifts.
//
// Usage: node research/fx-equity-flow.mjs [pairs]
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08", FROM = "2015-02-02";
/** pair -> [foreign index, side of the pair when the foreign currency is bought] */
const PAIRS = { EURUSD: ["EU50", 1], GBPUSD: ["UK100", 1], USDJPY: ["JP225", -1], AUDUSD: ["AUS200", 1] };
const LS = [5, 20, 60], ZS = [1, 2], HS = [5, 20];
const USUAL = 250, MIN_USUAL = 120, MIN_SHIFT = 130, REPEATS = 1000;

const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sdOf = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)) * (xs.length / (xs.length - 1))); };
function tOf(xs) { if (xs.length < 3) return NaN; const sd = sdOf(xs); return sd === 0 ? NaN : mean(xs) / (sd / Math.sqrt(xs.length)); }
const f = (x, d = 1) => (!Number.isFinite(x) ? "n/a" : (x >= 0 ? "+" : "") + x.toFixed(d));
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const dayNumber = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400e3;
const weekdayOf = (day) => (day + 4) % 7;
const dateOf = (day) => new Date(day * 86400e3).toISOString().slice(0, 10);

// ------------------------------------------------------------------ hourly bars of the pairs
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
    bars,
    fixed: (price) => (2 * config.costs.slippagePips * pip + (usdBase ? commission * price : commission)) / price,
    swapLong: own.swapLongPips * pip, swapShort: own.swapShortPips * pip,
  };
}
const LEG = Object.fromEntries(Object.keys(PAIRS).map((s) => [s, loadLeg(s)]));
function nights(a, b) {
  let n = 0;
  for (let d = dayNumber(a); d < dayNumber(b); d++) { const wd = weekdayOf(d); if (wd >= 1 && wd <= 5) n += wd === 3 ? 3 : 1; }
  return n;
}
/** The pair from server time a to b, side +1 = buy the pair: move, cost, swap in bp; null when a bar is missing. */
function priced(pair, a, b, side) {
  const L = LEG[pair], x = L.bars.get(a), y = L.bars.get(b);
  if (!x || !y) return null;
  return {
    bp: side * Math.log(y.open / x.open) * 1e4,
    cost: (x.half + y.half + L.fixed(x.open)) * 1e4,
    swap: ((-(side > 0 ? L.swapLong : L.swapShort) * nights(a.slice(0, 10), b.slice(0, 10))) / x.open) * 1e4,
  };
}
const serverClock = new Intl.DateTimeFormat("sv-SE", { timeZone: config.brokerTimeZone, hour: "2-digit", hourCycle: "h23" });
const entryHour = (date) => `${serverClock.format(new Date(`${date}T04:00:00Z`)).slice(0, 2)}:00`;
function entryAfter(pair, d) {
  let day = dayNumber(d);
  for (let tries = 0; tries < 10; tries++) {
    day++;
    const date = dateOf(day), key = `${date} ${entryHour(date)}`;
    if (LEG[pair].bars.has(key)) return key;
  }
  return null;
}
function later(pair, key, k) {
  const hour = key.slice(11), dates = [];
  let day = dayNumber(key.slice(0, 10));
  for (let tries = 0; dates.length < k && tries < 60; tries++) {
    day++;
    const d = dateOf(day);
    if (LEG[pair].bars.has(`${d} ${hour}`)) dates.push(d);
  }
  return dates.length === k ? `${dates.at(-1)} ${hour}` : null;
}

// ------------------------------------------------------------------ indices
function loadIndex(name) {
  return readFileSync(`data/raw/research-yahoo/${name}_D1.csv`, "utf8").split(/\r?\n/).slice(1).filter((l) => l.trim() !== "")
    .map((l) => { const c = l.split("\t"); return { date: c[0].replaceAll(".", "-"), close: +c[4] }; })
    .filter((r) => r.date <= TO); // nothing after the end of dev is read
}
const SPX = loadIndex("SPXCASH");
/** The last close of a series not after each S&P date. */
function aligned(series) {
  const out = [];
  let j = 0;
  for (const r of SPX) {
    while (j + 1 < series.length && series[j + 1].date <= r.date) j++;
    out.push(series[j].date <= r.date ? series[j].close : NaN);
  }
  return out;
}
const FOREIGN = Object.fromEntries(Object.entries(PAIRS).map(([pair, [index]]) => [pair, aligned(loadIndex(index))]));
const firstTrade = SPX.findIndex((r) => r.date >= FROM);

/** z for every S&P date index (NaN before enough history). */
function zSeries(pair, L) {
  const fx = FOREIGN[pair];
  const R = SPX.map((r, i) => (i < L ? NaN : Math.log(fx[i] / fx[i - L]) - Math.log(r.close / SPX[i - L].close)));
  return R.map((x, i) => {
    const past = R.slice(Math.max(0, i - USUAL), i).filter(Number.isFinite);
    return past.length < MIN_USUAL || !Number.isFinite(x) ? NaN : x / sdOf(past);
  });
}
/** Signals: [S&P date index, side of the pair for the "main" reading]. */
function signalsOf(pair, L, Z) {
  const z = zSeries(pair, L), foreignBuy = PAIRS[pair][1], out = [];
  for (let i = firstTrade; i < SPX.length; i++) {
    if (z[i] >= Z) out.push([i, -foreignBuy]);
    else if (z[i] <= -Z) out.push([i, foreignBuy]);
  }
  return out;
}
function tradesFrom(pair, signals, H, flip, shift = 0) {
  const n = SPX.length - firstTrade, out = [];
  const moved = shift === 0 ? signals : signals.map(([i, s]) => [firstTrade + ((i - firstTrade + shift) % n), s]).sort((a, b) => a[0] - b[0]);
  let busyUntil = "";
  for (const [i, side] of moved) {
    const entry = entryAfter(pair, SPX[i].date);
    if (!entry || entry < busyUntil) continue;
    const exit = later(pair, entry, H);
    if (!exit) continue;
    const p = priced(pair, entry, exit, side * flip);
    if (!p) continue;
    out.push({ pair, entry, ...p });
    busyUntil = exit;
  }
  return out;
}

let seed = 20261208;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

const showPairs = process.argv[2] === "pairs";
console.log(`S&P days read ${SPX.length} (to ${SPX.at(-1).date}), trading from ${SPX[firstTrade].date}`);
console.log("main = sell the currency whose stock market beat the S&P 500; other = the reverse. bp before costs; noSwap / net after costs; t by trades; ctrl = share of time shifts the main side beats before costs; pairs+ = pairs positive after costs with swaps / without\n");
console.log([pad("cell", 20), lpad("n", 5), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("pairs+", 7)].join(" "));
for (const L of LS) for (const Z of ZS) for (const H of HS) {
  const sig = Object.fromEntries(Object.keys(PAIRS).map((p) => [p, signalsOf(p, L, Z)]));
  // control on the main side, before costs
  const real = mean(Object.keys(PAIRS).flatMap((p) => tradesFrom(p, sig[p], H, 1)).map((t) => t.bp));
  let beaten = 0;
  const n = SPX.length - firstTrade;
  for (let r = 0; r < REPEATS; r++) {
    const shift = MIN_SHIFT + Math.floor(rnd() * (n - 2 * MIN_SHIFT));
    if (real > mean(Object.keys(PAIRS).flatMap((p) => tradesFrom(p, sig[p], H, 1, shift)).map((t) => t.bp))) beaten++;
  }
  for (const flip of [1, -1]) {
    const byPair = Object.fromEntries(Object.keys(PAIRS).map((p) => [p, tradesFrom(p, sig[p], H, flip)]));
    const all = Object.values(byPair).flat().sort((a, b) => a.entry.localeCompare(b.entry));
    const half = Math.floor(all.length / 2);
    const net = all.map((t) => t.bp - t.cost - t.swap), noSwap = all.map((t) => t.bp - t.cost);
    const plus = (key) => Object.keys(PAIRS).filter((p) => mean(byPair[p].map((t) => t.bp - t.cost - (key ? t.swap : 0))) > 0).length;
    const ctrl = flip > 0 ? beaten / REPEATS : 1 - beaten / REPEATS;
    console.log([pad(`L${L} Z${Z} H${H} ${flip > 0 ? "main" : "other"}`, 20), lpad(all.length, 5), lpad(f(mean(all.map((t) => t.bp))), 7), lpad(f(tOf(all.map((t) => t.bp)), 2), 6),
      lpad(f(mean(all.map((t) => t.cost))), 5), lpad(f(mean(all.map((t) => t.swap))), 6), lpad(f(mean(noSwap)), 7), lpad(f(tOf(noSwap), 2), 6), lpad(f(mean(net)), 7), lpad(f(tOf(net), 2), 6),
      lpad(f(mean(all.slice(0, half).map((t) => t.bp))), 7), lpad(f(mean(all.slice(half).map((t) => t.bp))), 7), lpad((ctrl * 100).toFixed(1), 6), lpad(`${plus(true)}/${plus(false)}`, 7)].join(" "));
    if (showPairs) for (const p of Object.keys(PAIRS)) { const ts = byPair[p]; console.log(`    ${pad(p, 7)} n ${ts.length} bp ${f(mean(ts.map((t) => t.bp)))} (t ${f(tOf(ts.map((t) => t.bp)), 2)}) net ${f(mean(ts.map((t) => t.bp - t.cost - t.swap)))}`); }
  }
}
