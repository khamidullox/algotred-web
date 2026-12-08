// The CBOE volatility index (VIX) as a pointer for currency pairs (TZ 17.66).
// Dev only: nothing after 2021-12-08 is read, neither prices nor VIX.
//
// Events on the VIX close of day d ("mean" = mean of the 20 closes before d):
//  E1 spike     close >= 1.25 x mean, the day before below that level
//  E2 high      close >= 25, the day before below 25
//  E3 calming   an E1 day within the last 20 days, and the close falls below the mean for the first time since
//  E4 relief    close <= 0.85 x the day before
// Trade from the next server trading day at 04:00 UTC (09:00 Tashkent), the risk
// side of AUDJPY, NZDJPY, CADJPY, AUDUSD, NZDUSD, USDJPY, held 1, 5 or 20
// trading days, out at the same server hour. One position per pair and cell.
// The other side of every cell with its own swaps. Costs, swaps and the
// control (random days, same hour, hold and side) as in fx-riskon.mjs (TZ 17.65).
//
// Usage: node research/fx-vix.mjs           the grid
//        node research/fx-vix.mjs events    the event dates
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08", FROM = "2015-02-02";
const LEGS = {
  AUDJPY: [["AUDUSD", 1], ["USDJPY", 1]],
  NZDJPY: [["NZDUSD", 1], ["USDJPY", 1]],
  CADJPY: [["USDCAD", -1], ["USDJPY", 1]],
  AUDUSD: [["AUDUSD", 1]],
  NZDUSD: [["NZDUSD", 1]],
  USDJPY: [["USDJPY", 1]],
};
const PAIRS = Object.keys(LEGS);
const HOLDS = [1, 5, 20];
const EVENTS = ["E1", "E2", "E3", "E4"];
const REPEATS = 1000;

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
const dateOf = (day) => new Date(day * 86400e3).toISOString().slice(0, 10);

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

function nights(a, b) {
  let n = 0;
  for (let d = dayNumber(a); d < dayNumber(b); d++) { const wd = weekdayOf(d); if (wd >= 1 && wd <= 5) n += wd === 3 ? 3 : 1; }
  return n;
}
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

const HOURS = [...LEG.USDJPY.bars.keys()].filter((k) => ["AUDUSD", "NZDUSD", "USDCAD"].every((s) => LEG[s].bars.has(k)));
const HOUR_INDEX = new Map(HOURS.map((k, i) => [k, i]));
function later(key, k) {
  const hour = key.slice(11), dates = [];
  let day = dayNumber(key.slice(0, 10));
  for (let tries = 0; dates.length < k && tries < 60; tries++) {
    day++;
    const d = dateOf(day);
    if (HOUR_INDEX.has(`${d} ${hour}`)) dates.push(d);
  }
  return dates.length === k ? `${dates.at(-1)} ${hour}` : null;
}
/** The server hour of 04:00 UTC on a date (Europe/Athens). */
const serverClock = new Intl.DateTimeFormat("sv-SE", { timeZone: config.brokerTimeZone ?? "Europe/Athens", hour: "2-digit", hourCycle: "h23" });
const entryHour = (date) => `${serverClock.format(new Date(`${date}T04:00:00Z`)).slice(0, 2)}:00`;
/** The first server trading day after the VIX date d, at 04:00 UTC. */
function entryAfter(d) {
  let day = dayNumber(d);
  for (let tries = 0; tries < 10; tries++) {
    day++;
    const date = dateOf(day), key = `${date} ${entryHour(date)}`;
    if (HOUR_INDEX.has(key)) return key;
  }
  return null;
}

// ------------------------------------------------------------------ VIX and the events
const vix = readFileSync("data/raw/research-yahoo/VIX_D1.csv", "utf8").split(/\r?\n/).slice(1).filter((l) => l.trim() !== "")
  .map((l) => { const c = l.split("\t"); return { date: c[0].replaceAll(".", "-"), close: +c[4] }; })
  .filter((r) => r.date <= TO); // nothing after the end of dev is read
const events = Object.fromEntries(EVENTS.map((e) => [e, []]));
let lastSpike = -Infinity, calmedSinceSpike = true;
for (let i = 21; i < vix.length; i++) {
  const m = mean(vix.slice(i - 20, i).map((r) => r.close)), mPrev = mean(vix.slice(i - 21, i - 1).map((r) => r.close));
  const c = vix[i].close, p = vix[i - 1].close, d = vix[i].date;
  const e1 = c >= 1.25 * m && p < 1.25 * mPrev;
  if (e1) { lastSpike = i; calmedSinceSpike = false; }
  if (d < FROM) continue;
  if (e1) events.E1.push(d);
  if (c >= 25 && p < 25) events.E2.push(d);
  if (!e1 && !calmedSinceSpike && i - lastSpike <= 20 && c < m) { events.E3.push(d); calmedSinceSpike = true; }
  if (c <= 0.85 * p) events.E4.push(d);
}

function tradesOf(pair, event, hold, dir) {
  const out = [];
  let busyUntil = "";
  for (const d of events[event]) {
    const entry = entryAfter(d);
    if (!entry || entry < busyUntil) continue;
    const exit = later(entry, hold);
    if (!exit) continue;
    const p = priced(pair, entry, exit, dir);
    if (!p) continue;
    out.push({ entry, exit, dir, ...p });
    busyUntil = exit;
  }
  return out;
}
function basketOf(byPair) {
  const m = new Map();
  for (const pair of PAIRS) for (const t of byPair[pair]) {
    if (!m.has(t.entry)) m.set(t.entry, { entry: t.entry, exit: t.exit, dir: t.dir, list: [] });
    m.get(t.entry).list.push(t);
  }
  return [...m.values()].map((b) => ({ entry: b.entry, exit: b.exit, dir: b.dir, bp: mean(b.list.map((t) => t.bp)), cost: mean(b.list.map((t) => t.cost)), swap: mean(b.list.map((t) => t.swap)) }))
    .sort((a, b) => a.entry.localeCompare(b.entry));
}

let seed = 20261208;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
function control(basket) {
  const holds = basket.map((t) => [HOUR_INDEX.get(t.entry), HOUR_INDEX.get(t.exit), t.dir]).filter(([a, b]) => a !== undefined && b !== undefined);
  const real = mean(basket.map((t) => t.bp));
  let beaten = 0;
  for (let r = 0; r < REPEATS; r++) {
    const xs = [];
    for (const [a, b, dir] of holds) {
      const len = b - a, hour = HOURS[a].slice(11);
      let k, tries = 0;
      do { k = Math.floor(rnd() * (HOURS.length - len)); tries++; } while (HOURS[k].slice(11) !== hour && tries < 500);
      const ps = PAIRS.map((pair) => priced(pair, HOURS[k], HOURS[k + len], dir)).filter(Boolean);
      if (ps.length > 0) xs.push(mean(ps.map((p) => p.bp)));
    }
    if (real > mean(xs)) beaten++;
  }
  return beaten / REPEATS;
}

function stats(ts) {
  const half = Math.floor(ts.length / 2);
  const net = ts.map((t) => t.bp - t.cost - t.swap), noSwap = ts.map((t) => t.bp - t.cost);
  return {
    n: ts.length, bp: mean(ts.map((t) => t.bp)), t: tOf(ts.map((t) => t.bp)), cost: mean(ts.map((t) => t.cost)), swap: mean(ts.map((t) => t.swap)),
    noSwap: mean(noSwap), tNoSwap: tOf(noSwap), net: mean(net), tNet: tOf(net),
    h1: mean(ts.slice(0, half).map((t) => t.bp)), h2: mean(ts.slice(half).map((t) => t.bp)),
  };
}

const mode = process.argv[2] ?? "grid";
console.log(`VIX days read: ${vix.length} (to ${vix.at(-1).date}); events from ${FROM}: ` + EVENTS.map((e) => `${e} ${events[e].length}`).join(", "));
if (mode === "events") { for (const e of EVENTS) console.log(e, events[e].join(" ")); process.exit(0); }
console.log("bp = move before costs, basis points; noSwap / net = after costs without / with swaps; t by trades; halves by time before costs; ctrl = share of random sets beaten before costs; pairs+ = pairs positive after costs with swaps / without\n");
console.log([pad("cell", 14), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("pairs+", 7)].join(" "));
for (const e of EVENTS) for (const hold of HOLDS) for (const dir of [1, -1]) {
  const byPair = Object.fromEntries(PAIRS.map((p) => [p, tradesOf(p, e, hold, dir)]));
  const basket = basketOf(byPair);
  const s = stats(basket);
  const ctrl = control(basket);
  const plusNet = PAIRS.filter((p) => stats(byPair[p]).net > 0).length, plusNoSwap = PAIRS.filter((p) => stats(byPair[p]).noSwap > 0).length;
  console.log([pad(`${e} ${hold}d ${dir > 0 ? "risk" : "safe"}`, 14), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.swap), 6), lpad(f(s.noSwap), 7), lpad(f(s.tNoSwap, 2), 6), lpad(f(s.net), 7), lpad(f(s.tNet, 2), 6), lpad(f(s.h1), 7), lpad(f(s.h2), 7), lpad((ctrl * 100).toFixed(1), 6), lpad(`${plusNet}/${plusNoSwap}`, 7)].join(" "));
  if (process.argv[3] === "pairs") for (const p of PAIRS) { const q = stats(byPair[p]); console.log(`    ${pad(p, 8)} n ${q.n} bp ${f(q.bp)} (t ${f(q.t, 2)}) noSwap ${f(q.noSwap)} net ${f(q.net)}`); }
}
