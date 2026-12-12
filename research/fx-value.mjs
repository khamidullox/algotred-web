// Currency value: buy the currencies that are cheap against their price levels, sell the dear ones (TZ 17.72).
// Eight currencies: USD, EUR, JPY, GBP, AUD, NZD, CAD, CHF. Dev only: no rate or price index for a month
// after 2021-11 is read, and no hourly price after 2021-12-08.
//
// Files (data/raw/research-value, downloaded 2026-12-12):
//   ecb_exr_month_end.csv  ECB EXR, units per EUR on the last business day of each month, 1999-01 on;
//   oecd_cpi.csv           OECD DF_PRICES_ALL consumer prices (2015 = 100): monthly for USA, EA20, GBR, CAN,
//                          CHE; quarterly for AUS and NZL; JPN only to 2021-06 (used for a cross-check);
//   estat_zmi2025s.csv     Statistics Bureau of Japan, national CPI "All items" (2025 = 100), monthly, Shift-JIS.
// Price level known at the end of month t: the value for month t-2 (monthly), or the last quarter that
// ended in month t-2 or earlier (quarterly). Each figure is out within about seven weeks of its month.
// Real exchange rate of currency c against the dollar, logs: q_c(t) = s_c(t) + p_c(t) - p_USD(t),
// s_c = dollars per unit of c from the ECB rates, p = log price level known at the end of month t.
// The ranking across currencies does not depend on the choice of the dollar as the reference.
// Signals at the end of month t (bigger = cheaper):
//   V1 = -(q_c(t) - mean of q_c over months t-66 .. t-54), the five-year change (Asness, Moskowitz, Pedersen 2013);
//   V2 = -(q_c(t) - mean of q_c over 1999-01 .. t), the distance from its own history since 1999.
// Main reading: buy the k cheapest currencies against the k dearest, equal weights, k = 1, 2, 3
// (k = 1 is one cross, k = 2 four, k = 3 nine). The other side with its own swaps.
// Trade: from the open of the H1 bar starting 04:00 UTC (09:00 Tashkent) on the first server trading day
// of month t+1 to the same bar of the first trading day of month t+2; every position is closed and
// opened again each month (costs both ways every month). Legs and costs as in fx-snb.mjs (TZ 17.70):
// each currency against the dollar, half the bar's spread (not below the floor) on each fill, slippage,
// commission, swaps per night (Wednesday triple); the dollar itself has no leg.
// Control: the monthly signal table shifted in a circle by 12 months and more (all such shifts).
//
// Usage: node research/fx-value.mjs data    cross-checks, coverage, ranks by year
//        node research/fx-value.mjs grid    the grid
//        node research/fx-value.mjs first   mechanics check: the first two months of V1 k1 main
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08", LAST_MONTH = "2021-11";
const DIR = "data/raw/research-value";
const CUR = ["USD", "EUR", "JPY", "GBP", "AUD", "NZD", "CAD", "CHF"];
const AREA = { USD: "USA", EUR: "EA20", JPY: "JPN", GBP: "GBR", AUD: "AUS", NZD: "NZL", CAD: "CAN", CHF: "CHE" };
const SYMBOL = { EUR: "EURUSD", JPY: "USDJPY", GBP: "GBPUSD", AUD: "AUDUSD", NZD: "NZDUSD", CAD: "USDCAD", CHF: "USDCHF" };
const KS = [1, 2, 3], MIN_SHIFT = 12;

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

// ------------------------------------------------------------------ rates and price levels
const EUR_RATE = Object.fromEntries(CUR.map((c) => [c, new Map()])); // units of c per EUR
for (const line of readFileSync(`${DIR}/ecb_exr_month_end.csv`, "utf8").trim().split(/\r?\n/).slice(1)) {
  const p = line.split(",");
  if (p[6] > LAST_MONTH) continue; // nothing after the end of dev is read
  EUR_RATE[p[2]].set(p[6], +p[7]);
}
EUR_RATE.EUR = new Map([...EUR_RATE.USD.keys()].map((m) => [m, 1]));
/** log of dollars per unit of c at the end of month m. */
const sOf = (c, m) => (c === "USD" ? 0 : Math.log(EUR_RATE.USD.get(m) / EUR_RATE[c].get(m)));

const CPI = {}; // area -> { M: Map(month -> value), Q: Map("YYYY-Qn" -> value) }
for (const line of readFileSync(`${DIR}/oecd_cpi.csv`, "utf8").trim().split(/\r?\n/).slice(1)) {
  const p = line.split(",");
  const area = p[1], freq = p[2], period = p[9], value = +p[10];
  if ((freq === "M" ? period : `${period.slice(0, 4)}-${String(+period.slice(-1) * 3).padStart(2, "0")}`) > LAST_MONTH) continue;
  CPI[area] ??= { M: new Map(), Q: new Map() };
  CPI[area][freq].set(period, value);
}
const OECD_JPN = CPI.JPN.M;
CPI.JPN = { M: new Map(), Q: new Map() };
{
  const text = new TextDecoder("shift_jis").decode(readFileSync(`${DIR}/estat_zmi2025s.csv`));
  const lines = text.split(/\r?\n/);
  if (!/^Group\/Item,All items/.test(lines[1])) throw new Error("e-Stat header changed");
  for (const line of lines) {
    const m = /^(\d{4})(\d{2}),([\d.]+)/.exec(line);
    if (!m) continue;
    const month = `${m[1]}-${m[2]}`;
    if (month > LAST_MONTH) continue;
    CPI.JPN.M.set(month, +m[3]);
  }
}
const QUARTERLY = new Set(["AUS", "NZL"]);
/** log price level of currency c known at the end of month m (value for month m-2, or the last quarter ended by then). */
function pOf(c, m) {
  const area = AREA[c], src = CPI[area], ref = monthAdd(m, -2);
  if (!QUARTERLY.has(area)) { const v = src.M.get(ref); return v ? Math.log(v) : NaN; }
  const y = +ref.slice(0, 4), mo = +ref.slice(5, 7), q = Math.floor(mo / 3); // quarters fully ended by month ref
  const key = q === 0 ? `${y - 1}-Q4` : `${y}-Q${q}`;
  const v = src.Q.get(key);
  return v ? Math.log(v) : NaN;
}
const qOf = (c, m) => sOf(c, m) + pOf(c, m) - pOf("USD", m);

const MONTHS = [];
for (let m = "1999-01"; m <= LAST_MONTH; m = monthAdd(m, 1)) MONTHS.push(m);
const Q = Object.fromEntries(CUR.map((c) => [c, new Map(MONTHS.map((m) => [m, qOf(c, m)]))]));
function signal(name, c, m) {
  const now = Q[c].get(m);
  if (!Number.isFinite(now)) return NaN;
  let past;
  if (name === "V1") { past = []; for (let j = 54; j <= 66; j++) past.push(Q[c].get(monthAdd(m, -j))); }
  else past = MONTHS.filter((x) => x <= m).map((x) => Q[c].get(x));
  if (past.length === 0 || !past.every(Number.isFinite)) return NaN;
  return -(now - mean(past));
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
    bars.set(`${date} ${p[1].slice(0, 5)}`, { open, close: +p[5], half: (Math.max(+p[8], floor) * point) / 2 / open });
  }
  return {
    symbol, bars, usdBase,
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
/** Buying currency c against the dollar from key a to key b with side dir (+1 buy c, -1 sell c): bp, cost, swap. */
function legOf(c, a, b, dir) {
  if (c === "USD") return { bp: 0, cost: 0, swap: 0 };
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
    if (k.slice(0, 10) === date && hasAll(k)) return k;
  }
  return null;
}

// ------------------------------------------------------------------ the trading months
const TRADE = []; // signal month m, held from the first trading day of m+1 to that of m+2
for (const m of MONTHS) {
  const entry = firstKey(monthAdd(m, 1)), exit = firstKey(monthAdd(m, 2));
  if (!entry || !exit || exit.slice(0, 10) > TO) continue;
  const row = { m, entry, exit };
  for (const name of ["V1", "V2"]) row[name] = Object.fromEntries(CUR.map((c) => [c, signal(name, c, m)]));
  if (CUR.every((c) => Number.isFinite(row.V1[c]) && Number.isFinite(row.V2[c]))) TRADE.push(row);
}
const ranked = (values) => [...CUR].sort((a, b) => values[b] - values[a] || a.localeCompare(b)); // cheapest first

const mode = process.argv[2] ?? "grid";
console.log(`months read 1999-01 .. ${LAST_MONTH}; trading months ${TRADE.length}: signals ${TRADE[0].m} .. ${TRADE.at(-1).m}, first entry ${TRADE[0].entry}, last exit ${TRADE.at(-1).exit}`);

if (mode === "data") {
  // e-Stat against the OECD series for Japan, both as growth since 2015-01
  const pairs = ["2015-06", "2017-12", "2019-12", "2021-06"].map((m) => `${m}: e-Stat ${f((CPI.JPN.M.get(m) / CPI.JPN.M.get("2015-01") - 1) * 100, 2)}% OECD ${f((OECD_JPN.get(m) / OECD_JPN.get("2015-01") - 1) * 100, 2)}%`);
  console.log("Japan CPI since 2015-01:", pairs.join("; "));
  // ECB month-end against the MT5 daily close of the same day (EURUSD, USDJPY)
  const d1 = (symbol) => new Map(readFileSync(`${config.dataDir}/${symbol}_D1.csv`, "utf8").split(/\r?\n/).slice(1).filter(Boolean).map((l) => { const p = l.split("\t"); return [p[0].replaceAll(".", "-"), +p[4]]; }));
  const E = d1("EURUSD"), J = d1("USDJPY");
  for (const [m, date] of [["2016-06", "2016-06-30"], ["2018-12", "2018-12-31"], ["2020-12", "2020-12-31"]]) {
    console.log(`${m}: ECB USD/EUR ${EUR_RATE.USD.get(m)} vs MT5 EURUSD close ${E.get(date)}; ECB JPY per USD ${(EUR_RATE.JPY.get(m) / EUR_RATE.USD.get(m)).toFixed(3)} vs MT5 USDJPY close ${J.get(date)}`);
  }
  for (const c of CUR) console.log(`${c}: q ${f(Q[c].get("2015-01"), 3)} (2015-01) ${f(Q[c].get("2021-10"), 3)} (2021-10); price level known at 2015-03 from ${AREA[c]} ${Math.exp(pOf(c, "2015-03")).toFixed(2)}`);
  console.log("\ncheapest .. dearest at the end of each December (V1 | V2):");
  for (const r of TRADE.filter((r) => r.m.endsWith("-12") || r === TRADE[0])) console.log(`  ${r.m}  ${ranked(r.V1).join(" ")}  |  ${ranked(r.V2).join(" ")}`);
  const same = TRADE.filter((r) => ranked(r.V1)[0] === ranked(r.V2)[0]).length;
  console.log(`months where V1 and V2 name the same cheapest currency: ${same} of ${TRADE.length}`);
  process.exit(0);
}

/** One month of the portfolio for signal name and k; shift moves the signal table in a circle. */
function monthOf(i, name, k, flip, shift = 0) {
  const r = TRADE[i], s = TRADE[(i + shift) % TRADE.length];
  const order = ranked(s[name]);
  const cheap = order.slice(0, k), dear = order.slice(-k);
  const parts = [...cheap.map((c) => [c, flip]), ...dear.map((c) => [c, -flip])].map(([c, dir]) => ({ c, dir, ...legOf(c, r.entry, r.exit, dir) }));
  if (parts.some((p) => !Number.isFinite(p.bp))) return null;
  const sum = (key) => parts.reduce((a, p) => a + p[key], 0) / k;
  return { m: r.m, entry: r.entry, exit: r.exit, cheap, dear, bp: sum("bp"), cost: sum("cost"), swap: sum("swap"), parts };
}
function stats(ts) {
  const half = Math.floor(ts.length / 2);
  const net = ts.map((t) => t.bp - t.cost - t.swap), noSwap = ts.map((t) => t.bp - t.cost);
  const years = [...new Set(ts.map((t) => t.m.slice(0, 4)))];
  const yearsPlus = (key) => years.filter((y) => mean(ts.filter((t) => t.m.startsWith(y)).map((t) => t.bp - t.cost - (key === "net" ? t.swap : 0))) > 0).length;
  return {
    n: ts.length, bp: mean(ts.map((t) => t.bp)), t: tOf(ts.map((t) => t.bp)), cost: mean(ts.map((t) => t.cost)), swap: mean(ts.map((t) => t.swap)),
    noSwap: mean(noSwap), tNoSwap: tOf(noSwap), net: mean(net), tNet: tOf(net),
    h1: mean(ts.slice(0, half).map((t) => t.bp)), h2: mean(ts.slice(half).map((t) => t.bp)),
    years: years.length, yNet: yearsPlus("net"), yNoSwap: yearsPlus("noSwap"),
  };
}

if (mode === "past" || mode === "pastdata") {
  // The same signals on 2004-07 .. 2014-12 (TZ 17.73), before the project's prices start: traded at the
  // ECB month-end rates, from the end of month t to the end of month t+1. Costs: for each currency the
  // mean cost of its dollar leg per month on dev (spread, slippage, commission); no swaps (swap-free account).
  // Informational: the same with cost x2, and a one-month skip (held from the end of t+1 to the end of t+2).
  const PAST = [];
  for (const m of MONTHS) {
    if (m < "2004-07" || m > "2014-12") continue;
    const next = monthAdd(m, 1), skip = monthAdd(m, 2);
    const row = { m };
    for (const name of ["V1", "V2"]) row[name] = Object.fromEntries(CUR.map((c) => [c, signal(name, c, m)]));
    row.r = Object.fromEntries(CUR.map((c) => [c, (sOf(c, next) - sOf(c, m)) * 1e4]));
    row.rSkip = Object.fromEntries(CUR.map((c) => [c, skip <= "2015-01" ? (sOf(c, skip) - sOf(c, next)) * 1e4 : NaN]));
    if (CUR.every((c) => [row.V1[c], row.V2[c], row.r[c]].every(Number.isFinite))) PAST.push(row);
  }
  const COST = Object.fromEntries(CUR.map((c) => [c, c === "USD" ? 0 : mean(TRADE.map((r) => legOf(c, r.entry, r.exit, 1).cost))]));
  const np = PAST.length;
  console.log(`past months ${np}: signals ${PAST[0].m} .. ${PAST.at(-1).m}; shifts per cell ${np - 2 * MIN_SHIFT + 1}`);
  console.log("cost per dollar leg and month, bp, mean on dev: " + CUR.filter((c) => c !== "USD").map((c) => `${c} ${COST[c].toFixed(2)}`).join(", "));
  if (mode === "pastdata") {
    console.log("\ncheapest .. dearest at the end of each December (V1 | V2):");
    for (const r of PAST.filter((r) => r.m.endsWith("-12") || r === PAST[0])) console.log(`  ${r.m}  ${ranked(r.V1).join(" ")}  |  ${ranked(r.V2).join(" ")}`);
    process.exit(0);
  }
  const pastMonth = (i, name, k, flip, shift = 0, key = "r", costMult = 1) => {
    const r = PAST[i], order = ranked(PAST[(i + shift) % np][name]);
    const legs = [...order.slice(0, k).map((c) => [c, flip]), ...order.slice(-k).map((c) => [c, -flip])];
    const bp = legs.reduce((a, [c, dir]) => a + dir * r[key][c], 0) / k;
    const cost = (legs.reduce((a, [c]) => a + COST[c], 0) / k) * costMult;
    return Number.isFinite(bp) ? { m: r.m, bp, cost, swap: 0 } : null;
  };
  const series = (name, k, flip, shift = 0, key = "r", costMult = 1) => PAST.map((_, i) => pastMonth(i, name, k, flip, shift, key, costMult)).filter(Boolean);
  console.log("\nmain = cheapest k against dearest k; bp per month before costs; net = after the cost estimate, no swaps; ctrl = share of shifts beaten before costs; years+ = years positive after costs; x2 = net with the cost doubled; skip = before costs, held one month later\n");
  console.log([pad("cell", 14), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("years+", 7), lpad("x2 net", 7), lpad("t", 6), lpad("skip", 7), lpad("t", 6)].join(" "));
  for (const name of ["V1", "V2"]) for (const k of KS) {
    const real = mean(series(name, k, 1).map((t) => t.bp));
    let beaten = 0, total = 0;
    for (let sh = MIN_SHIFT; sh <= np - MIN_SHIFT; sh++) { total++; if (real > mean(series(name, k, 1, sh).map((t) => t.bp))) beaten++; }
    for (const flip of [1, -1]) {
      const s = stats(series(name, k, flip)), x2 = stats(series(name, k, flip, 0, "r", 2)), sk = stats(series(name, k, flip, 0, "rSkip"));
      const c = flip > 0 ? beaten / total : 1 - beaten / total;
      console.log([pad(`${name} k${k} ${flip > 0 ? "main" : "other"}`, 14), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.noSwap), 7), lpad(f(s.tNoSwap, 2), 6), lpad(f(s.h1), 7), lpad(f(s.h2), 7), lpad((c * 100).toFixed(1), 6), lpad(`${s.yNoSwap}/${s.years}`, 7), lpad(f(x2.noSwap), 7), lpad(f(x2.tNoSwap, 2), 6), lpad(f(sk.bp), 7), lpad(f(sk.t, 2), 6)].join(" "));
    }
  }
  process.exit(0);
}

if (mode === "first") {
  for (const i of [0, 1]) {
    const t = monthOf(i, "V1", 1, 1);
    console.log(`signal ${t.m}: buy ${t.cheap} sell ${t.dear}; ${t.entry} -> ${t.exit}; bp ${t.bp.toFixed(2)} cost ${t.cost.toFixed(2)} swap ${t.swap.toFixed(2)}`);
    for (const p of t.parts) console.log(`    ${p.c} ${p.dir > 0 ? "buy" : "sell"} bp ${p.bp.toFixed(2)} cost ${p.cost.toFixed(2)} swap ${p.swap.toFixed(2)}`);
  }
  process.exit(0);
}

const n = TRADE.length;
console.log(`shifts per cell: ${n - 2 * MIN_SHIFT + 1}`);
console.log("main = buy the cheapest k against the dearest k; other = the reverse. bp per month before costs, basis points; noSwap / net after costs without / with swaps; t by months; halves by time before costs; ctrl = share of shifts beaten before costs; years+ = years positive after costs with swaps / without\n");
console.log([pad("cell", 14), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("years+", 7)].join(" "));
for (const name of ["V1", "V2"]) for (const k of KS) {
  const real = mean(TRADE.map((_, i) => monthOf(i, name, k, 1)).filter(Boolean).map((t) => t.bp));
  let beaten = 0, total = 0;
  for (let sh = MIN_SHIFT; sh <= n - MIN_SHIFT; sh++) {
    const m = mean(TRADE.map((_, i) => monthOf(i, name, k, 1, sh)).filter(Boolean).map((t) => t.bp));
    total++;
    if (real > m) beaten++;
  }
  for (const flip of [1, -1]) {
    const s = stats(TRADE.map((_, i) => monthOf(i, name, k, flip)).filter(Boolean));
    const c = flip > 0 ? beaten / total : 1 - beaten / total;
    console.log([pad(`${name} k${k} ${flip > 0 ? "main" : "other"}`, 14), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.swap), 6), lpad(f(s.noSwap), 7), lpad(f(s.tNoSwap, 2), 6), lpad(f(s.net), 7), lpad(f(s.tNet, 2), 6), lpad(f(s.h1), 7), lpad(f(s.h2), 7), lpad((c * 100).toFixed(1), 6), lpad(`${s.yNet}/${s.yNoSwap}`, 7)].join(" "));
  }
}
