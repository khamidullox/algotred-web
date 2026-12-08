// The online mode of the site (TZ 17.55): who may open what, what the computer
// sends, where it is kept, and the numbers of the rule shown next to the signals.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DateTime } from "luxon";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { POST } from "../src/app/api/snapshot/route";
import { accessFor, pushAllowed, SNAPSHOT_ROUTE, UPLOAD_ROUTE } from "../src/app/_lib/site-access";
import { buildSnapshot, parseSnapshot, SNAPSHOT_MAX_BYTES } from "../src/app/_lib/snapshot";
import {
  afterPush,
  CHANGE_GAP_MS,
  CHECK_EVERY_MS,
  DAILY_CAP,
  HEARTBEAT_MS,
  NO_PUSHES,
  parsePushState,
  parseWatcherMark,
  pushDecision,
  snapshotFingerprint,
  watcherAlive,
  watcherMark,
  WATCHER_SILENT_MS,
  type PushState,
} from "../src/app/_lib/snapshot-push";
import { readSnapshotText, writeSnapshotText } from "../src/app/_lib/snapshot-store";
import { CANDLES_DAILY_CAP, REPORTS_MONTHLY_CAP } from "../src/app/_lib/cloud-data";
import { loadStrategyStats } from "../src/app/_lib/strategy-stats";
import { loadConfig, parseConfig, type Config } from "../src/config";
import { ZONE } from "./helpers/bars";

const dir = mkdtempSync(path.join(tmpdir(), "cloud-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const basic = (password: string, user = "any"): string => `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;

describe("accessFor", () => {
  const online = (pathname: string, authorization: string | null, password: string | undefined = "open-sesame") =>
    accessFor({ cloud: true, pathname, authorization, password });

  it("asks nothing at home", () => {
    for (const pathname of ["/", "/signals", "/chart", "/api/data/bars", "/settings"]) {
      expect(accessFor({ cloud: false, pathname, authorization: null, password: undefined })).toEqual({ kind: "pass" });
    }
  });

  it("serves nothing online while no password is set on the server", () => {
    // Not through `online`: its default would stand in for the missing password.
    const unset = (pathname: string, authorization: string | null, password: string | undefined) =>
      accessFor({ cloud: true, pathname, authorization, password });
    expect(unset("/signals", basic(""), undefined)).toMatchObject({ kind: "deny", status: 503 });
    expect(unset("/signals", basic(""), "")).toMatchObject({ kind: "deny", status: 503 });
    expect(unset("/", null, undefined)).toMatchObject({ kind: "deny", status: 503 });
  });

  it("asks for the password before anything else", () => {
    expect(online("/signals", null)).toMatchObject({ kind: "deny", status: 401 });
    expect(online("/signals", basic("wrong"))).toMatchObject({ kind: "deny", status: 401 });
    expect(online("/signals", basic("open-sesam"))).toMatchObject({ kind: "deny", status: 401 });
    expect(online("/signals", "Bearer open-sesame")).toMatchObject({ kind: "deny", status: 401 });
    expect(online("/signals", "Basic %%%")).toMatchObject({ kind: "deny", status: 401 });
    // A section that is not served online does not say so to someone without the password.
    expect(online("/data", null)).toMatchObject({ kind: "deny", status: 401 });
    expect(online("/chart", null)).toMatchObject({ kind: "deny", status: 401 });
    expect(online("/api/data/bars", basic("wrong"))).toMatchObject({ kind: "deny", status: 401 });
  });

  it("opens the signals with the password, whatever the user name", () => {
    expect(online("/signals", basic("open-sesame"))).toEqual({ kind: "pass" });
    expect(online("/", basic("open-sesame", ""))).toEqual({ kind: "pass" });
    expect(online("/signals", basic("пароль из букв", "я"), "пароль из букв")).toEqual({ kind: "pass" });
    expect(online("/signals", basic("a:b:c"), "a:b:c")).toEqual({ kind: "pass" });
  });

  it("keeps the sections that need the computer's files closed even with the password", () => {
    for (const pathname of [
      "/data",
      "/backtest",
      "/settings",
      "/api/reports",
      "/api/reports/run",
      "/api/news",
      "/api/data/series",
      "/signals/x",
      "/reports/dev",
      "/reports/other/x",
      "/reports/dev/a/b",
      "/reports/dev/..",
    ]) {
      expect(online(pathname, basic("open-sesame"))).toMatchObject({ kind: "deny", status: 404 });
    }
  });

  it("opens the chart and the reports with the password (TZ 17.60)", () => {
    for (const pathname of ["/chart", "/reports", "/reports/test/2026-11-17_12-30-00_TrendD1", "/api/data/bars"]) {
      expect(online(pathname, basic("open-sesame"))).toEqual({ kind: "pass" });
      expect(online(pathname, null)).toMatchObject({ kind: "deny", status: 401 });
    }
  });

  it("lets the push route through to its own check", () => {
    expect(online(SNAPSHOT_ROUTE, null)).toEqual({ kind: "pass" });
    expect(accessFor({ cloud: true, pathname: SNAPSHOT_ROUTE, authorization: null, password: undefined })).toEqual({ kind: "pass" });
    expect(online(UPLOAD_ROUTE, null)).toEqual({ kind: "pass" });
  });
});

describe("pushAllowed", () => {
  const token = "0123456789abcdef01234567";

  it("accepts only the exact token", () => {
    expect(pushAllowed(`Bearer ${token}`, token)).toBe(true);
    expect(pushAllowed(`Bearer ${token}x`, token)).toBe(false);
    expect(pushAllowed(`Bearer ${token.slice(1)}`, token)).toBe(false);
    expect(pushAllowed(token, token)).toBe(false);
    expect(pushAllowed(null, token)).toBe(false);
    expect(pushAllowed(basic(token), token)).toBe(false);
  });

  it("never matches a missing or short token", () => {
    expect(pushAllowed("Bearer ", undefined)).toBe(false);
    expect(pushAllowed("Bearer ", "")).toBe(false);
    expect(pushAllowed("Bearer short", "short")).toBe(false);
  });
});

const index = { digits: 2, contractSize: 10, usdSide: "quote", swapLongPips: 0, swapShortPips: 0, timeZoneCheck: false } as const;
const dataDir = path.join(dir, "data");
mkdirSync(dataDir);
const config: Config = parseConfig({
  brokerTimeZone: ZONE,
  dataDir,
  reportsDir: path.join(dir, "reports"),
  initialCapitalUsd: 10_000,
  riskPerTradePct: 0.5,
  costs: { minSpreadPoints: 0, commissionPerLotRoundTrip: 0, slippagePips: 0 },
  symbols: {
    EURUSD: { digits: 5, contractSize: 100_000, usdSide: "quote", swapLongPips: 0, swapShortPips: 0 },
    US500: index,
    US30: index,
    US2000: index,
  },
  usdExposureLimit: false,
});

const FIRST = DateTime.fromISO("2024-01-01T00:00", { zone: ZONE });
/** 210 days up 10 points a day from 5000, then two falling days: a buy signal of the rule. */
const closes = [...Array.from({ length: 210 }, (_, day) => 5000 + 10 * day), 7050, 6970];
const rows = closes.map((close, day) => {
  const open = day === 0 ? close : (closes[day - 1] as number);
  return [FIRST.plus({ days: day }).toFormat("yyyy.LL.dd"), open.toFixed(2), (Math.max(open, close) + 5).toFixed(2), (Math.min(open, close) - 5).toFixed(2), close.toFixed(2), "1", "0", "0"].join("\t");
});
writeFileSync(path.join(dataDir, "US500_D1.csv"), ["<DATE>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>", ...rows].join("\r\n") + "\r\n");
writeFileSync(path.join(dataDir, "US2000_D1.csv"), "not an export\r\n");
const NOW = FIRST.plus({ days: closes.length + 7 }).toMillis();

describe("buildSnapshot", () => {
  const snapshot = buildSnapshot(config, NOW, null, null);
  const text = JSON.stringify(snapshot);

  it("carries what the page shows", () => {
    expect(snapshot.version).toBe(1);
    expect(snapshot.pushedAt).toBe(NOW);
    expect(snapshot.zone).toBe(ZONE);
    expect(snapshot.view.cards.map((card) => card.symbol)).toEqual(["US500", "US30", "US2000"]);
    const us500 = snapshot.view.cards[0];
    expect(us500?.state).toMatchObject({ kind: "enter", direction: "BUY" });
    expect(us500?.spark.length).toBeGreaterThan(1);
    expect(us500?.sizing?.stopDistance).toBeGreaterThan(0);
    // No saved runs in this reports folder.
    expect(snapshot.stats).toBeNull();
  });

  it("leaves the paths of the computer's files and the lot counted from the balance at home", () => {
    expect(snapshot.view.cards.every((card) => card.file === null)).toBe(true);
    expect(snapshot.view.cards.every((card) => card.sizing === null || card.sizing.lots === 0)).toBe(true);
    expect(snapshot.view.accountSize).toBe(config.initialCapitalUsd);
    expect(snapshot.view.riskUsd).toBe(50);
    expect(text).not.toContain(dir);
    expect(text).not.toContain(JSON.stringify(dir).slice(1, -1));
    expect(text).not.toContain(path.basename(dir));
  });

  it("is read back from its text, and nothing else is taken for a snapshot", () => {
    expect(parseSnapshot(text)).toEqual(JSON.parse(text));
    expect(text.length).toBeLessThan(SNAPSHOT_MAX_BYTES / 10);
    expect(parseSnapshot("not json")).toBeNull();
    expect(parseSnapshot("null")).toBeNull();
    expect(parseSnapshot("{}")).toBeNull();
    expect(parseSnapshot(JSON.stringify({ ...snapshot, version: 2 }))).toBeNull();
    expect(parseSnapshot(JSON.stringify({ ...snapshot, view: { ...snapshot.view, cards: "none" } }))).toBeNull();
    expect(parseSnapshot(JSON.stringify({ ...snapshot, pushedAt: "now" }))).toBeNull();
  });
});

describe("the snapshot's storage and the push route", () => {
  const file = path.join(dir, "store", "snapshot.json");
  const token = "local-test-token-0123456789";
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });
  const send = (body: string, authorization: string | null): Promise<Response> =>
    POST(new Request("http://localhost/api/snapshot", { method: "POST", body, headers: authorization === null ? {} : { authorization } }));
  const online = (): void => {
    process.env.ALGOTRED_CLOUD = "1";
    process.env.ALGOTRED_PUSH_TOKEN = token;
    process.env.ALGOTRED_SNAPSHOT_FILE = file;
  };
  const good = JSON.stringify(buildSnapshot(config, NOW, null, null));

  it("keeps the text in a file when one is named", async () => {
    process.env.ALGOTRED_SNAPSHOT_FILE = file;
    expect(await readSnapshotText()).toBeNull();
    await writeSnapshotText("first");
    await writeSnapshotText("second");
    expect(await readSnapshotText()).toBe("second");
    rmSync(file);
  });

  it("is closed at home", async () => {
    online();
    delete process.env.ALGOTRED_CLOUD;
    delete process.env.VERCEL;
    expect((await send(good, `Bearer ${token}`)).status).toBe(404);
    expect(await readSnapshotText()).toBeNull();
  });

  it("takes a snapshot only with the push token", async () => {
    online();
    expect((await send(good, null)).status).toBe(401);
    expect((await send(good, "Bearer wrong-token-0123456789abc")).status).toBe(401);
    expect((await send(good, basic(token))).status).toBe(401);
    expect(await readSnapshotText()).toBeNull();
    delete process.env.ALGOTRED_PUSH_TOKEN;
    expect((await send(good, "Bearer ")).status).toBe(401);
    expect(await readSnapshotText()).toBeNull();
  });

  it("stores a good snapshot and refuses anything else", async () => {
    online();
    expect((await send("{}", `Bearer ${token}`)).status).toBe(400);
    expect((await send("x".repeat(SNAPSHOT_MAX_BYTES + 1), `Bearer ${token}`)).status).toBe(413);
    expect(await readSnapshotText()).toBeNull();
    const response = await send(good, `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, pushedAt: NOW });
    expect(await readSnapshotText()).toBe(good);
  });
});

describe("loadStrategyStats", () => {
  const reportsDir = path.join(dir, "stats");
  const own: Config = { ...config, reportsDir };
  const name = "Rsi2ReversionIndexD1At9Tashkent";
  const day = (iso: string): number => DateTime.fromISO(iso, { zone: "utc" }).toMillis();
  const run = (dataset: string, stamp: string, span: [string, string], trades: [string, number][]): void => {
    const folder = path.join(reportsDir, dataset, `${stamp}_${name}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, "run.json"),
      JSON.stringify({ span: { start: day(span[0]), end: day(span[1]) }, trades: trades.map(([exit, rMultiple]) => ({ exitTime: day(exit), rMultiple })) }),
    );
  };

  it("is null until both check periods have a saved run", () => {
    expect(loadStrategyStats(own)).toBeNull();
    run("test", "2026-01-01_10-00", ["2022-01-01", "2024-01-01"], [["2022-03-01", 1], ["2022-06-01", -1], ["2023-02-01", -0.5]]);
    expect(loadStrategyStats(own)).toBeNull();
  });

  it("joins the two periods in the order the trades closed", () => {
    // An older run of the same name is not the one shown.
    run("holdout", "2026-01-01_09-00", ["2024-01-01", "2026-01-01"], [["2024-05-01", -9]]);
    run("holdout", "2026-01-02_09-00", ["2024-01-01", "2026-01-01"], [["2025-05-01", 2], ["2024-05-01", 0.5]]);
    // A run of another strategy in the same folder is not read.
    mkdirSync(path.join(reportsDir, "test", "2026-02-01_10-00_SomethingElse"), { recursive: true });
    const stats = loadStrategyStats(own);
    expect(stats).not.toBeNull();
    expect(stats?.strategy).toBe(name);
    expect(stats?.from).toBe(day("2022-01-01"));
    expect(stats?.to).toBe(day("2026-01-01"));
    expect(stats?.holdoutFrom).toBe(day("2024-01-01"));
    expect(stats?.trades).toBe(5);
    expect(stats?.wins).toBe(3);
    expect(stats?.sumR).toBeCloseTo(2, 10);
    expect(stats?.meanR).toBeCloseTo(0.4, 10);
    expect(stats?.avgWinR).toBeCloseTo(3.5 / 3, 10);
    expect(stats?.avgLossR).toBeCloseTo(-0.75, 10);
    // Up to +1, down to −0.5: the deepest fall from a peak is 1.5.
    expect(stats?.maxDrawdownR).toBeCloseTo(1.5, 10);
    expect(stats?.tradesPerYear).toBeCloseTo(5 / 4, 2);
    expect(stats?.curve.map((point) => point.sum)).toEqual([1, 0, -0.5, 0, 2]);
    expect(stats?.curve.map((point) => point.time)).toEqual(["2022-03-01", "2022-06-01", "2023-02-01", "2024-05-01", "2025-05-01"].map(day));
  });

  it("gives the recorded result of the rule traded by hand (TZ 17.49)", () => {
    const stats = loadStrategyStats(loadConfig());
    expect(stats?.trades).toBe(39 + 26);
    expect(stats?.sumR).toBeCloseTo(39 * 0.204 + 26 * 0.226, 0);
    expect(stats?.meanR).toBeGreaterThan(0.2);
    expect(stats?.meanR).toBeLessThan(0.23);
  });
});

describe("when the computer sends a snapshot", () => {
  const T0 = Date.UTC(2026, 11, 7, 6, 0);
  const minutes = (count: number): number => T0 + count * 60_000;
  const snapshot = buildSnapshot(config, NOW, null, null);
  const print = snapshotFingerprint(snapshot);

  it("tells apart what the rule says, not the minute's prices", () => {
    const later = buildSnapshot(config, NOW + 60_000, null, null);
    expect(snapshotFingerprint(later)).toBe(print);
    const [first, ...rest] = snapshot.view.cards;
    if (first === undefined) throw new Error("no cards");
    const moved = { ...snapshot, view: { ...snapshot.view, cards: [{ ...first, today: null, spark: [1, 2, 3] }, ...rest] } };
    expect(snapshotFingerprint(moved)).toBe(print);
    const flat = { ...snapshot, view: { ...snapshot.view, cards: [{ ...first, state: { kind: "flat" as const } }, ...rest] } };
    expect(snapshotFingerprint(flat)).not.toBe(print);
    const stopped = { ...snapshot, view: { ...snapshot.view, cards: [{ ...first, stopTouchedToday: true }, ...rest] } };
    expect(snapshotFingerprint(stopped)).not.toBe(print);
    const silent = { ...snapshot, view: { ...snapshot.view, source: { kind: "terminal" as const, server: "x", serverTime: "", ageSeconds: 900, stale: true } } };
    expect(snapshotFingerprint(silent)).not.toBe(print);
  });

  it("sends the first one at once, then waits an hour when nothing changed", () => {
    expect(pushDecision(NO_PUSHES, print, T0)).toEqual({ send: true, why: "first" });
    const sent = afterPush(NO_PUSHES, print, T0);
    expect(pushDecision(sent, print, minutes(1))).toEqual({ send: false, why: "nothing new", nextAt: T0 + HEARTBEAT_MS });
    expect(pushDecision(sent, print, minutes(59))).toMatchObject({ send: false });
    expect(pushDecision(sent, print, minutes(60))).toEqual({ send: true, why: "heartbeat" });
  });

  it("sends a change soon, but not one after another", () => {
    const sent = afterPush(NO_PUSHES, print, T0);
    expect(pushDecision(sent, "other", minutes(1))).toEqual({ send: false, why: "nothing new", nextAt: T0 + CHANGE_GAP_MS });
    expect(pushDecision(sent, "other", minutes(5))).toEqual({ send: true, why: "changed" });
    expect(pushDecision(sent, "other", minutes(1), true)).toEqual({ send: true, why: "asked" });
  });

  it("never sends more than the cap in any 24 hours, even when asked", () => {
    let state = NO_PUSHES;
    let sends = 0;
    // A state that changes at every look, for three days.
    for (let minute = 0; minute < 3 * 1440; minute += 1) {
      const decision = pushDecision(state, `state ${minute}`, minutes(minute));
      if (!decision.send) continue;
      state = afterPush(state, `state ${minute}`, minutes(minute));
      sends += 1;
      expect(state.sentAt.length).toBeLessThanOrEqual(DAILY_CAP);
    }
    expect(sends).toBeLessThanOrEqual(3 * DAILY_CAP);
    expect(sends).toBeGreaterThan(2 * DAILY_CAP);
    // A month of that, with the candles and the reports at their caps, stays
    // under the 2,000 uploads of the free plan (TZ 17.60).
    expect(31 * (DAILY_CAP + CANDLES_DAILY_CAP) + REPORTS_MONTHLY_CAP).toBeLessThan(2000);
    const full: PushState = { sentAt: Array.from({ length: DAILY_CAP }, (_, index) => minutes(index)), fingerprint: print };
    expect(pushDecision(full, "other", minutes(600), true)).toEqual({ send: false, why: "cap", nextAt: T0 + 86_400_000 });
    expect(pushDecision(full, "other", minutes(1440))).toMatchObject({ send: true });
  });

  it("with nothing changing sends 24 a day", () => {
    let state = NO_PUSHES;
    let sends = 0;
    for (let minute = 0; minute < 1440; minute += 1) {
      if (!pushDecision(state, print, minutes(minute)).send) continue;
      state = afterPush(state, print, minutes(minute));
      sends += 1;
    }
    expect(sends).toBe(24);
  });

  it("reads its record back, and takes a broken one for an empty one", () => {
    const state = afterPush(afterPush(NO_PUSHES, "a", T0), "b", minutes(40));
    expect(parsePushState(JSON.stringify(state))).toEqual(state);
    expect(parsePushState("")).toEqual(NO_PUSHES);
    expect(parsePushState("null")).toEqual(NO_PUSHES);
    expect(parsePushState('{"sentAt":"x"}')).toEqual(NO_PUSHES);
    expect(parsePushState('{"sentAt":[3,"x",1],"fingerprint":5}')).toEqual({ sentAt: [1, 3], fingerprint: null });
  });
});

describe("one watcher at a time", () => {
  const T0 = Date.UTC(2026, 11, 7, 6, 0);
  const mark = watcherMark(4242, T0);

  it("takes a fresh mark for a watcher at work", () => {
    expect(parseWatcherMark(mark)).toEqual({ pid: 4242, at: T0 });
    expect(watcherAlive(mark, T0)).toBe(true);
    expect(watcherAlive(mark, T0 + CHECK_EVERY_MS)).toBe(true);
    // A look that took long: the mark is rewritten once a minute, plus the look itself.
    expect(watcherAlive(mark, T0 + WATCHER_SILENT_MS - 1)).toBe(true);
  });

  it("takes an old mark for a watcher that has died", () => {
    expect(watcherAlive(mark, T0 + WATCHER_SILENT_MS)).toBe(false);
    expect(watcherAlive(mark, T0 + 86_400_000)).toBe(false);
    // The clock was moved back: a mark from far ahead must not block a start for ever.
    expect(watcherAlive(mark, T0 - WATCHER_SILENT_MS)).toBe(false);
    expect(watcherAlive(mark, T0 - CHECK_EVERY_MS)).toBe(true);
  });

  it("takes no file and a broken file for no watcher", () => {
    for (const text of [null, "", "null", "{}", "not json", '{"pid":"7","at":1}', '{"pid":0,"at":1}', '{"pid":7,"at":"now"}', '{"pid":7.5,"at":1}', "[1,2]"]) {
      expect(parseWatcherMark(text)).toBeNull();
      expect(watcherAlive(text, T0)).toBe(false);
    }
  });

  it("gives a silent watcher longer than one look takes, and less than the half-hour between sends", () => {
    expect(WATCHER_SILENT_MS).toBeGreaterThan(CHECK_EVERY_MS + 30_000);
    expect(WATCHER_SILENT_MS).toBeLessThan(HEARTBEAT_MS);
  });
});
