// Business-activity momentum: buy the currencies whose manufacturing PMI improved most, sell those where it
// fell most (TZ 17.75). Eight currencies: USD, EUR, JPY, GBP, AUD, NZD, CAD, CHF. Dev only: nothing released
// after 2021-12-08 is read, no hourly price after 2021-12-08.
//
// Source: the project's MT5 calendar export (config.calendar, every time written with one UTC offset,
// config.calendar.exportOffsetHours). One manufacturing index per currency:
//   USD ism-manufacturing-pmi [US]           EUR markit-manufacturing-pmi [EU]   JPY nikkei-manufacturing-pmi [JP]
//   GBP markit-manufacturing-pmi [GB]        AUD aig-manufacturing-index [AU]    NZD businessnz-manufacturing-index [NZ]
//   CAD markit-manufacturing-pmi [CA]        CHF procurech-manufacturing-pmi [CH]
// Real time: the value of a month known at moment T is the latest figure for that month published before T —
// the flash, then the final, then the "revised previous" printed with the next month's release.
// At each entry moment T (04:00 UTC on the first server trading day of month m+1), for each currency:
//   latest = the newest month with a figure published before T; d(h) = value(latest) - value(latest - h months);
//   scale = the standard deviation of the monthly changes of that index over all months known before T.
// Signals (bigger = activity improving faster): P3 = d(3) / scale, P6 = d(6) / scale.
// Main reading: buy the k currencies with the biggest signal against the k with the smallest, equal weights,
// k = 1, 2, 3; from the open of the 04:00 UTC H1 bar on the first trading day of month m+1 to the same bar of
// month m+2, costs both ways every month, swaps per night (Wednesday triple), a swap-free account apart.
// Control: the signal table shifted in a circle by 12 months and more (all such shifts).
//
// Usage: node research/fx-pmi.mjs data    the series read, revisions, ranks by year
//        node research/fx-pmi.mjs first   mechanics check: the first two months of P3 k1
//        node research/fx-pmi.mjs grid    the grid and the informational variants
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08";
const CUR = ["USD", "EUR", "JPY", "GBP", "AUD", "NZD", "CAD", "CHF"];
const SERIES = {
  USD: ["US", "ism-manufacturing-pmi"], EUR: ["EU", "markit-manufacturing-pmi"], JPY: ["JP", "nikkei-manufacturing-pmi"],
  GBP: ["GB", "markit-manufacturing-pmi"], AUD: ["AU", "aig-manufacturing-index"], NZD: ["NZ", "businessnz-manufacturing-index"],
  CAD: ["CA", "markit-manufacturing-pmi"], CHF: ["CH", "procurech-manufacturing-pmi"],
};
const SYMBOL = { EUR: "EURUSD", JPY: "USDJPY", GBP: "GBPUSD", AUD: "AUDUSD", NZD: "NZDUSD", CAD: "USDCAD", CHF: "USDCHF" };
const KS = [1, 2, 3], MIN_SHIFT = 12, NAMES = ["P3", "P6"], BACK = { P3: 3, P6: 6 };

const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sdOf = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)) * (xs.length / (xs.length - 1))); };
function tOf(xs) { if (xs.length < 3) return NaN; const sd = sdOf(xs); return sd === 0 ? NaN : mean(xs) / (sd / Math.sqrt(xs.length)); }
const f = (x, d = 1) => (!Number.isFinite(x) ? "n/a" : (x >= 0 ? "+" : "") + x.toFixed(d));
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const dayNumber = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400e3;
const weekdayOf = (day) => (day + 4) % 7;
const monthAdd = (m, k) => { const n = +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1) + k; return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`; };
const serverFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: config.brokerTimeZone ?? "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const keyAtUtc = (date, hour) => serverFormat.format(new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hour))).replace("T", " ");
const utcOf = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

// ------------------------------------------------------------------ the indices, as published
const PUB = Object.fromEntries(CUR.map((c) => [c, []])); // { month, value, ms, kind }
{
  const text = new TextDecoder("utf-16le").decode(readFileSync(config.calendar.file)).replace(/^﻿/, "");
  const lines = text.split(/\r?\n/);
  const head = lines[0].split("\t").map((s) => s.trim());
  const col = (name) => head.indexOf(`<${name}>`);
  const [cDate, cTime, cCode, cCountry, cActual, cRevised, cPeriod, cRevision] = ["DATE", "TIME", "EVENT_CODE", "COUNTRY", "ACTUAL", "REVISED_PREVIOUS", "PERIOD", "REVISION"].map(col);
  if ([cDate, cTime, cCode, cCountry, cActual, cRevised, cPeriod, cRevision].some((i) => i < 0)) throw new Error("calendar header changed");
  const offset = (config.calendar.exportOffsetHours ?? 0) * 3600e3;
  const want = new Map(CUR.map((c) => [`${SERIES[c][0]} ${SERIES[c][1]}`, c]));
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].split("\t");
    if (p.length <= cRevision) continue;
    const c = want.get(`${p[cCountry].trim()} ${p[cCode].trim()}`);
    if (!c) continue;
    const [y, mo, d] = p[cDate].trim().split(".").map(Number);
    const [hh, mm] = p[cTime].trim().split(":").map(Number);
    const ms = Date.UTC(y, mo - 1, d, hh, mm) - offset;
    if (utcOf(ms).slice(0, 10) > TO) continue; // nothing released after the end of dev is read
    const month = p[cPeriod].trim().slice(0, 7).replace(".", "-");
    const actual = p[cActual].trim(), revised = p[cRevised].trim();
    if (actual !== "") PUB[c].push({ month, value: +actual, ms, kind: p[cRevision].trim() === "1" ? "flash" : "final" });
    if (revised !== "") PUB[c].push({ month: monthAdd(month, -1), value: +revised, ms, kind: "revised" });
  }
  for (const c of CUR) PUB[c].sort((a, b) => a.ms - b.ms);
}
/** Map month -> value of currency c's index as known just before moment ms. */
function knownAt(c, ms) {
  const out = new Map();
  for (const r of PUB[c]) { if (r.ms >= ms) break; out.set(r.month, r.value); }
  return out;
}
function signalsAt(ms) {
  const out = { P3: {}, P6: {}, raw3: {}, raw6: {}, latest: {} };
  for (const c of CUR) {
    const k = knownAt(c, ms);
    const months = [...k.keys()].sort();
    const latest = months.at(-1);
    const changes = [];
    for (const m of months) if (k.has(monthAdd(m, -1))) changes.push(k.get(m) - k.get(monthAdd(m, -1)));
    const scale = changes.length >= 10 ? sdOf(changes) : NaN;
    // A month missing from the export (AUD 2020-12) takes the value of the last month before it.
    const at = (m) => { for (let x = m, j = 0; j < 12; x = monthAdd(x, -1), j++) if (k.has(x)) return k.get(x); return NaN; };
    const d = (h) => k.get(latest) - at(monthAdd(latest, -h));
    out.raw3[c] = d(3); out.raw6[c] = d(6); out.P3[c] = d(3) / scale; out.P6[c] = d(6) / scale;
    out.latest[c] = { month: latest, value: k.get(latest), scale, n: changes.length };
  }
  return out;
}

// ------------------------------------------------------------------ hourly bars of the dollar pairs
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
    bars, usdBase,
    fixed: (price) => (2 * config.costs.slippagePips * pip + (usdBase ? commission * price : commission)) / price,
    swapLong: own.swapLongPips * pip, swapShort: own.swapShortPips * pip,
  };
}
const LEG = Object.fromEntries(Object.values(SYMBOL).map((s) => [s, loadLeg(s)]));
const hasAll = (key) => Object.values(LEG).every((L) => L.bars.has(key));
function nights(a, b) {
  let n = 0;
  for (let d = dayNumber(a); d < dayNumber(b); d++) { const wd = weekdayOf(d); if (wd >= 1 && wd <= 5) n += wd === 3 ? 3 : 1; }
  return n;
}
/** Currency c against the dollar from key a to key b, side dir (+1 buy c, -1 sell c): bp, cost, swap. */
function legOf(c, a, b, dir) {
  const L = LEG[SYMBOL[c]], x = L.bars.get(a), y = L.bars.get(b);
  if (!x || !y) return null;
  const side = dir * (L.usdBase ? -1 : 1); // side on the dollar pair
  return {
    bp: side * Math.log(y.open / x.open) * 1e4,
    cost: (x.half + y.half + L.fixed(x.open)) * 1e4,
    swap: ((-(side > 0 ? L.swapLong : L.swapShort) * nights(a.slice(0, 10), b.slice(0, 10))) / x.open) * 1e4,
  };
}
/** Key of the 04:00 UTC bar on the first server trading day of month m, and its UTC moment. */
function firstKey(m) {
  for (let d = 1; d <= 7; d++) {
    const date = `${m}-${String(d).padStart(2, "0")}`, k = keyAtUtc(date, 4);
    if (k.slice(0, 10) === date && hasAll(k)) return { key: k, ms: Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, d, 4) };
  }
  return null;
}

// ------------------------------------------------------------------ the table of months
const ROWS = [];
for (let m = "2015-01"; ; m = monthAdd(m, 1)) {
  const entry = firstKey(monthAdd(m, 1)), exit = firstKey(monthAdd(m, 2));
  if (!entry || !exit || exit.key.slice(0, 10) > TO) break;
  const row = { m, entry: entry.key, exit: exit.key, sig: signalsAt(entry.ms), r: { USD: 0 }, cost: { USD: 0 }, swapBuy: { USD: 0 }, swapSell: { USD: 0 } };
  for (const c of CUR) {
    if (c === "USD") continue;
    const buy = legOf(c, entry.key, exit.key, 1), sell = legOf(c, entry.key, exit.key, -1);
    row.r[c] = buy.bp; row.cost[c] = buy.cost; row.swapBuy[c] = buy.swap; row.swapSell[c] = sell.swap;
  }
  for (const name of [...NAMES, "raw3", "raw6"]) for (const c of CUR) if (!Number.isFinite(row.sig[name][c])) throw new Error(`no ${name} for ${c} at ${row.entry}`);
  ROWS.push(row);
}
const N = ROWS.length;
const ranked = (values, curs = CUR) => [...curs].sort((a, b) => values[b] - values[a] || a.localeCompare(b)); // improving fastest first

const mode = process.argv[2] ?? "grid";
console.log(`trading months ${N}: signals ${ROWS[0].m} .. ${ROWS.at(-1).m}, first entry ${ROWS[0].entry}, last exit ${ROWS.at(-1).exit}`);

if (mode === "data") {
  for (const c of CUR) {
    const pub = PUB[c], first = pub.filter((r) => r.kind !== "revised");
    const byMonth = new Map();
    for (const r of pub) { if (!byMonth.has(r.month)) byMonth.set(r.month, []); byMonth.get(r.month).push(r.value); }
    const revs = [...byMonth.values()].filter((v) => v.length > 1).map((v) => v.at(-1) - v[0]);
    const flashes = first.filter((r) => r.kind === "flash").length;
    console.log(`${c} ${SERIES[c].join(" ")}: ${first.length} releases (${flashes} flash), months ${first[0].month} .. ${first.at(-1).month}; months changed after the first print ${revs.filter((x) => x !== 0).length}, mean |change| ${mean(revs.map(Math.abs)).toFixed(2)}, max ${Math.max(...revs.map(Math.abs)).toFixed(1)}; release clock UTC (last 3): ${first.slice(-3).map((r) => utcOf(r.ms)).join(", ")}`);
  }
  console.log("\nknown before the first entry:");
  for (const c of CUR) { const l = ROWS[0].sig.latest[c]; console.log(`  ${c}: latest month ${l.month} = ${l.value}, scale ${l.scale.toFixed(2)} from ${l.n} changes, raw d3 ${f(ROWS[0].sig.raw3[c])} d6 ${f(ROWS[0].sig.raw6[c])}`); }
  console.log("\nscale at the last entry: " + CUR.map((c) => `${c} ${ROWS.at(-1).sig.latest[c].scale.toFixed(2)}`).join(", "));
  console.log("\nranking at each January entry (improving fastest .. falling fastest), P3 | P6:");
  for (const r of ROWS.filter((r) => r.m.endsWith("-12") || r === ROWS[0])) console.log(`  ${r.entry.slice(0, 10)}  ${ranked(r.sig.P3).join(" ")}  |  ${ranked(r.sig.P6).join(" ")}`);
  for (const name of NAMES) {
    const top = Object.fromEntries(CUR.map((c) => [c, 0])), bottom = Object.fromEntries(CUR.map((c) => [c, 0]));
    for (const r of ROWS) { const o = ranked(r.sig[name]); top[o[0]]++; bottom[o.at(-1)]++; }
    console.log(`${name}: months first ${CUR.map((c) => `${c} ${top[c]}`).join(" ")}; months last ${CUR.map((c) => `${c} ${bottom[c]}`).join(" ")}`);
  }
  console.log(`months where P3 and P6 name the same first currency: ${ROWS.filter((r) => ranked(r.sig.P3)[0] === ranked(r.sig.P6)[0]).length} of ${N}`);
  const lagged = CUR.map((c) => `${c} ${ROWS.filter((r) => r.sig.latest[c].month === r.m).length}`).join(", ");
  console.log(`months where the latest known figure is for the signal month itself (flash or early release): ${lagged}`);
  process.exit(0);
}

/** One month of the portfolio; shift moves the signal table in a circle. */
function monthOf(i, { name, k, flip, shift = 0 }) {
  const r = ROWS[i], order = ranked(ROWS[(i + shift) % N].sig[name]);
  const legs = [...order.slice(0, k).map((c) => [c, flip]), ...order.slice(-k).map((c) => [c, -flip])];
  return {
    m: r.m, entry: r.entry, exit: r.exit, legs,
    bp: legs.reduce((a, [c, dir]) => a + dir * r.r[c], 0) / k,
    cost: legs.reduce((a, [c]) => a + r.cost[c], 0) / k,
    swap: legs.reduce((a, [c, dir]) => a + (dir > 0 ? r.swapBuy[c] : r.swapSell[c]), 0) / k,
  };
}
const series = (o) => ROWS.map((_, i) => monthOf(i, o));
function stats(ts) {
  const half = Math.floor(ts.length / 2);
  const net = ts.map((t) => t.bp - t.cost - t.swap), noSwap = ts.map((t) => t.bp - t.cost);
  const years = [...new Set(ts.map((t) => t.m.slice(0, 4)))];
  const yearsPlus = (withSwap) => years.filter((y) => mean(ts.filter((t) => t.m.startsWith(y)).map((t) => t.bp - t.cost - (withSwap ? t.swap : 0))) > 0).length;
  return {
    n: ts.length, bp: mean(ts.map((t) => t.bp)), t: tOf(ts.map((t) => t.bp)), cost: mean(ts.map((t) => t.cost)), swap: mean(ts.map((t) => t.swap)),
    noSwap: mean(noSwap), tNoSwap: tOf(noSwap), net: mean(net), tNet: tOf(net),
    h1: mean(ts.slice(0, half).map((t) => t.bp)), h2: mean(ts.slice(half).map((t) => t.bp)),
    years: years.length, yNet: yearsPlus(true), yNoSwap: yearsPlus(false),
  };
}

if (mode === "first") {
  for (const i of [0, 1]) {
    const t = monthOf(i, { name: "P3", k: 1, flip: 1 }), s = ROWS[i].sig;
    console.log(`signal ${t.m}: ${t.entry} -> ${t.exit}; ${t.legs.map(([c, d]) => `${d > 0 ? "buy" : "sell"} ${c} (P3 ${f(s.P3[c], 2)}: ${s.latest[c].month} ${s.latest[c].value}, d3 ${f(s.raw3[c])}, scale ${s.latest[c].scale.toFixed(2)})`).join(", ")}; bp ${t.bp.toFixed(2)} cost ${t.cost.toFixed(2)} swap ${t.swap.toFixed(2)}`);
    for (const [c, d] of t.legs) {
      if (c === "USD") { console.log(`    USD ${d > 0 ? "buy" : "sell"}: no leg`); continue; }
      const r = ROWS[i];
      console.log(`    ${c} ${d > 0 ? "buy" : "sell"}: open ${LEG[SYMBOL[c]].bars.get(r.entry).open} -> ${LEG[SYMBOL[c]].bars.get(r.exit).open}, r(buy) ${r.r[c].toFixed(2)} cost ${r.cost[c].toFixed(2)} swap ${(d > 0 ? r.swapBuy[c] : r.swapSell[c]).toFixed(2)}`);
    }
  }
  process.exit(0);
}

console.log(`shifts per cell: ${N - 2 * MIN_SHIFT + 1}`);
console.log("main = buy the k currencies with the index improving fastest against the k with it falling fastest; other = the reverse. bp per month before costs; noSwap / net after costs without / with swaps; halves by time before costs; ctrl = share of shifts beaten before costs; years+ = years positive after costs with swaps / without\n");
const head = [pad("cell", 16), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("years+", 7)].join(" ");
function block(title, names, withControl) {
  console.log(title);
  console.log(head);
  for (const name of names) for (const k of KS) {
    let ctl = null;
    if (withControl) {
      const real = mean(series({ name, k, flip: 1 }).map((t) => t.bp));
      let beaten = 0, total = 0;
      for (let sh = MIN_SHIFT; sh <= N - MIN_SHIFT; sh++) { total++; if (real > mean(series({ name, k, flip: 1, shift: sh }).map((t) => t.bp))) beaten++; }
      ctl = beaten / total;
    }
    for (const flip of [1, -1]) {
      const s = stats(series({ name, k, flip }));
      const c = ctl === null ? "" : ((flip > 0 ? ctl : 1 - ctl) * 100).toFixed(1);
      console.log([pad(`${name} k${k} ${flip > 0 ? "main" : "other"}`, 16), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.swap), 6), lpad(f(s.noSwap), 7), lpad(f(s.tNoSwap, 2), 6), lpad(f(s.net), 7), lpad(f(s.tNet, 2), 6), lpad(f(s.h1), 7), lpad(f(s.h2), 7), lpad(c, 6), lpad(`${s.yNet}/${s.yNoSwap}`, 7)].join(" "));
    }
  }
  console.log("");
}
block("MAIN: changes in units of each index's own monthly change", NAMES, true);
block("informational: raw changes in index points", ["raw3", "raw6"], false);
