// Weekly portfolio flows across the Japanese border (Ministry of Finance of
// Japan, weekly, designated major investors) as a pointer for USDJPY (TZ 17.68).
// Dev only: weeks published after 2021-12-08 are not read, nor prices after it.
//
// Flows, all "out of the yen" (plus = yen sold), 100 million yen:
//  F1  residents' net purchases of foreign long-term debt
//  F2  minus non-residents' net purchases of Japanese equity
//  F3  residents' net purchases of foreign equity and long-term debt minus
//      non-residents' net purchases of Japanese equity and long-term debt
// z = (flow - mean of the 52 weeks before) / sd of those 52 weeks.
// z >= Z: buy USDJPY; z <= -Z: sell ("main"). The other side with its own swaps.
// A week ending Saturday S is published on Thursday S+5 (the next Japanese
// business day if that is a holiday or 31.12-03.01); entry at 04:00 UTC of the
// first server trading day after the publication day, out at the same hour H
// trading days later. Costs as in fx-riskon.mjs. Control: the weekly signal
// list shifted in time by 26 weeks or more (circular), 1000 shifts.
//
// Usage: node research/fx-mof-flows.mjs          the grid
//        node research/fx-mof-flows.mjs weeks    the first parsed weeks and their entries
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/default.json", "utf8"));
const TO = "2021-12-08", FROM = "2015-02-02";
const PAIR = "USDJPY";
const ZS = [0, 1, 2], HS = [5, 20], WINDOW = 52, MIN_SHIFT = 26, REPEATS = 1000;

const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sdOf = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)) * (xs.length / (xs.length - 1))); };
function tOf(xs) { if (xs.length < 3) return NaN; const sd = sdOf(xs); return sd === 0 ? NaN : mean(xs) / (sd / Math.sqrt(xs.length)); }
const f = (x, d = 1) => (!Number.isFinite(x) ? "n/a" : (x >= 0 ? "+" : "") + x.toFixed(d));
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const dayNumber = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400e3;
const weekdayOf = (day) => (day + 4) % 7;
const dateOf = (day) => new Date(day * 86400e3).toISOString().slice(0, 10);

// ------------------------------------------------------------------ USDJPY hourly bars
const own = config.symbols[PAIR];
const point = 10 ** -own.digits, pip = point * 10;
const floor = own.minSpreadPoints ?? config.costs.minSpreadPoints;
const commission = (own.commissionPerLotRoundTrip ?? config.costs.commissionPerLotRoundTrip) / own.contractSize;
const BARS = new Map();
{
  const lines = readFileSync(`${config.dataDir}/${PAIR}_H1.csv`, "utf8").split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].split("\t");
    if (p.length < 9) continue;
    const date = p[0].replaceAll(".", "-");
    if (date > TO) break; // nothing after the end of dev is read
    const open = +p[2];
    BARS.set(`${date} ${p[1].slice(0, 5)}`, { open, half: (Math.max(+p[8], floor) * point) / 2 / open });
  }
}
const fixed = (price) => (2 * config.costs.slippagePips * pip + commission * price) / price; // USD is the base: commission is per USD
function nights(a, b) {
  let n = 0;
  for (let d = dayNumber(a); d < dayNumber(b); d++) { const wd = weekdayOf(d); if (wd >= 1 && wd <= 5) n += wd === 3 ? 3 : 1; }
  return n;
}
function priced(a, b, side) {
  const x = BARS.get(a), y = BARS.get(b);
  if (!x || !y) return null;
  return {
    bp: side * Math.log(y.open / x.open) * 1e4,
    cost: (x.half + y.half + fixed(x.open)) * 1e4,
    swap: ((-(side > 0 ? own.swapLongPips : own.swapShortPips) * pip * nights(a.slice(0, 10), b.slice(0, 10))) / x.open) * 1e4,
  };
}
const serverClock = new Intl.DateTimeFormat("sv-SE", { timeZone: config.brokerTimeZone, hour: "2-digit", hourCycle: "h23" });
const entryHour = (date) => `${serverClock.format(new Date(`${date}T04:00:00Z`)).slice(0, 2)}:00`;
function later(key, k) {
  const hour = key.slice(11), dates = [];
  let day = dayNumber(key.slice(0, 10));
  for (let tries = 0; dates.length < k && tries < 60; tries++) {
    day++;
    const d = dateOf(day);
    if (BARS.has(`${d} ${hour}`)) dates.push(d);
  }
  return dates.length === k ? `${dates.at(-1)} ${hour}` : null;
}

// ------------------------------------------------------------------ the weekly file
const HOLIDAYS = new Set(Object.keys(JSON.parse(readFileSync("data/raw/research-yahoo/jp-holidays.json", "utf8"))));
const closedInJapan = (date) => { const wd = weekdayOf(dayNumber(date)), md = date.slice(5); return wd === 0 || wd === 6 || HOLIDAYS.has(date) || md >= "12-31" || md <= "01-03"; };
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}
const num = (s) => +String(s).replaceAll(",", "").trim();
const text = new TextDecoder("shift_jis").decode(readFileSync("data/raw/research-mof/week.csv"));
const WEEKS = [];
for (const r of parseCsv(text)) {
  const m = /^(\d{4})．\s*(\d{1,2})．\s*(\d{1,2})\s*[〜～~]\s*(\d{1,2})．\s*(\d{1,2})/.exec(r[0] ?? "");
  if (!m) continue;
  const [, y, m1, d1, m2, d2] = m.map(Number);
  const endYear = m2 < m1 ? y + 1 : y;
  const end = `${endYear}-${String(m2).padStart(2, "0")}-${String(d2).padStart(2, "0")}`;
  if (weekdayOf(dayNumber(end)) !== 6) throw new Error(`week does not end on Saturday: ${r[0]} -> ${end}`);
  let release = dateOf(dayNumber(end) + 5);
  while (closedInJapan(release)) release = dateOf(dayNumber(release) + 1);
  if (release > TO) break; // weeks published after the end of dev are not read
  const v = r.slice(1, 23).map(num);
  if (v.some((x) => !Number.isFinite(x))) throw new Error(`bad numbers in ${r[0]}`);
  const resEq = v[0] - v[1], resLt = v[3] - v[4], nonEq = v[11] - v[12], nonLt = v[14] - v[15];
  WEEKS.push({ end, release, F1: resLt, F2: -nonEq, F3: resEq + resLt - nonEq - nonLt });
}
/** Entry: 04:00 UTC of the first server trading day after the release day. */
for (const w of WEEKS) {
  let day = dayNumber(w.release);
  for (let tries = 0; tries < 10 && !w.entry; tries++) {
    day++;
    const date = dateOf(day), key = `${date} ${entryHour(date)}`;
    if (BARS.has(key)) w.entry = key;
  }
}
for (const F of ["F1", "F2", "F3"]) WEEKS.forEach((w, i) => {
  if (i < WINDOW) { w[`z${F}`] = NaN; return; }
  const past = WEEKS.slice(i - WINDOW, i).map((x) => x[F]);
  w[`z${F}`] = (w[F] - mean(past)) / sdOf(past);
});
const TRADE = WEEKS.filter((w) => w.entry && w.entry.slice(0, 10) >= FROM);

if (process.argv[2] === "weeks") {
  console.log(`weeks parsed ${WEEKS.length}: ${WEEKS[0].end} .. ${WEEKS.at(-1).end} (released ${WEEKS.at(-1).release}); tradable ${TRADE.length}`);
  for (const w of TRADE.slice(0, 6).concat(TRADE.filter((x) => x.release !== dateOf(dayNumber(x.end) + 5)).slice(0, 6)))
    console.log(w.end, "released", w.release, "entry", w.entry, "F1", w.F1, "F2", w.F2, "F3", w.F3, "z", f(w.zF1, 2), f(w.zF2, 2), f(w.zF3, 2));
  process.exit(0);
}

/** Signals as [week index in TRADE, side]. */
const signalsOf = (F, Z) => TRADE.map((w, i) => [i, w[`z${F}`] >= Z && w[`z${F}`] > 0 ? 1 : w[`z${F}`] <= -Z && w[`z${F}`] < 0 ? -1 : 0]).filter(([, s]) => s !== 0);
function tradesFrom(signals, H, flip, shift = 0) {
  const n = TRADE.length;
  const moved = shift === 0 ? signals : signals.map(([i, s]) => [(i + shift) % n, s]).sort((a, b) => a[0] - b[0]);
  const out = [];
  let busyUntil = "";
  for (const [i, side] of moved) {
    const entry = TRADE[i].entry;
    if (entry < busyUntil) continue;
    const exit = later(entry, H);
    if (!exit) continue;
    const p = priced(entry, exit, side * flip);
    if (!p) continue;
    out.push({ entry, ...p });
    busyUntil = exit;
  }
  return out;
}

let seed = 20261211;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
console.log(`weeks parsed ${WEEKS.length} (${WEEKS[0].end} .. ${WEEKS.at(-1).end}), tradable from ${TRADE[0].entry}: ${TRADE.length}`);
console.log("main = trade USDJPY with the flow (yen sold -> buy USDJPY); other = against it. bp before costs; noSwap / net after costs; t by trades; ctrl = share of time shifts the main side beats before costs\n");
console.log([pad("cell", 16), lpad("n", 4), lpad("bp", 7), lpad("t", 6), lpad("cost", 5), lpad("swap", 6), lpad("noSwap", 7), lpad("t", 6), lpad("net", 7), lpad("t", 6), lpad("half1", 7), lpad("half2", 7), lpad("ctrl", 6), lpad("buys", 5)].join(" "));
for (const F of ["F1", "F2", "F3"]) for (const Z of ZS) for (const H of HS) {
  const sig = signalsOf(F, Z);
  const real = mean(tradesFrom(sig, H, 1).map((t) => t.bp));
  let beaten = 0;
  for (let r = 0; r < REPEATS; r++) {
    const shift = MIN_SHIFT + Math.floor(rnd() * (TRADE.length - 2 * MIN_SHIFT));
    if (real > mean(tradesFrom(sig, H, 1, shift).map((t) => t.bp))) beaten++;
  }
  for (const flip of [1, -1]) {
    const ts = tradesFrom(sig, H, flip), half = Math.floor(ts.length / 2);
    const net = ts.map((t) => t.bp - t.cost - t.swap), noSwap = ts.map((t) => t.bp - t.cost);
    // share of the signals that buy USDJPY on this side
    const longShare = signalsOf(F, Z).filter(([, s]) => s * flip > 0).length / Math.max(1, sig.length);
    console.log([pad(`${F} Z${Z} H${H} ${flip > 0 ? "main" : "other"}`, 16), lpad(ts.length, 4), lpad(f(mean(ts.map((t) => t.bp))), 7), lpad(f(tOf(ts.map((t) => t.bp)), 2), 6),
      lpad(f(mean(ts.map((t) => t.cost))), 5), lpad(f(mean(ts.map((t) => t.swap))), 6), lpad(f(mean(noSwap)), 7), lpad(f(tOf(noSwap), 2), 6), lpad(f(mean(net)), 7), lpad(f(tOf(net), 2), 6),
      lpad(f(mean(ts.slice(0, half).map((t) => t.bp))), 7), lpad(f(mean(ts.slice(half).map((t) => t.bp))), 7), lpad(((flip > 0 ? beaten / REPEATS : 1 - beaten / REPEATS) * 100).toFixed(1), 6), lpad(`${Math.round(longShare * 100)}%`, 5)].join(" "));
  }
}
