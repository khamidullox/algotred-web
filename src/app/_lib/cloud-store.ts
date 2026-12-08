// Where the online site keeps the candles and the reports the computer sends
// (TZ 17.60): private files in the project's Vercel Blob store, packed with
// gzip. At home, with ALGOTRED_SNAPSHOT_FILE set (the local try-out of the
// online mode and the tests), they are files next to the snapshot instead.
// Server-side only.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { parseCloudCandles, parseCloudReports, type CloudCandles, type CloudReports } from "./cloud-data";

export const CANDLES_PATH = "chart/candles.json.gz";
export const REPORTS_PATH = "reports/index.json.gz";

/** What a packed file may unpack to at most: well above any real one, and a guard against a forged one. */
export const UNPACKED_MAX_BYTES = 80_000_000;

function localFile(pathname: string): string | null {
  const snapshot = process.env.ALGOTRED_SNAPSHOT_FILE;
  if (snapshot === undefined || snapshot === "") return null;
  return path.join(path.dirname(snapshot), pathname.replaceAll("/", "-"));
}

export async function writeCloudFile(pathname: string, packed: Uint8Array): Promise<void> {
  const file = localFile(pathname);
  if (file !== null) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, packed);
    renameSync(`${file}.tmp`, file);
    return;
  }
  const { put } = await import("@vercel/blob");
  await put(pathname, Buffer.from(packed), {
    access: "private",
    allowOverwrite: true,
    addRandomSuffix: false,
    contentType: "application/gzip",
    cacheControlMaxAge: 60,
  });
  cache.delete(pathname);
}

async function readPacked(pathname: string): Promise<Buffer | null> {
  const file = localFile(pathname);
  if (file !== null) {
    try {
      return readFileSync(/*turbopackIgnore: true*/ file);
    } catch {
      return null;
    }
  }
  const { get } = await import("@vercel/blob");
  const result = await get(pathname, { access: "private" });
  if (result === null || result.statusCode !== 200 || result.stream === null) return null;
  return Buffer.from(await new Response(result.stream).arrayBuffer());
}

export function unpack(packed: Uint8Array): string | null {
  try {
    return gunzipSync(packed, { maxOutputLength: UNPACKED_MAX_BYTES }).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Every read of the store is counted by the free plan, and the chart asks for
 * candles at every scroll: a server instance keeps what it read for a while.
 * The candles change once an hour at most, the reports seldom.
 */
const KEEP_MS = 5 * 60_000;
const cache = new Map<string, { readonly at: number; readonly value: unknown }>();

async function readCached<T>(pathname: string, parse: (text: string) => T | null): Promise<T | null> {
  const kept = cache.get(pathname);
  if (kept !== undefined && Date.now() - kept.at < KEEP_MS && localFile(pathname) === null) return kept.value as T | null;
  const packed = await readPacked(pathname);
  const text = packed === null ? null : unpack(packed);
  const value = text === null ? null : parse(text);
  cache.set(pathname, { at: Date.now(), value });
  return value;
}

export function readCloudCandles(): Promise<CloudCandles | null> {
  return readCached(CANDLES_PATH, parseCloudCandles);
}

export function readCloudReports(): Promise<CloudReports | null> {
  return readCached(REPORTS_PATH, parseCloudReports);
}
