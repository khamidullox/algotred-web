// The Global Dairy Trade (GDT) auction price index as a pointer for the New Zealand dollar (TZ 17.69).
// Dev only: nothing after 2021-12-08 is read, neither prices nor auctions.
//
// Source: the project's MT5 calendar export (config.calendar), event code
// "gdt-price-index": the change of the GDT price index at each auction, in %.
// The export writes every time with one UTC offset (config.calendar.exportOffsetHours).
//
// Signal: an auction with |change| >= T. Main reading: follow it (index up -> buy NZD).
// Basket of the seven NZD pairs on the NZD side, built from the dollar legs:
// NZDUSD, NZDJPY, NZDCHF, NZDCAD, AUDNZD, EURNZD, GBPNZD (for the last three,
// buying NZD is selling the pair).
// Entry "eve": the open of the first hour bar starting at least 120 minutes after the listed release, not before 17:00 UTC.
// Entry "am": 04:00 UTC (09:00 Tashkent) on the next server trading day.
// Out at the same server hour H trading days later. One position per cell.
// Costs and swaps as in fx-vix.mjs (TZ 17.66). Control: the auction values shifted in a
// circle by 13 auctions and more over the same auction dates (all such shifts).
//
// Usage: node research/fx-gdt.mjs events    the auctions read
//        node research/fx-gdt.mjs timing    absolute moves of NZDUSD and AUDNZD around the listed clock (M15)
//        node research/fx-gdt.mjs grid      the grid (add "pairs" for each pair)
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08", FROM = "2015-02-02";
const LEGS = {
  NZDUSD: [["NZDUSD", 1]],
  NZDJPY: [["NZDUSD", 1], ["USDJPY", 1]],
  NZDCHF: [["NZDUSD", 1], ["USDCHF", 1]],
  NZDCAD: [["NZDUSD", 1], ["USDCAD", 1]],
  AUDNZD: [["AUDUSD", -1], ["NZDUSD", 1]],
  EURNZD: [["EURUSD", -1], ["NZDUSD", 1]],
  GBPNZD: [["GBPUSD", -1], ["NZDUSD", 1]],
};
const PAIRS = Object.keys(LEGS);
const SYMBOLS = ["NZDUSD", "AUDUSD", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD"];
const ENTRIES = ["eve", "am"];
const THRESHOLDS = [0, 2, 4];
const HOLDS = [1, 5, 10];
const MIN_SHIFT = 13;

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
const serverFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: config.brokerTimeZone ?? "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
/** "YYYY-MM-DD HH:MM" on the server clock for a UTC moment. */
const serverKey = (ms) => serverFormat.format(new Date(ms)).replace("T", " ");

// ------------------------------------------------------------------ the auctions
function readAuctions() {
  const text = new TextDecoder("utf-16le").decode(readFileSync(config.calendar.file)).replace(/^﻿/, "");
  const lines = text.split(/\r?\n/);
  const head = lines[0].split("\t").map((s) => s.trim());
  const col = (name) => head.indexOf(`<${name}>`);
  const [cDate, cTime, cCode, cActual] = ["DATE", "TIME", "EVENT_CODE", "ACTUAL"].map(col);
  const offset = config.calendar.exportOffsetHours ?? 0;
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split("\t");
    if (c.length <= cActual || c[cCode]?.trim() !== "gdt-price-index") continue;
    const actual = c[cActual].trim();
    if (actual === "") continue;
    const [y, m, d] = c[cDate].trim().split(".").map(Number);
    const [hh, mm] = c[cTime].trim().split(":").map(Number);
    const ms = Date.UTC(y, m - 1, d, hh, mm) - offset * 3600e3;
    const utc = new Date(ms).toISOString().slice(0, 16).replace("T", " ");
    if (utc.slice(0, 10) > TO) continue; // nothing after the end of dev is read
    out.push({ ms, utc, listed: `${c[cDate].trim()} ${c[cTime].trim()}`, value: +actual });
  }
  return out.sort((a, b) => a.ms - b.ms);
}
const ALL = readAuctions();
const AUCTIONS = ALL.filter((a) => a.utc.slice(0, 10) >= FROM);

// ------------------------------------------------------------------ hourly bars of the dollar pairs, keyed "YYYY-MM-DD HH:00" by the server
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

const mode = process.argv[2] ?? "grid";
const values = AUCTIONS.map((a) => a.value);
console.log(`GDT auctions read: ${ALL.length} (${ALL[0].utc} .. ${ALL.at(-1).utc} UTC); from ${FROM}: ${AUCTIONS.length}; ` +
  [0, 1, 2, 3, 4, 5].map((t) => `|x|>=${t}: ${values.filter((v) => Math.abs(v) >= t && v !== 0).length}`).join(", ") + `; zero: ${values.filter((v) => v === 0).length}`);
if (mode === "events") { for (const a of ALL) console.log(`${a.listed} listed  ${a.utc} UTC  ${f(a.value)}`); process.exit(0); }

if (mode === "timing") {
  const N = loadLeg("NZDUSD", "M15").bars, A = loadLeg("AUDUSD", "M15").bars;
  const move = (key) => {
    const n = N.get(key), a = A.get(key);
    if (!n || !a) return null;
    return { nzd: Math.abs(Math.log(n.close / n.open)) * 1e4, cross: Math.abs(Math.log(a.close / a.open) - Math.log(n.close / n.open)) * 1e4 };
  };
  for (const [label, list] of [["2015-2017", AUCTIONS.filter((a) => a.utc < "2018")], ["2018-2021", AUCTIONS.filter((a) => a.utc >= "2018")]]) {
    console.log(`\n${label}: ${list.length} auctions; |move| of the 15-minute bar, bp, around the listed clock; base = same clock a week earlier`);
    console.log([lpad("bar", 5), lpad("NZDUSD", 8), lpad("base", 6), lpad("x", 5), lpad("AUDNZD", 8), lpad("base", 6), lpad("x", 5)].join(" "));
    for (let q = -8; q <= 12; q++) {
      const ev = [], base = [];
      for (const a of list) {
        const start = Math.floor(a.ms / 900e3) * 900e3 + q * 900e3;
        const x = move(serverKey(start)), y = move(serverKey(start - 7 * 86400e3));
        if (x && y) { ev.push(x); base.push(y); }
      }
      const en = mean(ev.map((x) => x.nzd)), bn = mean(base.map((x) => x.nzd)), ec = mean(ev.map((x) => x.cross)), bc = mean(base.map((x) => x.cross));
      console.log([lpad(q * 15, 5), lpad(en.toFixed(1), 8), lpad(bn.toFixed(1), 6), lpad((en / bn).toFixed(1), 5), lpad(ec.toFixed(1), 8), lpad(bc.toFixed(1), 6), lpad((ec / bc).toFixed(1), 5)].join(" "));
    }
    // Signed: NZD-side move in the direction of the auction, from 3 hours before the listed clock
    // to the end of each bar, up to the end of the first hour after it (the "eve" entry starts two hours after it).
    // Auctions with |change| >= 2 only. Nothing after +60 minutes is looked at here.
    const strong = list.filter((a) => Math.abs(a.value) >= 2);
    console.log(`signed, ${strong.length} auctions with |change| >= 2: NZD side in the direction of the auction, bp from the bar at -180 to the close of the bar`);
    for (let q = -12; q <= 3; q++) {
      const xs = [], ys = [];
      for (const a of strong) {
        const zero = Math.floor(a.ms / 900e3) * 900e3;
        const k0 = serverKey(zero - 12 * 900e3), k1 = serverKey(zero + q * 900e3);
        const n0 = N.get(k0), n1 = N.get(k1), a0 = A.get(k0), a1 = A.get(k1);
        if (!n0 || !n1 || !a0 || !a1) continue;
        const s = Math.sign(a.value);
        xs.push(s * Math.log(n1.close / n0.open) * 1e4);
        ys.push(s * (Math.log(n1.close / n0.open) - Math.log(a1.close / a0.open)) * 1e4);
      }
      console.log(`  to ${lpad(q * 15 + 15, 4)} min: NZDUSD ${lpad(f(mean(xs)), 6)} (t ${lpad(f(tOf(xs), 2), 5)})   NZD vs AUD ${lpad(f(mean(ys)), 6)} (t ${lpad(f(tOf(ys), 2), 5)})   n ${xs.length}`);
    }
  }
  process.exit(0);
}

// ------------------------------------------------------------------ the grid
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
const HOURS = [...LEG.NZDUSD.bars.keys()].filter((k) => SYMBOLS.every((s) => LEG[s].bars.has(k)));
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
/** Entry "eve": the first hour bar starting at least 120 minutes after the listed release and not before 17:00 UTC that day
 * (one listed clock, 2016-01-05 12:00 UTC, looks like a placeholder; real results come out from about 14:00 UTC). */
function entryEve(ms) {
  const floor = Math.floor(ms / 86400e3) * 86400e3 + 17 * 3600e3;
  let t = Math.max(Math.ceil((ms + 2 * 3600e3) / 3600e3) * 3600e3, floor);
  for (let tries = 0; tries < 96; tries++, t += 3600e3) { const key = serverKey(t); if (HOUR_INDEX.has(key)) return key; }
  return null;
}
/** Entry "am": 04:00 UTC on the first server trading day after the UTC date of the release. */
function entryAm(ms) {
  let day = dayNumber(new Date(ms).toISOString().slice(0, 10));
  for (let tries = 0; tries < 10; tries++) {
    day++;
    const key = serverKey(day * 86400e3 + 4 * 3600e3);
    if (HOUR_INDEX.has(key)) return key;
  }
  return null;
}
const ENTRY_KEYS = { eve: AUCTIONS.map((a) => entryEve(a.ms)), am: AUCTIONS.map((a) => entryAm(a.ms)) };

/** Trades of one pair: vals[i] is the value used for auction i (the real one or a shifted one). */
function tradesOf(pair, entry, T, hold, side, vals) {
  const out = [];
  let busyUntil = "";
  for (let i = 0; i < AUCTIONS.length; i++) {
    const v = vals[i];
    if (v === 0 || Math.abs(v) < T) continue;
    const key = ENTRY_KEYS[entry][i];
    if (!key || key < busyUntil) continue;
    const exit = later(key, hold);
    if (!exit) continue;
    const dir = Math.sign(v) * side;
    const p = priced(pair, key, exit, dir);
    if (!p) continue;
    out.push({ entry: key, exit, dir, value: v, ...p });
    busyUntil = exit;
  }
  return out;
}
function basketOf(byPair) {
  const m = new Map();
  for (const pair of PAIRS) for (const t of byPair[pair]) {
    if (!m.has(t.entry)) m.set(t.entry, { entry: t.entry, exit: t.exit, dir: t.dir, value: t.value, list: [] });
    m.get(t.entry).list.push(t);
  }
  return [...m.values()].map((b) => ({ entry: b.entry, exit: b.exit, dir: b.dir, value: b.value, bp: mean(b.list.map((t) => t.bp)), cost: mean(b.list.map((t) => t.cost)), swap: mean(b.list.map((t) => t.swap)) }))
    .sort((a, b) => a.entry.localeCompare(b.entry));
}
const basketBp = (entry, T, hold, vals) => mean(basketOf(Object.fromEntries(PAIRS.map((p) => [p, tradesOf(p, entry, T, hold, 1, vals)]))).map((t) => t.bp));
/** Share of circular shifts (>= MIN_SHIFT auctions) that the main reading beats before costs. */
function control(entry, T, hold, real) {
  const n = values.length;
  let beaten = 0, total = 0;
  for (let k = MIN_SHIFT; k <= n - MIN_SHIFT; k++) {
    const shifted = values.map((_, i) => values[(i - k + n) % n]);
    const m = basketBp(entry, T, hold, shifted);
    if (!Number.isFinite(m)) continue;
    total++;
    if (real > m) beaten++;
  }
  return beaten / total;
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

if (mode === "first") { // mechanics check: the first trades of one cell, e.g. "first eve 0 1"
  const [entry, T, hold] = [process.argv[3] ?? "eve", +(process.argv[4] ?? 0), +(process.argv[5] ?? 1)];
  for (const p of PAIRS) for (const t of tradesOf(p, entry, T, hold, 1, values).slice(0, 2)) console.log(p, t.entry, "->", t.exit, "auction", f(t.value), "dir", t.dir, "bp", t.bp.toFixed(2), "cost", t.cost.toFixed(2), "swap", t.swap.toFixed(2));
  const summer = AUCTIONS.findIndex((a) => a.utc >= "2015-07-01");
  console.log("summer check:", AUCTIONS[summer].utc, "UTC -> eve", ENTRY_KEYS.eve[summer], "am", ENTRY_KEYS.am[summer]);
  const odd = AUCTIONS.findIndex((a) => a.utc.startsWith("2016-01-05"));
  console.log("placeholder check:", AUCTIONS[odd].utc, "UTC -> eve", ENTRY_KEYS.eve[odd]);
  process.exit(0);
}
console.log(`entries found: eve ${ENTRY_KEYS.eve.filter(Boolean).length}, am ${ENTRY_KEYS.am.filter(Boolean).length} of ${AUCTIONS.length}; shifts per cell: ${values.length - 2 * MIN_SHIFT + 1}`);
console.log("bp = move before costs, basis points; noSwap / net = after costs without / with swaps; t by trades; halves by time before costs; ctrl = share of shifts beaten before costs (main reading; the other side is 100 minus it); pairs+ = pairs positive after costs with swaps / without\n");
console.log([pad("cell", 20), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("pairs+", 7)].join(" "));
for (const entry of ENTRIES) for (const T of THRESHOLDS) for (const hold of HOLDS) {
  const ctrl = control(entry, T, hold, basketBp(entry, T, hold, values));
  for (const side of [1, -1]) {
    const byPair = Object.fromEntries(PAIRS.map((p) => [p, tradesOf(p, entry, T, hold, side, values)]));
    const s = stats(basketOf(byPair));
    const plusNet = PAIRS.filter((p) => stats(byPair[p]).net > 0).length, plusNoSwap = PAIRS.filter((p) => stats(byPair[p]).noSwap > 0).length;
    const c = side > 0 ? ctrl : 1 - ctrl;
    console.log([pad(`${entry} T${T} ${hold}d ${side > 0 ? "follow" : "fade"}`, 20), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.swap), 6), lpad(f(s.noSwap), 7), lpad(f(s.tNoSwap, 2), 6), lpad(f(s.net), 7), lpad(f(s.tNet, 2), 6), lpad(f(s.h1), 7), lpad(f(s.h2), 7), lpad((c * 100).toFixed(1), 6), lpad(`${plusNet}/${plusNoSwap}`, 7)].join(" "));
    if (process.argv[3] === "pairs") for (const p of PAIRS) { const q = stats(byPair[p]); console.log(`    ${pad(p, 8)} n ${q.n} bp ${f(q.bp)} (t ${f(q.t, 2)}) noSwap ${f(q.noSwap)} net ${f(q.net)}`); }
  }
}
