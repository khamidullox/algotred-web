// Weekly sight deposits at the Swiss National Bank as a pointer for the Swiss franc (TZ 17.70).
// When the SNB buys foreign currency against francs, the francs land on banks' sight deposit
// accounts, so a jump in sight deposits shows its interventions. Dev only: weeks published after
// 2021-12-08 are not read, nor prices after it.
//
// File: data.snb.ch cube snbgwdchfsgw (data/raw/research-snb/snbgwdchfsgw.csv), CHF million on
// Fridays: GI = sight deposits of domestic banks, UEB = other sight liabilities, TG = total.
// Series: S1 = weekly change of TG, S2 = weekly change of GI.
// z = (change - mean of the 52 changes before) / sd of those 52.
// Main reading: z >= Z -> the SNB printed more francs than usual -> sell CHF; z <= -Z -> buy CHF.
// The other side with its own swaps.
// A week ending Friday F is published on Monday F+3 at 10:00 Zurich (the next Swiss business day
// if that is a holiday); entry at 04:00 UTC (09:00 Tashkent) of the first server trading day after
// the publication day, out at the same hour H trading days later. One position per cell.
// Basket of seven CHF pairs on the CHF side, built from the dollar legs: USDCHF, EURCHF, GBPCHF,
// AUDCHF, NZDCHF, CADCHF, CHFJPY. Costs and swaps as in fx-gdt.mjs (TZ 17.69).
// Control: the signal list shifted in a circle by 26 weeks and more (all such shifts).
//
// Usage: node research/fx-snb.mjs weeks   the parsed weeks, holiday shifts and entries
//        node research/fx-snb.mjs grid    the grid (add "pairs" for each pair)
//        node research/fx-snb.mjs first   mechanics check: the first trades of S1 Z1 H5 main
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08", FROM = "2015-02-02";
const LEGS = { // buying CHF
  USDCHF: [["USDCHF", -1]],
  EURCHF: [["EURUSD", -1], ["USDCHF", -1]],
  GBPCHF: [["GBPUSD", -1], ["USDCHF", -1]],
  AUDCHF: [["AUDUSD", -1], ["USDCHF", -1]],
  NZDCHF: [["NZDUSD", -1], ["USDCHF", -1]],
  CADCHF: [["USDCHF", -1], ["USDCAD", 1]],
  CHFJPY: [["USDJPY", 1], ["USDCHF", -1]],
};
const PAIRS = Object.keys(LEGS);
const SYMBOLS = ["USDCHF", "EURUSD", "GBPUSD", "AUDUSD", "NZDUSD", "USDCAD", "USDJPY"];
const SERIES = { S1: "TG", S2: "GI" };
const ZS = [0, 1, 2], HS = [1, 5, 20], WINDOW = 52, MIN_SHIFT = 26;

const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sdOf = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)) * (xs.length / (xs.length - 1))); };
function tOf(xs) { if (xs.length < 3) return NaN; const sd = sdOf(xs); return sd === 0 ? NaN : mean(xs) / (sd / Math.sqrt(xs.length)); }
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
const HOURS = [...LEG.USDCHF.bars.keys()].filter((k) => SYMBOLS.every((s) => LEG[s].bars.has(k)));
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
const serverClock = new Intl.DateTimeFormat("sv-SE", { timeZone: config.brokerTimeZone ?? "Europe/Athens", hour: "2-digit", hourCycle: "h23" });
const entryHour = (date) => `${serverClock.format(new Date(`${date}T04:00:00Z`)).slice(0, 2)}:00`;

// ------------------------------------------------------------------ Swiss bank holidays and the weekly file
function easter(y) { // anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - Math.floor((b - g + 1) / 3) + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return dayNumber(`${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
}
/** Closed for the SNB release: weekends, 1-2 Jan, Good Friday, Easter Monday, 1 May, Ascension, Whit Monday, 1 Aug, 24-26 and 31 Dec. */
function closedInSwitzerland(date) {
  const day = dayNumber(date), wd = weekdayOf(day), md = date.slice(5), e = easter(+date.slice(0, 4));
  return wd === 0 || wd === 6 || ["01-01", "01-02", "05-01", "08-01", "12-24", "12-25", "12-26", "12-31"].includes(md) || [e - 2, e + 1, e + 39, e + 50].includes(day);
}
const VALUES = new Map();
for (const line of readFileSync("data/raw/research-snb/snbgwdchfsgw.csv", "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
  const m = /^"(\d{4}-\d{2}-\d{2})";"(\w+)";"?(-?[\d.]*)"?$/.exec(line);
  if (!m || m[3] === "") continue;
  if (!VALUES.has(m[1])) VALUES.set(m[1], {});
  VALUES.get(m[1])[m[2]] = +m[3];
}
const WEEKS = [];
for (const end of [...VALUES.keys()].sort()) {
  if (weekdayOf(dayNumber(end)) !== 5) throw new Error(`not a Friday: ${end}`);
  let release = dateOf(dayNumber(end) + 3);
  while (closedInSwitzerland(release)) release = dateOf(dayNumber(release) + 1);
  if (release > TO) break; // weeks published after the end of dev are not read
  const v = VALUES.get(end), prev = WEEKS.at(-1);
  const w = { end, release, TG: v.TG, GI: v.GI };
  for (const [S, col] of Object.entries(SERIES)) w[S] = prev && Number.isFinite(prev[col]) && Number.isFinite(v[col]) && dayNumber(end) - dayNumber(prev.end) === 7 ? v[col] - prev[col] : NaN;
  let day = dayNumber(release);
  for (let tries = 0; tries < 4 && !w.entry; tries++) { // no entry if the prices have no bar within 4 days (start of the data)
    day++;
    const date = dateOf(day), key = `${date} ${entryHour(date)}`;
    if (HOUR_INDEX.has(key)) w.entry = key;
  }
  WEEKS.push(w);
}
for (const S of Object.keys(SERIES)) WEEKS.forEach((w, i) => {
  const past = WEEKS.slice(Math.max(0, i - WINDOW), i).map((x) => x[S]);
  w[`z${S}`] = i >= WINDOW && past.every(Number.isFinite) && Number.isFinite(w[S]) ? (w[S] - mean(past)) / sdOf(past) : NaN;
});
const TRADE = WEEKS.filter((w) => w.entry && w.entry.slice(0, 10) >= FROM);

const mode = process.argv[2] ?? "grid";
console.log(`weeks read ${WEEKS.length} (${WEEKS[0].end} .. ${WEEKS.at(-1).end}, released ${WEEKS.at(-1).release}); tradable from ${TRADE[0].entry}: ${TRADE.length}; ` +
  `no z: S1 ${TRADE.filter((w) => !Number.isFinite(w.zS1)).length}, S2 ${TRADE.filter((w) => !Number.isFinite(w.zS2)).length}`);
if (mode === "weeks") {
  const shifted = TRADE.filter((w) => w.release !== dateOf(dayNumber(w.end) + 3));
  for (const w of TRADE.slice(0, 4).concat(shifted)) console.log(w.end, "released", w.release, "entry", w.entry, "TG", w.TG, "GI", w.GI, "S1", w.S1, "S2", w.S2, "z", f(w.zS1, 2), f(w.zS2, 2));
  for (const Z of ZS) console.log(`Z ${Z}: S1 ${TRADE.filter((w) => Math.abs(w.zS1) >= Z && w.zS1 !== 0).length} (up ${TRADE.filter((w) => w.zS1 >= Z && w.zS1 > 0).length}), S2 ${TRADE.filter((w) => Math.abs(w.zS2) >= Z && w.zS2 !== 0).length} (up ${TRADE.filter((w) => w.zS2 >= Z && w.zS2 > 0).length})`);
  process.exit(0);
}

/** Signals as [week index in TRADE, CHF side of the main reading]: deposits up -> sell CHF. */
const signalsOf = (S, Z) => TRADE.map((w, i) => [i, w[`z${S}`] >= Z && w[`z${S}`] > 0 ? -1 : w[`z${S}`] <= -Z && w[`z${S}`] < 0 ? 1 : 0]).filter(([, s]) => s !== 0);
function tradesOf(pair, signals, H, flip, shift = 0) {
  const n = TRADE.length;
  const moved = shift === 0 ? signals : signals.map(([i, s]) => [(i + shift) % n, s]).sort((a, b) => a[0] - b[0]);
  const out = [];
  let busyUntil = "";
  for (const [i, side] of moved) {
    const entry = TRADE[i].entry;
    if (entry < busyUntil) continue;
    const exit = later(entry, H);
    if (!exit) continue;
    const p = priced(pair, entry, exit, side * flip);
    if (!p) continue;
    out.push({ entry, exit, dir: side * flip, week: TRADE[i].end, ...p });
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
const basket = (signals, H, flip, shift = 0) => basketOf(Object.fromEntries(PAIRS.map((p) => [p, tradesOf(p, signals, H, flip, shift)])));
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
  const sig = signalsOf("S1", 1);
  for (const p of PAIRS) for (const t of tradesOf(p, sig, 5, 1).slice(0, 2)) console.log(p, "week", t.week, t.entry, "->", t.exit, "CHF dir", t.dir, "bp", t.bp.toFixed(2), "cost", t.cost.toFixed(2), "swap", t.swap.toFixed(2));
  process.exit(0);
}

console.log(`shifts per cell: ${TRADE.length - 2 * MIN_SHIFT + 1}`);
console.log("main = with the SNB (deposits up -> sell CHF); other = against it. bp before costs, basis points; noSwap / net after costs without / with swaps; t by basket trades; halves by time before costs; ctrl = share of shifts beaten before costs; pairs+ = pairs positive after costs with swaps / without; sells = share of main signals that sell CHF\n");
console.log([pad("cell", 16), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("pairs+", 7), lpad("sells", 6)].join(" "));
for (const S of Object.keys(SERIES)) for (const Z of ZS) for (const H of HS) {
  const sig = signalsOf(S, Z);
  const real = mean(basket(sig, H, 1).map((t) => t.bp));
  let beaten = 0, total = 0;
  for (let k = MIN_SHIFT; k <= TRADE.length - MIN_SHIFT; k++) {
    const m = mean(basket(sig, H, 1, k).map((t) => t.bp));
    if (!Number.isFinite(m)) continue;
    total++;
    if (real > m) beaten++;
  }
  const sells = sig.filter(([, s]) => s < 0).length / Math.max(1, sig.length);
  for (const flip of [1, -1]) {
    const byPair = Object.fromEntries(PAIRS.map((p) => [p, tradesOf(p, sig, H, flip)]));
    const s = stats(basketOf(byPair));
    const plusNet = PAIRS.filter((p) => stats(byPair[p]).net > 0).length, plusNoSwap = PAIRS.filter((p) => stats(byPair[p]).noSwap > 0).length;
    const c = flip > 0 ? beaten / total : 1 - beaten / total;
    console.log([pad(`${S} Z${Z} H${H} ${flip > 0 ? "main" : "other"}`, 16), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.swap), 6), lpad(f(s.noSwap), 7), lpad(f(s.tNoSwap, 2), 6), lpad(f(s.net), 7), lpad(f(s.tNet, 2), 6), lpad(f(s.h1), 7), lpad(f(s.h2), 7), lpad((c * 100).toFixed(1), 6), lpad(`${plusNet}/${plusNoSwap}`, 7), lpad(`${Math.round((flip > 0 ? sells : 1 - sells) * 100)}%`, 6)].join(" "));
    if (process.argv[3] === "pairs") for (const p of PAIRS) { const q = stats(byPair[p]); console.log(`    ${pad(p, 8)} n ${q.n} bp ${f(q.bp)} (t ${f(q.t, 2)}) noSwap ${f(q.noSwap)} net ${f(q.net)}`); }
  }
}
