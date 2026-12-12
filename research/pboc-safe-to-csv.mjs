// Converts the SAFE history of the yuan central parity (TZ 17.71) from Excel to a plain CSV.
// Source: safe.gov.cn, page "人民币汇率中间价（历史数据）", file "人民币汇率中间价（1994-2025）.xlsx",
// saved as data/raw/research-pboc/safe_cny_central_parity_1994_2025.xlsx (downloaded 2026-12-12).
// The file holds yuan per 100 units of the foreign currency (USD 708.27 = 7.0827 yuan per dollar).
// Output: data/raw/research-pboc/cny_fix.csv with date and the columns below, yuan per 1 unit
// (JPY per 100 yen as in the source), oldest first. Empty cells stay empty.
//
// Usage: node research/pboc-safe-to-csv.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const SRC = "data/raw/research-pboc/safe_cny_central_parity_1994_2025.xlsx";
const OUT = "data/raw/research-pboc/cny_fix.csv";
const WANTED = { 美元: "USD", 欧元: "EUR", 日元: "JPY100", 英镑: "GBP", 澳元: "AUD", 新西兰元: "NZD", 瑞士法郎: "CHF", 加元: "CAD" };

/** The named entries of a zip file, inflated. */
function unzip(buf, names) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory");
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (names.includes(name)) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      out[name] = (method === 8 ? inflateRawSync(raw) : raw).toString("utf8");
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const files = unzip(readFileSync(SRC), ["xl/sharedStrings.xml", "xl/worksheets/sheet1.xml"]);
const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const strings = [...files["xl/sharedStrings.xml"].matchAll(/<si>([\s\S]*?)<\/si>/g)]
  .map((m) => unescape([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
const colIndex = (ref) => [...ref.replace(/\d+/g, "")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

const rows = [];
for (const r of files["xl/worksheets/sheet1.xml"].matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)) {
  const row = [];
  for (const c of r[1].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const v = /<v>([\s\S]*?)<\/v>/.exec(c[3] ?? "")?.[1];
    row[colIndex(c[1])] = v === undefined ? "" : /t="s"/.test(c[2]) ? strings[+v] : v;
  }
  rows.push(row.map((x) => (x ?? "").trim()));
}
const head = rows[0];
const cols = Object.entries(WANTED).map(([zh, code]) => {
  const i = head.indexOf(zh);
  if (i < 0) throw new Error(`column ${zh} not found`);
  return [code, i];
});
if (head[0] !== "日期") throw new Error(`first column is ${head[0]}`);

const lines = [], bad = [];
for (const row of rows.slice(1)) {
  const date = row[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { if (row.some((x) => x !== "")) bad.push(row.slice(0, 3).join("|")); continue; }
  const values = cols.map(([code, i]) => {
    const x = row[i];
    if (x === "" || !Number.isFinite(+x) || +x <= 0) return "";
    return code === "JPY100" ? (+x).toString() : (+x / 100).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  });
  lines.push([date, ...values].join(","));
}
lines.sort();
const dup = lines.filter((l, i) => i > 0 && l.slice(0, 10) === lines[i - 1].slice(0, 10));
writeFileSync(OUT, ["date," + cols.map(([c]) => c).join(","), ...lines].join("\n") + "\n");
console.log(`rows ${lines.length}: ${lines[0].slice(0, 10)} .. ${lines.at(-1).slice(0, 10)}; duplicate dates ${dup.length}; rows without a date ${bad.length}${bad.length ? ": " + bad.slice(0, 5).join("; ") : ""}`);
console.log(`written ${OUT}`);
