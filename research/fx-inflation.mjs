// Inflation momentum: buy the currencies whose inflation is rising fastest, sell those where it is falling (TZ 17.74).
// Eight currencies: USD, EUR, JPY, GBP, AUD, NZD, CAD, CHF. One table of months from 1999-01 to 2021-10:
//   1999-01 .. 2014-12  traded at the ECB month-end rates (before the project's prices start), cost per currency
//                       = the mean cost of its dollar leg per month on dev, no swaps;
//   2015-01 .. 2021-10  traded at the project's hourly prices (dev) exactly as in fx-value.mjs (TZ 17.72).
// No rate, price index or hourly price after the end of dev is read.
//
// Files (data/raw/research-value, downloaded 2026-12-12 for TZ 17.72): ecb_exr_month_end.csv, oecd_cpi.csv,
// estat_zmi2025s.csv (Japan "All items"). No adjustment for tax changes (Japan 2014 and 2019, UK VAT, NZ GST, ...).
// Inflation known at the end of month m with lag L: the annual log change of the price index for month m-L
// (monthly series), or for the last quarter ended in month m-L or earlier against the same quarter a year before
// (quarterly: Australia, New Zealand). Main lag L = 1: every figure for month m-1 is out before the end of month m.
// Signals at the end of month m, percentage points (bigger = inflation rising faster):
//   I12 = inflation(m) - inflation(m-12), the change in annual inflation over a year;
//   I6  = inflation(m) - inflation(m-6), over half a year.
// Main reading: buy the k currencies with the biggest signal against the k with the smallest, equal weights,
// k = 1, 2, 3. Dev months: from the open of the H1 bar starting 04:00 UTC on the first server trading day of
// month m+1 to the same bar of month m+2, costs both ways every month. Past months: ECB rate at the end of m to
// the end of m+1. Control: the signal table shifted in a circle by 12 months and more (all such shifts).
//
// Usage: node research/fx-inflation.mjs data    inflation spot checks, ranks by year
//        node research/fx-inflation.mjs first   mechanics check: the first past month and two dev months of I12 k1
//        node research/fx-inflation.mjs grid    the grid and the informational variants
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08", LAST_MONTH = "2021-11";
const DIR = "data/raw/research-value";
const CUR = ["USD", "EUR", "JPY", "GBP", "AUD", "NZD", "CAD", "CHF"];
const AREA = { USD: "USA", EUR: "EA20", JPY: "JPN", GBP: "GBR", AUD: "AUS", NZD: "NZL", CAD: "CAN", CHF: "CHE" };
const SYMBOL = { EUR: "EURUSD", JPY: "USDJPY", GBP: "GBPUSD", AUD: "AUDUSD", NZD: "NZDUSD", CAD: "USDCAD", CHF: "USDCHF" };
const KS = [1, 2, 3], MIN_SHIFT = 12, NAMES = ["I12", "I6"];
const PAST_FROM = "1999-01", PAST_TO = "2014-12";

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

// ------------------------------------------------------------------ rates and price indices
const EUR_RATE = Object.fromEntries(CUR.map((c) => [c, new Map()])); // units of c per EUR
for (const line of readFileSync(`${DIR}/ecb_exr_month_end.csv`, "utf8").trim().split(/\r?\n/).slice(1)) {
  const p = line.split(",");
  if (p[6] > "2015-01") continue; // rates are used only for the past months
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
/** Annual inflation of currency c known at the end of month m with publication lag `lag`, percent (log). */
function inflationOf(c, m, lag) {
  const area = AREA[c], src = CPI[area], ref = monthAdd(m, -lag);
  let now, before;
  if (!QUARTERLY.has(area)) { now = src.M.get(ref); before = src.M.get(monthAdd(ref, -12)); }
  else {
    const y = +ref.slice(0, 4), q = Math.floor(+ref.slice(5, 7) / 3); // quarters fully ended by month ref
    const [yy, qq] = q === 0 ? [y - 1, 4] : [y, q];
    now = src.Q.get(`${yy}-Q${qq}`); before = src.Q.get(`${yy - 1}-Q${qq}`);
  }
  return now && before ? 100 * Math.log(now / before) : NaN;
}
const BACK = { I12: 12, I6: 6 };
const signalOf = (name, c, m, lag) => inflationOf(c, m, lag) - inflationOf(c, monthAdd(m, -BACK[name]), lag);

// ------------------------------------------------------------------ hourly bars of the dollar pairs (dev)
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
    if (k.slice(0, 10) === date && hasAll(k)) return k;
  }
  return null;
}

// ------------------------------------------------------------------ the table of months
// Each row: m, part, per currency r (bp of holding c against the dollar), cost, swapBuy / swapSell (dev only),
// and the signals sig[lag][name][c].
const ROWS = [];
const signalsFor = (m) => Object.fromEntries([1, 2].map((lag) => [lag, Object.fromEntries(NAMES.map((name) => [name, Object.fromEntries(CUR.map((c) => [c, signalOf(name, c, m, lag)]))]))]));
for (let m = "2015-01"; ; m = monthAdd(m, 1)) {
  const entry = firstKey(monthAdd(m, 1)), exit = firstKey(monthAdd(m, 2));
  if (!entry || !exit || exit.slice(0, 10) > TO) break;
  const row = { m, part: "dev", entry, exit, r: { USD: 0 }, cost: { USD: 0 }, swapBuy: { USD: 0 }, swapSell: { USD: 0 }, sig: signalsFor(m) };
  for (const c of CUR) {
    if (c === "USD") continue;
    const buy = legOf(c, entry, exit, 1), sell = legOf(c, entry, exit, -1);
    row.r[c] = buy.bp; row.cost[c] = buy.cost; row.swapBuy[c] = buy.swap; row.swapSell[c] = sell.swap;
  }
  ROWS.push(row);
}
const COST = Object.fromEntries(CUR.map((c) => [c, c === "USD" ? 0 : mean(ROWS.map((r) => r.cost[c]))]));
const PAST = [];
for (let m = PAST_FROM; m <= PAST_TO; m = monthAdd(m, 1)) {
  const next = monthAdd(m, 1);
  PAST.push({ m, part: "past", r: Object.fromEntries(CUR.map((c) => [c, (sOf(c, next) - sOf(c, m)) * 1e4])), cost: { ...COST }, swapBuy: null, swapSell: null, sig: signalsFor(m) });
}
ROWS.unshift(...PAST);
for (const row of ROWS) {
  for (const c of CUR) if (!Number.isFinite(row.r[c])) throw new Error(`no return for ${c} in ${row.m}`);
  for (const lag of [1, 2]) for (const name of NAMES) for (const c of CUR) if (!Number.isFinite(row.sig[lag][name][c])) throw new Error(`no ${name} lag ${lag} for ${c} in ${row.m}`);
}
const N = ROWS.length;
const ranked = (values, curs) => [...curs].sort((a, b) => values[b] - values[a] || a.localeCompare(b)); // rising fastest first

const mode = process.argv[2] ?? "grid";
const nDev = ROWS.filter((r) => r.part === "dev").length;
console.log(`months ${N}: past ${N - nDev} (${ROWS[0].m} .. ${PAST_TO}, ECB month-end), dev ${nDev} (2015-01 .. ${ROWS.at(-1).m}, first entry ${ROWS[N - nDev].entry}, last exit ${ROWS.at(-1).exit})`);
console.log("cost per dollar leg and month for the past part, bp (mean on dev): " + CUR.filter((c) => c !== "USD").map((c) => `${c} ${COST[c].toFixed(2)}`).join(", "));

if (mode === "data") {
  const spot = [["USD", "2009-01", "USA 2008-12"], ["JPY", "2014-05", "Japan 2014-04"], ["GBP", "2008-10", "UK 2008-09"], ["AUD", "2000-10", "Australia 2000-Q3"], ["NZD", "2011-01", "New Zealand 2010-Q4"], ["CAD", "2008-09", "Canada 2008-08"], ["CHF", "2009-01", "Switzerland 2008-12"], ["EUR", "2008-08", "euro area 2008-07"]];
  console.log("\nannual inflation (log, %) known with lag 1:");
  for (const [c, m, label] of spot) console.log(`  ${label}: ${inflationOf(c, m, 1).toFixed(2)}`);
  console.log("\nsignal I12 (lag 1) at the end of each December, percentage points, and the ranking (rising fastest .. falling fastest) I12 | I6:");
  for (const r of ROWS.filter((r) => r.m.endsWith("-12") || r === ROWS[0])) {
    console.log(`  ${r.m}  ${CUR.map((c) => `${c} ${f(r.sig[1].I12[c], 2)}`).join(" ")}\n           ${ranked(r.sig[1].I12, CUR).join(" ")}  |  ${ranked(r.sig[1].I6, CUR).join(" ")}`);
  }
  for (const name of NAMES) {
    const top = Object.fromEntries(CUR.map((c) => [c, 0])), bottom = Object.fromEntries(CUR.map((c) => [c, 0]));
    for (const r of ROWS) { const o = ranked(r.sig[1][name], CUR); top[o[0]]++; bottom[o.at(-1)]++; }
    console.log(`${name}: months first ${CUR.map((c) => `${c} ${top[c]}`).join(" ")}; months last ${CUR.map((c) => `${c} ${bottom[c]}`).join(" ")}`);
  }
  const same = ROWS.filter((r) => ranked(r.sig[1].I12, CUR)[0] === ranked(r.sig[1].I6, CUR)[0]).length;
  console.log(`months where I12 and I6 name the same first currency: ${same} of ${N}`);
  process.exit(0);
}

/** One month of the portfolio; shift moves the signal table in a circle. */
function monthOf(i, { name, k, flip, lag = 1, curs = CUR, shift = 0, costMult = 1 }) {
  const r = ROWS[i], order = ranked(ROWS[(i + shift) % N].sig[lag][name], curs);
  const legs = [...order.slice(0, k).map((c) => [c, flip]), ...order.slice(-k).map((c) => [c, -flip])];
  const bp = legs.reduce((a, [c, dir]) => a + dir * r.r[c], 0) / k;
  const cost = (legs.reduce((a, [c]) => a + r.cost[c], 0) / k) * costMult;
  const swap = r.swapBuy ? legs.reduce((a, [c, dir]) => a + (dir > 0 ? r.swapBuy[c] : r.swapSell[c]), 0) / k : NaN;
  return { m: r.m, part: r.part, entry: r.entry, exit: r.exit, legs, bp, cost, swap };
}
const series = (o) => ROWS.map((_, i) => monthOf(i, o));
function stats(ts) {
  const net = ts.map((t) => t.bp - t.cost);
  const years = [...new Set(ts.map((t) => t.m.slice(0, 4)))];
  const yearsPlus = years.filter((y) => mean(ts.filter((t) => t.m.startsWith(y)).map((t) => t.bp - t.cost)) > 0).length;
  const part = (p) => ts.filter((t) => t.part === p);
  const dev = part("dev"), past = part("past");
  return {
    n: ts.length, bp: mean(ts.map((t) => t.bp)), t: tOf(ts.map((t) => t.bp)), cost: mean(ts.map((t) => t.cost)),
    net: mean(net), tNet: tOf(net), years: years.length, yearsPlus,
    pastNet: mean(past.map((t) => t.bp - t.cost)), tPast: tOf(past.map((t) => t.bp - t.cost)),
    devNet: mean(dev.map((t) => t.bp - t.cost)), tDev: tOf(dev.map((t) => t.bp - t.cost)),
    devSwap: mean(dev.map((t) => t.bp - t.cost - t.swap)), tDevSwap: tOf(dev.map((t) => t.bp - t.cost - t.swap)), swap: mean(dev.map((t) => t.swap)),
  };
}
function control(o) {
  const real = mean(series(o).map((t) => t.bp));
  let beaten = 0, total = 0;
  for (let sh = MIN_SHIFT; sh <= N - MIN_SHIFT; sh++) { total++; if (real > mean(series({ ...o, shift: sh }).map((t) => t.bp))) beaten++; }
  return { beaten, total };
}

if (mode === "first") {
  const show = (i) => {
    const t = monthOf(i, { name: "I12", k: 1, flip: 1 });
    const sig = ROWS[i].sig[1].I12;
    console.log(`signal ${t.m} (${t.part}${t.entry ? `, ${t.entry} -> ${t.exit}` : ", ECB end of month to end of next"}): ${t.legs.map(([c, d]) => `${d > 0 ? "buy" : "sell"} ${c} (I12 ${f(sig[c], 2)})`).join(", ")}; bp ${t.bp.toFixed(2)} cost ${t.cost.toFixed(2)} swap ${Number.isFinite(t.swap) ? t.swap.toFixed(2) : "none"}`);
    for (const [c, d] of t.legs) {
      const r = ROWS[i];
      const extra = r.part === "past" ? `ECB ${c === "USD" ? "-" : `${EUR_RATE.USD.get(r.m)}/${EUR_RATE[c].get(r.m)} -> ${EUR_RATE.USD.get(monthAdd(r.m, 1))}/${EUR_RATE[c].get(monthAdd(r.m, 1))}`}` : c === "USD" ? "" : `open ${LEG[SYMBOL[c]].bars.get(r.entry).open} -> ${LEG[SYMBOL[c]].bars.get(r.exit).open}`;
      console.log(`    ${c} ${d > 0 ? "buy" : "sell"}: r(buy) ${r.r[c].toFixed(2)} cost ${r.cost[c].toFixed(2)} ${extra}`);
    }
  };
  show(0);
  const firstDev = ROWS.findIndex((r) => r.part === "dev");
  show(firstDev); show(firstDev + 1);
  process.exit(0);
}

console.log(`shifts per cell: ${N - 2 * MIN_SHIFT + 1}`);
console.log("main = buy the k currencies with inflation rising fastest against the k with it falling fastest; other = the reverse.");
console.log("bp per month; net = after costs, no swaps (past: dev mean leg costs); past / dev = net of each part; dev+swap = dev after costs and swaps; ctrl = share of shifts beaten before costs; years+ = calendar years positive after costs\n");
const head = [pad("cell", 16), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("net", 7), lpad("t", 6), lpad("past", 7), lpad("t", 6), lpad("dev", 7), lpad("t", 6), lpad("dev+swap", 9), lpad("t", 6), lpad("ctrl", 6), lpad("years+", 7)].join(" ");
const line = (label, s, c) => [pad(label, 16), lpad(s.n, 4), lpad(f(s.bp), 7), lpad(f(s.t, 2), 6), lpad(f(s.cost), 5), lpad(f(s.net), 7), lpad(f(s.tNet, 2), 6), lpad(f(s.pastNet), 7), lpad(f(s.tPast, 2), 6), lpad(f(s.devNet), 7), lpad(f(s.tDev, 2), 6), lpad(f(s.devSwap), 9), lpad(f(s.tDevSwap, 2), 6), lpad(c === null ? "" : (c * 100).toFixed(1), 6), lpad(`${s.yearsPlus}/${s.years}`, 7)].join(" ");
function block(title, base, withControl) {
  console.log(title);
  console.log(head);
  for (const name of NAMES) for (const k of KS) {
    const ctl = withControl ? control({ ...base, name, k, flip: 1 }) : null;
    for (const flip of [1, -1]) {
      const s = stats(series({ ...base, name, k, flip }));
      const c = ctl ? (flip > 0 ? ctl.beaten / ctl.total : 1 - ctl.beaten / ctl.total) : null;
      console.log(line(`${name} k${k} ${flip > 0 ? "main" : "other"}`, s, c));
    }
  }
  console.log("");
}
block("MAIN: lag 1, eight currencies", {}, true);
block("informational: lag 2 (as in TZ 17.72)", { lag: 2 }, false);
block("informational: without the yen (seven currencies)", { curs: CUR.filter((c) => c !== "JPY") }, false);
block("informational: cost x2", { costMult: 2 }, false);
