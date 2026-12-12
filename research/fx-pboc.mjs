// The daily yuan central parity (the PBOC fix) as a pointer for the Australian and New Zealand dollars (TZ 17.71).
// Every China trading day at 09:15 Beijing (01:15 UTC, no summer time) the central bank, through CFETS,
// announces the USD/CNY central parity. The fix mostly follows the dollar's overnight move against other
// currencies; what it adds on top of that is read as the bank's wish to support or weaken the yuan,
// and the Australian and New Zealand dollars are said to follow. Dev only: no fix after 2021-12-08 is
// read, nor prices after it.
//
// File: data/raw/research-pboc/cny_fix.csv (research/pboc-safe-to-csv.mjs from the SAFE Excel history).
// y = change of the USD fix from the previous fix, bp.
// x = the dollar's move against EUR, JPY, GBP, CHF, CAD (CFETS 2017 basket weights 16.34, 11.53, 3.16,
//     1.71, 2.15, scaled to sum 1) from the open of the H1 bar starting 01:00 UTC on the previous fix day
//     to the open of the H1 bar starting 23:00 UTC on the calendar day before the fix: the bank's formula
//     takes the basket until 07:30 Beijing (23:30 UTC), so the last two hours before the fix stay out.
// Surprise: y - a - b*x with a, b fitted by least squares on the 120 fix days before (with x and y),
// z = surprise / sd of that fit's residuals. No AUD or NZD price enters x.
// Main reading: z <= -Z (yuan fixed stronger than the dollar's move implies) -> buy AUD and NZD;
// z >= Z -> sell them. The other side with its own swaps. Z = 0 means the sign of the surprise.
// Entries: "fix" = open of the H1 bar starting 02:00 UTC the same day (07:00 Tashkent),
//          "am"  = open of the H1 bar starting 04:00 UTC (09:00 Tashkent).
// Exits: H0 = open of the H1 bar starting 08:00 UTC the same day; H1, H5 = the same hour 1 or 5 server
// trading days later. One position per cell.
// Basket of eight pairs on the AUD and NZD side, built from the dollar legs: AUDUSD, NZDUSD, AUDJPY,
// NZDJPY, AUDCHF, NZDCHF, EURAUD, EURNZD. Costs and swaps as in fx-snb.mjs (TZ 17.70).
// Control: the z list shifted in a circle by 60 fix days and more (all such shifts).
//
// Usage: node research/fx-pboc.mjs days     the fit, signals per year, largest surprises
//        node research/fx-pboc.mjs timing   AUD and NZD around the fix on M15, up to 02:00 UTC only
//        node research/fx-pboc.mjs grid     the grid (add "pairs" for each pair)
//        node research/fx-pboc.mjs first    mechanics check: the first trades of fix Z1 H1 main
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08", FROM = "2015-02-02";
const LEGS = { // buying AUD or NZD
  AUDUSD: [["AUDUSD", 1]],
  NZDUSD: [["NZDUSD", 1]],
  AUDJPY: [["AUDUSD", 1], ["USDJPY", 1]],
  NZDJPY: [["NZDUSD", 1], ["USDJPY", 1]],
  AUDCHF: [["AUDUSD", 1], ["USDCHF", 1]],
  NZDCHF: [["NZDUSD", 1], ["USDCHF", 1]],
  EURAUD: [["EURUSD", -1], ["AUDUSD", 1]],
  EURNZD: [["EURUSD", -1], ["NZDUSD", 1]],
};
const PAIRS = Object.keys(LEGS);
const SYMBOLS = ["AUDUSD", "NZDUSD", "USDJPY", "USDCHF", "EURUSD", "GBPUSD", "USDCAD"];
const BASKET = { EURUSD: 16.34, USDJPY: 11.53, GBPUSD: 3.16, USDCHF: 1.71, USDCAD: 2.15 }; // the dollar against these
const WIN = 120, ZS = [0, 1, 2], HS = [0, 1, 5], ENTRIES = { fix: 2, am: 4 }, EXIT_H0 = 8, MIN_SHIFT = 60;

const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sdOf = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)) * (xs.length / (xs.length - 1))); };
function tOf(xs) { if (xs.length < 3) return NaN; const sd = sdOf(xs); return sd === 0 ? NaN : mean(xs) / (sd / Math.sqrt(xs.length)); }
const f = (x, d = 1) => (!Number.isFinite(x) ? "n/a" : (x >= 0 ? "+" : "") + x.toFixed(d));
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const dayNumber = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400e3;
const weekdayOf = (day) => (day + 4) % 7;
const dateOf = (day) => new Date(day * 86400e3).toISOString().slice(0, 10);
const serverFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: config.brokerTimeZone ?? "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
/** "YYYY-MM-DD HH:MM" on the server clock for a UTC moment. */
const serverKey = (ms) => serverFormat.format(new Date(ms)).replace("T", " ");
const keyAtUtc = (date, hour, minute = 0) => serverKey(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hour, minute));

// ------------------------------------------------------------------ bars of the dollar pairs, keyed "YYYY-MM-DD HH:MM" by the server
function loadLeg(symbol, frame = "H1") {
  const own = config.symbols[symbol];
  const point = 10 ** -own.digits, pip = point * 10;
  const floor = own.minSpreadPoints ?? config.costs.minSpreadPoints;
  const commission = (own.commissionPerLotRoundTrip ?? config.costs.commissionPerLotRoundTrip) / own.contractSize;
  const usdBase = own.usdSide === "base";
  const bars = new Map();
  const lines = readFileSync(`${config.dataDir}/${symbol}_${frame}.csv`, "utf8").split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].split("\t");
    if (p.length < 9) continue;
    const date = p[0].replaceAll(".", "-");
    if (date > TO) break; // nothing after the end of dev is read
    const open = +p[2];
    bars.set(`${date} ${p[1].slice(0, 5)}`, { open, close: +p[5], half: (Math.max(+p[8], floor) * point) / 2 / open });
  }
  return {
    symbol, bars,
    fixed: (price) => (2 * config.costs.slippagePips * pip + (usdBase ? commission * price : commission)) / price,
    swapLong: own.swapLongPips * pip, swapShort: own.swapShortPips * pip,
  };
}
const LEG = Object.fromEntries(SYMBOLS.map((s) => [s, loadLeg(s)]));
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
const hasAll = (key) => SYMBOLS.every((s) => LEG[s].bars.has(key));
function later(key, k) {
  const hour = key.slice(11), dates = [];
  let day = dayNumber(key.slice(0, 10));
  for (let tries = 0; dates.length < k && tries < 60; tries++) {
    day++;
    const d = dateOf(day);
    if (hasAll(`${d} ${hour}`)) dates.push(d);
  }
  return dates.length === k ? `${dates.at(-1)} ${hour}` : null;
}

// ------------------------------------------------------------------ the fixes and the surprise
const W_SUM = Object.values(BASKET).reduce((a, b) => a + b, 0);
/** The dollar's move against the basket between two keys, bp (positive = dollar up). */
function dollarMove(a, b) {
  let x = 0;
  for (const [symbol, w] of Object.entries(BASKET)) {
    const p = LEG[symbol].bars.get(a), q = LEG[symbol].bars.get(b);
    if (!p || !q) return NaN;
    const usdBase = config.symbols[symbol].usdSide === "base";
    x += (w / W_SUM) * (usdBase ? 1 : -1) * Math.log(q.open / p.open) * 1e4;
  }
  return x;
}
const DAYS = [];
for (const line of readFileSync("data/raw/research-pboc/cny_fix.csv", "utf8").trim().split(/\r?\n/).slice(1)) {
  const [date, usd] = line.split(",");
  if (date > TO) break; // nothing after the end of dev is read
  if (date < "2014-01-01" || usd === "") continue;
  const prev = DAYS.at(-1);
  const d = { date, fix: +usd, y: NaN, x: NaN };
  if (prev) {
    d.y = Math.log(d.fix / prev.fix) * 1e4;
    d.x = dollarMove(keyAtUtc(prev.date, 1), keyAtUtc(dateOf(dayNumber(date) - 1), 23));
    d.gap = dayNumber(date) - dayNumber(prev.date);
  }
  DAYS.push(d);
}
DAYS.forEach((d, i) => {
  const past = [];
  for (let j = i - 1; j >= 0 && past.length < WIN; j--) if (Number.isFinite(DAYS[j].x) && Number.isFinite(DAYS[j].y)) past.push(DAYS[j]);
  if (past.length < WIN || !Number.isFinite(d.x) || !Number.isFinite(d.y)) { d.z = NaN; return; }
  const mx = mean(past.map((p) => p.x)), my = mean(past.map((p) => p.y));
  const b = past.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / past.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const a = my - b * mx;
  const res = past.map((p) => p.y - a - b * p.x);
  const sd = Math.sqrt(res.reduce((s, r) => s + r * r, 0) / (res.length - 2));
  const r2 = 1 - res.reduce((s, r) => s + r * r, 0) / past.reduce((s, p) => s + (p.y - my) ** 2, 0);
  Object.assign(d, { a, b, sd, r2, e: d.y - a - b * d.x });
  d.z = d.e / sd;
});
const TRADE = DAYS.filter((d) => d.date >= FROM && Number.isFinite(d.z));
for (const d of TRADE) {
  d.entries = {};
  for (const [name, hour] of Object.entries(ENTRIES)) { const k = keyAtUtc(d.date, hour); d.entries[name] = hasAll(k) ? k : null; }
}
const exitOf = (entry, H, date) => {
  if (H > 0) return later(entry, H);
  const k = keyAtUtc(date, EXIT_H0);
  return hasAll(k) ? k : null;
};

const mode = process.argv[2] ?? "grid";
console.log(`fix days read ${DAYS.length} (${DAYS[0].date} .. ${DAYS.at(-1).date}); with z from ${FROM}: ${TRADE.length} (${TRADE[0].date} .. ${TRADE.at(-1).date}); ` +
  `no entry: fix ${TRADE.filter((d) => !d.entries.fix).length}, am ${TRADE.filter((d) => !d.entries.am).length}`);

if (mode === "days") {
  console.log("\nyear  days   b mean   R2 mean   sd mean   |z|>=1  (z<0)   |z|>=2  (z<0)");
  for (let y = 2015; y <= 2021; y++) {
    const ds = TRADE.filter((d) => d.date.startsWith(String(y)));
    const c = (Z, neg) => ds.filter((d) => Math.abs(d.z) >= Z && (!neg || d.z < 0)).length;
    console.log(`${y}  ${lpad(ds.length, 4)}  ${lpad(mean(ds.map((d) => d.b)).toFixed(3), 7)}  ${lpad(mean(ds.map((d) => d.r2)).toFixed(3), 8)}  ${lpad(mean(ds.map((d) => d.sd)).toFixed(1), 8)}  ${lpad(c(1), 6)}  ${lpad(c(1, true), 6)}  ${lpad(c(2), 6)}  ${lpad(c(2, true), 6)}`);
  }
  for (const Z of ZS) { const ds = TRADE.filter((d) => Math.abs(d.z) >= Z && d.z !== 0); console.log(`all years |z|>=${Z}: ${ds.length} signals, buy AUD/NZD (z<0) ${ds.filter((d) => d.z < 0).length}`); }
  console.log("\nlargest |z|:");
  for (const d of [...TRADE].sort((p, q) => Math.abs(q.z) - Math.abs(p.z)).slice(0, 12)) console.log(`  ${d.date} fix ${d.fix} y ${f(d.y)} x ${f(d.x)} b ${d.b.toFixed(3)} e ${f(d.e)} z ${f(d.z, 2)}  fix entry ${d.entries.fix}`);
  console.log("\nfirst days:");
  for (const d of TRADE.slice(0, 3)) console.log(`  ${d.date} gap ${d.gap} y ${f(d.y, 2)} x ${f(d.x, 2)} a ${f(d.a, 2)} b ${d.b.toFixed(3)} sd ${d.sd.toFixed(2)} z ${f(d.z, 2)} fix entry ${d.entries.fix} am entry ${d.entries.am}`);
  process.exit(0);
}

if (mode === "timing") {
  const M = { AUDUSD: loadLeg("AUDUSD", "M15").bars, NZDUSD: loadLeg("NZDUSD", "M15").bars };
  // AUD and NZD against the dollar (mean of the two), in the direction of the main reading, from the open
  // of the bar at 00:00 UTC to the close of each bar up to the one ending 02:00 UTC. Nothing later is looked at.
  for (const Z of [0, 1, 2]) for (const [label, list] of [["2015-2017", TRADE.filter((d) => d.date < "2018")], ["2018-2021", TRADE.filter((d) => d.date >= "2018")]]) {
    const days = list.filter((d) => Math.abs(d.z) >= Z && d.z !== 0);
    const cells = [];
    for (let q = 0; q < 8; q++) {
      const xs = [], abs = [];
      for (const d of days) {
        const k0 = keyAtUtc(d.date, 0), k1 = keyAtUtc(d.date, Math.floor(q / 4), (q % 4) * 15);
        const kb = keyAtUtc(d.date, Math.floor(q / 4), (q % 4) * 15);
        const moves = ["AUDUSD", "NZDUSD"].map((s) => { const a = M[s].get(k0), b = M[s].get(k1); return a && b ? Math.log(b.close / a.open) * 1e4 : NaN; });
        const bar = ["AUDUSD", "NZDUSD"].map((s) => { const b = M[s].get(kb); return b ? Math.abs(Math.log(b.close / b.open)) * 1e4 : NaN; });
        if (moves.every(Number.isFinite)) xs.push(-Math.sign(d.z) * mean(moves));
        if (bar.every(Number.isFinite)) abs.push(mean(bar));
      }
      cells.push(`${String(Math.floor(q / 4)).padStart(2, "0")}:${String((q % 4) * 15).padStart(2, "0")} ${lpad(f(mean(xs)), 6)} (t ${lpad(f(tOf(xs), 2), 5)}) |bar| ${mean(abs).toFixed(1)}`);
    }
    console.log(`\n${label} |z|>=${Z}: ${days.length} days; AUD+NZD vs USD in the main direction, bp from 00:00 UTC to the close of the bar starting at`);
    for (const c of cells) console.log("  " + c);
  }
  process.exit(0);
}

/** Signals as [index in TRADE, AUD/NZD side of the main reading]: yuan fixed stronger -> buy AUD and NZD. */
const signalsOf = (Z) => TRADE.map((d, i) => [i, d.z <= -Z && d.z < 0 ? 1 : d.z >= Z && d.z > 0 ? -1 : 0]).filter(([, s]) => s !== 0);
function tradesOf(pair, signals, entryName, H, flip, shift = 0) {
  const n = TRADE.length;
  const moved = shift === 0 ? signals : signals.map(([i, s]) => [(i + shift) % n, s]).sort((a, b) => a[0] - b[0]);
  const out = [];
  let busyUntil = "";
  for (const [i, side] of moved) {
    const entry = TRADE[i].entries[entryName];
    if (!entry || entry < busyUntil) continue;
    const exit = exitOf(entry, H, TRADE[i].date);
    if (!exit) continue;
    const p = priced(pair, entry, exit, side * flip);
    if (!p) continue;
    out.push({ entry, exit, dir: side * flip, date: TRADE[i].date, z: TRADE[i].z, ...p });
    busyUntil = exit;
  }
  return out;
}
function basketOf(byPair) {
  const m = new Map();
  for (const pair of PAIRS) for (const t of byPair[pair]) {
    if (!m.has(t.entry)) m.set(t.entry, { entry: t.entry, list: [] });
    m.get(t.entry).list.push(t);
  }
  return [...m.values()].map((b) => ({ entry: b.entry, bp: mean(b.list.map((t) => t.bp)), cost: mean(b.list.map((t) => t.cost)), swap: mean(b.list.map((t) => t.swap)) }))
    .sort((a, b) => a.entry.localeCompare(b.entry));
}
const basket = (signals, entryName, H, flip, shift = 0) => basketOf(Object.fromEntries(PAIRS.map((p) => [p, tradesOf(p, signals, entryName, H, flip, shift)])));
function stats(ts) {
  const half = Math.floor(ts.length / 2);
  const net = ts.map((t) => t.bp - t.cost - t.swap), noSwap = ts.map((t) => t.bp - t.cost);
  return {
    n: ts.length, bp: mean(ts.map((t) => t.bp)), t: tOf(ts.map((t) => t.bp)), cost: mean(ts.map((t) => t.cost)), swap: mean(ts.map((t) => t.swap)),
    noSwap: mean(noSwap), tNoSwap: tOf(noSwap), net: mean(net), tNet: tOf(net),
    h1: mean(ts.slice(0, half).map((t) => t.bp)), h2: mean(ts.slice(half).map((t) => t.bp)),
  };
}

if (mode === "first") {
  const sig = signalsOf(1);
  for (const p of PAIRS) for (const t of tradesOf(p, sig, "fix", 1, 1).slice(0, 2)) console.log(p, t.date, "z", t.z.toFixed(2), t.entry, "->", t.exit, "AUD/NZD dir", t.dir, "bp", t.bp.toFixed(2), "cost", t.cost.toFixed(2), "swap", t.swap.toFixed(2));
  process.exit(0);
}

console.log(`shifts per cell: ${TRADE.length - 2 * MIN_SHIFT + 1}`);
console.log("main = with the fix (yuan fixed stronger than the dollar's move implies -> buy AUD and NZD); other = against it. bp before costs, basis points; noSwap / net after costs without / with swaps; t by basket trades; halves by time before costs; ctrl = share of shifts beaten before costs; pairs+ = pairs positive after costs with swaps / without; buys = share of signals that buy AUD and NZD\n");
console.log([pad("cell", 18), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("pairs+", 7), lpad("buys", 6)].join(" "));
for (const entryName of Object.keys(ENTRIES)) for (const Z of ZS) for (const H of HS) {
  const sig = signalsOf(Z);
  const real = mean(basket(sig, entryName, H, 1).map((t) => t.bp));
  let beaten = 0, total = 0;
  for (let k = MIN_SHIFT; k <= TRADE.length - MIN_SHIFT; k++) {
    const m = mean(basket(sig, entryName, H, 1, k).map((t) => t.bp));
    if (!Number.isFinite(m)) continue;
    total++;
    if (real > m) beaten++;
  }
  const buys = sig.filter(([, s]) => s > 0).length / Math.max(1, sig.length);
  for (const flip of [1, -1]) {
    const byPair = Object.fromEntries(PAIRS.map((p) => [p, tradesOf(p, sig, entryName, H, flip)]));
    const s = stats(basketOf(byPair));
    const plusNet = PAIRS.filter((p) => stats(byPair[p]).net > 0).length, plusNoSwap = PAIRS.filter((p) => stats(byPair[p]).noSwap > 0).length;
    const c = flip > 0 ? beaten / total : 1 - beaten / total;
    console.log([pad(`${entryName} Z${Z} H${H} ${flip > 0 ? "main" : "other"}`, 18), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.swap), 6), lpad(f(s.noSwap), 7), lpad(f(s.tNoSwap, 2), 6), lpad(f(s.net), 7), lpad(f(s.tNet, 2), 6), lpad(f(s.h1), 7), lpad(f(s.h2), 7), lpad((c * 100).toFixed(1), 6), lpad(`${plusNet}/${plusNoSwap}`, 7), lpad(`${Math.round((flip > 0 ? buys : 1 - buys) * 100)}%`, 6)].join(" "));
    if (process.argv[3] === "pairs") for (const p of PAIRS) { const q = stats(byPair[p]); console.log(`    ${pad(p, 8)} n ${q.n} bp ${f(q.bp)} (t ${f(q.t, 2)}) noSwap ${f(q.noSwap)} net ${f(q.net)}`); }
  }
}
