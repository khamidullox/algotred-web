// The government yield curve across seven currencies (TZ 17.76): its level (the spot part of carry, for a
// swap-free account) and its slope. USD, EUR, JPY, GBP, AUD, CAD, CHF; New Zealand has no yields in the project
// (TZ 17.33). Dev only: no yield dated after 2021-12-08 and no hourly price after 2021-12-08 is read.
//
// Source: data/raw/research-rates/yields.csv (git-ignored), built by research/rates-data.mjs from the official
// files downloaded for TZ 17.33: 2-year and 5-year government yields per cent a year, one row per day.
// Known at entry: at the entry day E (first server trading day of month m+1, 04:00 UTC) each series takes its
// latest value dated at least 4 calendar days before E, so a value published a full business day late is still
// in time. A value older than 14 days before E stops the script.
// Signals per currency (bigger = buy in the main reading):
//   L  = (y2 + y5) / 2                  the level; main reading buys the high-yield currencies (the forward-premium
//                                       puzzle: high-rate currencies did not fall as interest parity says)
//   S  = y5 - y2                        the slope of the curve
//   dS = S(now) - S(91 days earlier)    the change of the slope over three months, both taken by the same rule
// Main reading: buy the k currencies with the biggest signal against the k with the smallest, equal weights,
// k = 1, 2, 3; from the open of the 04:00 UTC H1 bar on the first trading day of month m+1 to the same bar of
// month m+2, costs both ways every month, swaps per night (Wednesday triple), a swap-free account apart.
// Controls, both before costs, ties counted as half: (1) the signal table shifted in a circle by 12 months and
// more (all such shifts); (2) the currency labels permuted, one fixed permutation for all months (all 5040).
// The level barely changes rank over the years, so for it the shifts alone cannot tell timing from luck.
//
// Usage: node research/fx-curve.mjs data    the series read, ranks by year
//        node research/fx-curve.mjs first   mechanics check: the first two months of L k1
//        node research/fx-curve.mjs grid    the grid and the informational variants
//        node research/fx-curve.mjs detail  after the grid: what the reverse reading of S with k 1 holds
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08";
const CUR = ["USD", "EUR", "JPY", "GBP", "AUD", "CAD", "CHF"];
const SYMBOL = { EUR: "EURUSD", JPY: "USDJPY", GBP: "GBPUSD", AUD: "AUDUSD", CAD: "USDCAD", CHF: "USDCHF" };
const KS = [1, 2, 3], MIN_SHIFT = 12, NAMES = ["L", "S", "dS"], LAG_DAYS = 4, MAX_AGE_DAYS = 14;

const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sdOf = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)) * (xs.length / (xs.length - 1))); };
function tOf(xs) { if (xs.length < 3) return NaN; const sd = sdOf(xs); return sd === 0 ? NaN : mean(xs) / (sd / Math.sqrt(xs.length)); }
const f = (x, d = 1) => (!Number.isFinite(x) ? "n/a" : (x >= 0 ? "+" : "") + x.toFixed(d));
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const dayNumber = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400e3;
const dateOf = (day) => new Date(day * 86400e3).toISOString().slice(0, 10);
const weekdayOf = (day) => (day + 4) % 7;
const monthAdd = (m, k) => { const n = +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1) + k; return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`; };
const serverFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: config.brokerTimeZone ?? "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const keyAtUtc = (date, hour) => serverFormat.format(new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hour))).replace("T", " ");

// ------------------------------------------------------------------ the yields
const YIELD = {}; // "USD2" -> sorted [date, value]
{
  const lines = readFileSync("data/raw/research-rates/yields.csv", "utf8").split(/\r?\n/).filter((l) => l.trim() !== "");
  const head = lines[0].split(",");
  for (const c of CUR) for (const t of ["2", "5"]) { if (!head.includes(c + t)) throw new Error(`no ${c + t} column`); YIELD[c + t] = []; }
  for (const l of lines.slice(1)) {
    const p = l.split(",");
    if (p[0] > TO) break; // nothing after the end of dev is read
    head.forEach((h, j) => { if (YIELD[h] && p[j] !== "") YIELD[h].push([p[0], +p[j]]); });
  }
}
/** The latest value of a series dated on or before date; stops if it is older than MAX_AGE_DAYS. */
function valueAt(name, date) {
  const s = YIELD[name];
  let lo = 0, hi = s.length - 1, at = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (s[mid][0] <= date) { at = mid; lo = mid + 1; } else hi = mid - 1; }
  if (at < 0 || dayNumber(date) - dayNumber(s[at][0]) > MAX_AGE_DAYS) throw new Error(`no fresh ${name} at ${date}`);
  return { date: s[at][0], value: s[at][1] };
}
/** Signals known at entry day E. */
function signalsAt(entryDate) {
  const asOf = dateOf(dayNumber(entryDate) - LAG_DAYS), before = dateOf(dayNumber(asOf) - 91);
  const out = { asOf, L: {}, S: {}, dS: {}, L2: {}, L5: {}, y: {} };
  for (const c of CUR) {
    const a2 = valueAt(c + "2", asOf), a5 = valueAt(c + "5", asOf), b2 = valueAt(c + "2", before), b5 = valueAt(c + "5", before);
    out.L[c] = (a2.value + a5.value) / 2; out.S[c] = a5.value - a2.value; out.dS[c] = out.S[c] - (b5.value - b2.value);
    out.L2[c] = a2.value; out.L5[c] = a5.value;
    out.y[c] = { y2: a2, y5: a5, b2, b5 };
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
/** Key of the 04:00 UTC bar on the first server trading day of month m. */
function firstKey(m) {
  for (let d = 1; d <= 7; d++) {
    const date = `${m}-${String(d).padStart(2, "0")}`, k = keyAtUtc(date, 4);
    if (k.slice(0, 10) === date && hasAll(k)) return { key: k, date };
  }
  return null;
}

// ------------------------------------------------------------------ the table of months
const ROWS = [];
for (let m = "2015-01"; ; m = monthAdd(m, 1)) {
  const entry = firstKey(monthAdd(m, 1)), exit = firstKey(monthAdd(m, 2));
  if (!entry || !exit || exit.key.slice(0, 10) > TO) break;
  const row = { m, entry: entry.key, exit: exit.key, sig: signalsAt(entry.date), r: { USD: 0 }, cost: { USD: 0 }, swapBuy: { USD: 0 }, swapSell: { USD: 0 } };
  for (const c of CUR) {
    if (c === "USD") continue;
    const buy = legOf(c, entry.key, exit.key, 1), sell = legOf(c, entry.key, exit.key, -1);
    row.r[c] = buy.bp; row.cost[c] = buy.cost; row.swapBuy[c] = buy.swap; row.swapSell[c] = sell.swap;
  }
  for (const name of [...NAMES, "L2", "L5"]) for (const c of CUR) if (!Number.isFinite(row.sig[name][c])) throw new Error(`no ${name} for ${c} at ${row.entry}`);
  ROWS.push(row);
}
const N = ROWS.length;
const ranked = (values, curs = CUR) => [...curs].sort((a, b) => values[b] - values[a] || a.localeCompare(b)); // biggest first

const mode = process.argv[2] ?? "grid";
console.log(`trading months ${N}: signals ${ROWS[0].m} .. ${ROWS.at(-1).m}, first entry ${ROWS[0].entry}, last exit ${ROWS.at(-1).exit}`);

if (mode === "data") {
  for (const c of CUR) for (const t of ["2", "5"]) { const s = YIELD[c + t]; console.log(`${c}${t}: ${s.length} values ${s[0][0]} .. ${s.at(-1)[0]}, dev range ${Math.min(...s.map((x) => x[1])).toFixed(2)} .. ${Math.max(...s.map((x) => x[1])).toFixed(2)}`); }
  const ages = ROWS.flatMap((r) => CUR.flatMap((c) => [r.sig.y[c].y2, r.sig.y[c].y5].map((v) => dayNumber(r.entry.slice(0, 10)) - dayNumber(v.date))));
  console.log(`age of the values used at entry, days: min ${Math.min(...ages)}, max ${Math.max(...ages)}, mean ${mean(ages).toFixed(1)}`);
  console.log(`\nknown at the first entry ${ROWS[0].entry} (as of ${ROWS[0].sig.asOf}):`);
  for (const c of CUR) { const y = ROWS[0].sig.y[c]; console.log(`  ${c}: 2y ${y.y2.value.toFixed(3)} (${y.y2.date}) 5y ${y.y5.value.toFixed(3)} (${y.y5.date}); L ${ROWS[0].sig.L[c].toFixed(3)} S ${ROWS[0].sig.S[c].toFixed(3)} dS ${f(ROWS[0].sig.dS[c], 3)} (3 months before: ${y.b2.date})`); }
  console.log("\nranking at each January entry (biggest .. smallest), L | S | dS:");
  for (const r of ROWS.filter((r) => r.m.endsWith("-12") || r === ROWS[0])) console.log(`  ${r.entry.slice(0, 10)}  ${ranked(r.sig.L).join(" ")}  |  ${ranked(r.sig.S).join(" ")}  |  ${ranked(r.sig.dS).join(" ")}`);
  for (const name of NAMES) {
    const top = Object.fromEntries(CUR.map((c) => [c, 0])), bottom = Object.fromEntries(CUR.map((c) => [c, 0]));
    for (const r of ROWS) { const o = ranked(r.sig[name]); top[o[0]]++; bottom[o.at(-1)]++; }
    console.log(`${name}: months first ${CUR.map((c) => `${c} ${top[c]}`).join(" ")}; months last ${CUR.map((c) => `${c} ${bottom[c]}`).join(" ")}`);
  }
  const same = (a, b) => ROWS.filter((r) => ranked(r.sig[a])[0] === ranked(r.sig[b])[0] && ranked(r.sig[a]).at(-1) === ranked(r.sig[b]).at(-1)).length;
  console.log(`months where two signals name the same first and last currency: L-S ${same("L", "S")}, L-dS ${same("L", "dS")}, S-dS ${same("S", "dS")} of ${N}`);
  process.exit(0);
}

/** One month of the portfolio; shift moves the signal table in a circle. */
function monthOf(i, { name, k, flip, shift = 0, perm = null }) {
  const own = ROWS[(i + shift) % N].sig[name];
  const values = perm === null ? own : Object.fromEntries(CUR.map((c, j) => [c, own[CUR[perm[j]]]]));
  const r = ROWS[i], order = ranked(values);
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
    const t = monthOf(i, { name: "L", k: 1, flip: 1 }), s = ROWS[i].sig;
    console.log(`signal ${t.m} (as of ${s.asOf}): ${t.entry} -> ${t.exit}; ${t.legs.map(([c, d]) => `${d > 0 ? "buy" : "sell"} ${c} (L ${s.L[c].toFixed(3)}: 2y ${s.y[c].y2.value} 5y ${s.y[c].y5.value} on ${s.y[c].y2.date})`).join(", ")}; bp ${t.bp.toFixed(2)} cost ${t.cost.toFixed(2)} swap ${t.swap.toFixed(2)}`);
    for (const [c, d] of t.legs) {
      if (c === "USD") { console.log(`    USD ${d > 0 ? "buy" : "sell"}: no leg`); continue; }
      const r = ROWS[i];
      console.log(`    ${c} ${d > 0 ? "buy" : "sell"}: open ${LEG[SYMBOL[c]].bars.get(r.entry).open} -> ${LEG[SYMBOL[c]].bars.get(r.exit).open}, r(buy) ${r.r[c].toFixed(2)} cost ${r.cost[c].toFixed(2)} swap ${(d > 0 ? r.swapBuy[c] : r.swapSell[c]).toFixed(2)}`);
    }
  }
  const t = monthOf(0, { name: "dS", k: 1, flip: 1 }), s = ROWS[0].sig;
  console.log(`dS k1, first month: ${t.legs.map(([c, d]) => `${d > 0 ? "buy" : "sell"} ${c} (S ${s.S[c].toFixed(3)} now, ${(s.y[c].b5.value - s.y[c].b2.value).toFixed(3)} on ${s.y[c].b2.date}, dS ${f(s.dS[c], 3)})`).join(", ")}; bp ${t.bp.toFixed(2)}`);
  process.exit(0);
}

function permutations(n) {
  if (n === 1) return [[0]];
  return permutations(n - 1).flatMap((p) => Array.from({ length: n }, (_, at) => [...p.slice(0, at), n - 1, ...p.slice(at)]));
}
const PERMS = permutations(CUR.length);
if (mode === "detail") {
  // After the grid (TZ 17.76 result): what the reverse reading of S with k 1 holds. Not part of the condition.
  const ts = series({ name: "S", k: 1, flip: -1 });
  const legs = {};
  for (const t of ts) for (const [c, d] of t.legs) { const key = (d > 0 ? "buy " : "sell ") + c; legs[key] = (legs[key] ?? 0) + 1; }
  console.log("S k1 reverse, legs: " + Object.entries(legs).sort((a, b) => b[1] - a[1]).map(([k, n]) => k + " " + n).join(", "));
  for (const y of [...new Set(ts.map((t) => t.m.slice(0, 4)))]) { const v = ts.filter((t) => t.m.startsWith(y)).map((t) => t.bp - t.cost); console.log("  " + y + ": " + v.length + " months, swap-free " + f(mean(v)) + " bp a month"); }
  const withJpy = ts.filter((t) => t.legs.some(([c, d]) => c === "JPY" && d > 0)), without = ts.filter((t) => !t.legs.some(([c, d]) => c === "JPY" && d > 0));
  console.log("  months buying JPY: " + withJpy.length + ", swap-free " + f(mean(withJpy.map((t) => t.bp - t.cost))) + " (t " + f(tOf(withJpy.map((t) => t.bp - t.cost)), 2) + "); other months: " + without.length + ", " + f(mean(without.map((t) => t.bp - t.cost))) + " (t " + f(tOf(without.map((t) => t.bp - t.cost)), 2) + ")");
  const fixed = (buy, sells) => ROWS.map((r) => r.r[buy] - mean(sells.map((c) => r.r[c])));
  for (const sells of [["USD"], ["EUR"], ["USD", "EUR"], CUR.filter((c) => c !== "JPY")]) { const v = fixed("JPY", sells); console.log("  always buy JPY against " + sells.join("+") + ": " + f(mean(v)) + " bp a month before costs (t " + f(tOf(v), 2) + ")"); }
  process.exit(0);
}

console.log(`shifts per cell: ${N - 2 * MIN_SHIFT + 1}; label permutations: ${PERMS.length}`);
console.log("main = buy the k currencies with the biggest signal against the k with the smallest; other = the reverse. bp per month before costs; noSwap / net after costs without / with swaps; halves by time before costs; ctrl / perm = share of shifts / of label permutations beaten before costs; years+ = years positive after costs with swaps / without\n");
const head = [pad("cell", 16), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("perm", 6), lpad("years+", 7)].join(" ");
function block(title, names, withControl) {
  console.log(title);
  console.log(head);
  for (const name of names) for (const k of KS) {
    let ctl = null, prm = null;
    if (withControl) {
      const real = mean(series({ name, k, flip: 1 }).map((t) => t.bp));
      const share = (others) => others.reduce((a, x) => a + (real > x + 1e-9 ? 1 : Math.abs(real - x) <= 1e-9 ? 0.5 : 0), 0) / others.length;
      const shifts = [];
      for (let sh = MIN_SHIFT; sh <= N - MIN_SHIFT; sh++) shifts.push(mean(series({ name, k, flip: 1, shift: sh }).map((t) => t.bp)));
      ctl = share(shifts);
      prm = share(PERMS.map((perm) => mean(series({ name, k, flip: 1, perm }).map((t) => t.bp))));
    }
    for (const flip of [1, -1]) {
      const s = stats(series({ name, k, flip }));
      const c = ctl === null ? "" : ((flip > 0 ? ctl : 1 - ctl) * 100).toFixed(1), p = prm === null ? "" : ((flip > 0 ? prm : 1 - prm) * 100).toFixed(1);
      console.log([pad(`${name} k${k} ${flip > 0 ? "main" : "other"}`, 16), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.swap), 6), lpad(f(s.noSwap), 7), lpad(f(s.tNoSwap, 2), 6), lpad(f(s.net), 7), lpad(f(s.tNet, 2), 6), lpad(f(s.h1), 7), lpad(f(s.h2), 7), lpad(c, 6), lpad(p, 6), lpad(`${s.yNet}/${s.yNoSwap}`, 7)].join(" "));
    }
  }
  console.log("");
}
block("MAIN: level L, slope S, change of slope dS", NAMES, true);
block("informational: the level from one maturity only", ["L2", "L5"], false);
