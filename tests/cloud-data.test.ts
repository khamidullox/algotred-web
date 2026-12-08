// The chart's candles and the reports on the online site (TZ 17.60): their
// formats, when the computer sends them, the upload route, and what the online
// chart is served.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { GET as bars } from "../src/app/api/data/bars/route";
import { GET as newsRoute } from "../src/app/api/news/route";
import { POST as upload } from "../src/app/api/cloud-upload/route";
import type { BarsResponse, NewsItem, NewsResponse } from "../src/app/_lib/api-types";
import {
  afterDataPush,
  candlesDue,
  candlesFingerprint,
  CANDLES_DAILY_CAP,
  CANDLES_EVERY_MS,
  NO_DATA_PUSHES,
  parseCloudCandles,
  parseCloudReports,
  parseDataPushState,
  REPORTS_GAP_MS,
  REPORTS_MONTHLY_CAP,
  REPORTS_WINDOW_MS,
  reportsDue,
  type CloudCandles,
  type CloudReports,
  type CloudRow,
} from "../src/app/_lib/cloud-data";
import { readCloudCandles, readCloudReports, unpack } from "../src/app/_lib/cloud-store";

const dir = mkdtempSync(path.join(tmpdir(), "cloud-data-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HOUR = 3_600_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 8, 9, 0);
const HIDDEN_FROM = Date.UTC(2024, 10, 15, 22);
const HIDDEN_TO = Date.UTC(2026, 9, 29, 22);

const row = (time: number, close = 1.1): CloudRow => [time / 1000, close, close + 0.001, close - 0.001, close, 100, 5];
const hours = (count: number): CloudRow[] => Array.from({ length: count }, (_, index) => row(HIDDEN_TO + index * HOUR, 1.1 + index / 10_000));

const candles = (series: CloudCandles["symbols"][number]["series"] = { H1: hours(10) }): CloudCandles => ({
  version: 1,
  pushedAt: T0,
  zone: "Europe/Athens",
  hiddenFrom: HIDDEN_FROM,
  hiddenTo: HIDDEN_TO,
  symbols: [{ symbol: "EURUSD", digits: 5, series }],
});

const news = (hoursAfter: number, currency = "USD", importance: NewsItem["importance"] = "HIGH", actual: number | null = 1.5): NewsItem => ({
  time: (HIDDEN_TO + hoursAfter * HOUR) / 1000,
  currency,
  code: "nonfarm-payrolls",
  name: "Nonfarm Payrolls",
  importance,
  unit: 4,
  multiplier: 1,
  actual,
  forecast: 1.2,
  previous: 1.1,
});

const reports: CloudReports = {
  version: 1,
  pushedAt: T0,
  items: [
    {
      summary: { id: "test/2026-11-17_12-30-00_TrendD1", strategy: "TrendD1", dataset: "test", finishedAt: T0, trades: 3, firstDay: "2022-01-01", lastDay: "2024-11-15" },
      report: null,
      news: null,
    },
  ],
};

describe("the formats", () => {
  it("reads good candles back", () => {
    const good = candles({ H1: hours(5), D1: [row(HIDDEN_TO)] });
    expect(parseCloudCandles(JSON.stringify(good))).toEqual(good);
  });

  it("refuses a candle of the hidden set, candles out of order and unknown names", () => {
    const parse = (value: unknown) => parseCloudCandles(JSON.stringify(value));
    expect(parse(candles({ H1: [row(HIDDEN_TO - HOUR), ...hours(3)] }))).toBeNull();
    expect(parse(candles({ H1: [row(HIDDEN_FROM + DAY)] }))).toBeNull();
    expect(parse(candles({ H1: [...hours(3)].reverse() }))).toBeNull();
    expect(parse(candles({ H1: [row(HIDDEN_TO), row(HIDDEN_TO)] }))).toBeNull();
    expect(parse(candles({ H4: hours(2) } as never))).toBeNull();
    expect(parse({ ...candles(), symbols: [{ symbol: "../x", digits: 5, series: {} }] })).toBeNull();
    expect(parse({ ...candles(), symbols: [{ symbol: "EURUSD", digits: 5, series: { H1: [[1, 2, 3]] } }] })).toBeNull();
    expect(parse({ ...candles(), version: 2 })).toBeNull();
    expect(parseCloudCandles("not json")).toBeNull();
  });

  it("takes news after the hidden set in order of time, and refuses any other (TZ 17.61)", () => {
    const parse = (value: unknown) => parseCloudCandles(JSON.stringify(value));
    const good = { ...candles(), news: [news(1), news(2, "EUR", "MODERATE", null)] };
    expect(parse(good)).toEqual(good);
    expect(parse({ ...candles(), news: [news(-1)] })).toBeNull();
    expect(parse({ ...candles(), news: [news(2), news(1)] })).toBeNull();
    expect(parse({ ...candles(), news: [{ ...news(1), importance: "BIG" }] })).toBeNull();
    expect(parse({ ...candles(), news: [{ ...news(1), actual: "1.5" }] })).toBeNull();
    expect(parse({ ...candles(), news: "none" })).toBeNull();
  });

  it("takes the contracts and the account for the positions, and refuses strange ones (TZ 17.62)", () => {
    const parse = (value: unknown) => parseCloudCandles(JSON.stringify(value));
    const base = candles();
    const symbol = base.symbols[0] as CloudCandles["symbols"][number];
    const contract = { contractSize: 100000, usdSide: "quote" as const, lotStep: 0.01, lotMin: 0.01, lotMax: 0, source: "конфиг проекта" };
    const good = { ...base, symbols: [{ ...symbol, contract }], account: { deposit: 10000, riskPct: 0.5 } };
    expect(parse(good)).toEqual(good);
    expect(parse({ ...base, symbols: [{ ...symbol, contract: { ...contract, contractSize: -1 } }] })).toBeNull();
    expect(parse({ ...base, symbols: [{ ...symbol, contract: { ...contract, usdSide: "middle" } }] })).toBeNull();
    expect(parse({ ...base, account: { deposit: 0, riskPct: 0.5 } })).toBeNull();
    expect(candlesFingerprint(good)).not.toBe(candlesFingerprint(base));
  });

  it("reads good reports back and refuses a strange run id", () => {
    expect(parseCloudReports(JSON.stringify(reports))).toEqual(reports);
    const strange = { ...reports, items: [{ ...reports.items[0], summary: { ...reports.items[0]?.summary, id: "../../etc" } }] };
    expect(parseCloudReports(JSON.stringify(strange))).toBeNull();
    expect(parseCloudReports(JSON.stringify({ ...reports, items: [{ summary: null }] }))).toBeNull();
  });

  it("tells candles apart by their last candles, not by when they were sent", () => {
    const print = candlesFingerprint(candles());
    expect(candlesFingerprint({ ...candles(), pushedAt: T0 + HOUR })).toBe(print);
    expect(candlesFingerprint(candles({ H1: hours(11) }))).not.toBe(print);
    // A release that came out changes what is sent, with the same candles.
    const waiting = candlesFingerprint({ ...candles(), news: [news(5, "USD", "HIGH", null)] });
    expect(waiting).not.toBe(print);
    expect(candlesFingerprint({ ...candles(), news: [news(5)] })).not.toBe(waiting);
  });
});

describe("when the computer sends candles and reports", () => {
  it("sends candles once an hour at most, and only new ones", () => {
    expect(candlesDue(NO_DATA_PUSHES.candles, "a", T0)).toBe(true);
    const sent = afterDataPush(NO_DATA_PUSHES.candles, "a", T0, DAY);
    expect(candlesDue(sent, "b", T0 + CANDLES_EVERY_MS - 1)).toBe(false);
    expect(candlesDue(sent, "b", T0 + CANDLES_EVERY_MS)).toBe(true);
    expect(candlesDue(sent, "a", T0 + 5 * HOUR)).toBe(false);
  });

  it("never sends more candles than the daily cap", () => {
    let state = NO_DATA_PUSHES.candles;
    let sends = 0;
    for (let minute = 0; minute < 3 * 1440; minute += 1) {
      const now = T0 + minute * 60_000;
      if (!candlesDue(state, `bars ${minute}`, now)) continue;
      state = afterDataPush(state, `bars ${minute}`, now, DAY);
      sends += 1;
      expect(state.sentAt.length).toBeLessThanOrEqual(CANDLES_DAILY_CAP);
    }
    expect(sends).toBeLessThanOrEqual(3 * CANDLES_DAILY_CAP);
  });

  it("sends reports when one changed, ten minutes apart, at most the monthly cap", () => {
    expect(reportsDue(NO_DATA_PUSHES.reports, "a", T0)).toBe(true);
    const sent = afterDataPush(NO_DATA_PUSHES.reports, "a", T0, REPORTS_WINDOW_MS);
    expect(reportsDue(sent, "a", T0 + DAY)).toBe(false);
    expect(reportsDue(sent, "b", T0 + REPORTS_GAP_MS - 1)).toBe(false);
    expect(reportsDue(sent, "b", T0 + REPORTS_GAP_MS)).toBe(true);
    let state = NO_DATA_PUSHES.reports;
    const times: number[] = [];
    for (let minute = 0; minute < 40 * 1440; minute += 10) {
      const now = T0 + minute * 60_000;
      if (!reportsDue(state, `runs ${minute}`, now)) continue;
      state = afterDataPush(state, `runs ${minute}`, now, REPORTS_WINDOW_MS);
      times.push(now);
    }
    // A report changing every ten minutes for 40 days: never more than the cap in any 31 days.
    for (const time of times) {
      expect(times.filter((other) => other > time - REPORTS_WINDOW_MS && other <= time).length).toBeLessThanOrEqual(REPORTS_MONTHLY_CAP);
    }
    expect(times.length).toBe(2 * REPORTS_MONTHLY_CAP);
  });

  it("reads its record back, and takes a broken one for an empty one", () => {
    const state = { candles: afterDataPush(NO_DATA_PUSHES.candles, "a", T0, DAY), reports: NO_DATA_PUSHES.reports };
    expect(parseDataPushState(JSON.stringify(state))).toEqual(state);
    expect(parseDataPushState("")).toEqual(NO_DATA_PUSHES);
    expect(parseDataPushState("[1]")).toEqual(NO_DATA_PUSHES);
    expect(parseDataPushState('{"candles":{"sentAt":[2,"x",1]}}')).toEqual({ candles: { sentAt: [1, 2], fingerprint: null }, reports: NO_DATA_PUSHES.reports });
  });
});

describe("the upload route and the online chart", () => {
  const token = "local-test-token-0123456789";
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });
  const online = (): void => {
    process.env.ALGOTRED_CLOUD = "1";
    process.env.ALGOTRED_PUSH_TOKEN = token;
    process.env.ALGOTRED_SNAPSHOT_FILE = path.join(dir, "store", "snapshot.json");
  };
  const send = (kind: string, body: Uint8Array, authorization: string | null = `Bearer ${token}`): Promise<Response> =>
    upload(
      new Request(`http://localhost/api/cloud-upload?kind=${kind}`, {
        method: "POST",
        body: new Uint8Array(body),
        headers: authorization === null ? {} : { authorization },
      }),
    );
  const packed = (value: unknown): Uint8Array => gzipSync(JSON.stringify(value));
  const ask = async (query: string): Promise<{ status: number; body: BarsResponse & { error?: string } }> => {
    const response = await bars(new Request(`http://localhost/api/data/bars?${query}`));
    return { status: response.status, body: (await response.json()) as BarsResponse & { error?: string } };
  };

  it("is closed at home and without the push token", async () => {
    online();
    delete process.env.ALGOTRED_CLOUD;
    delete process.env.VERCEL;
    expect((await send("candles", packed(candles()))).status).toBe(404);
    online();
    expect((await send("candles", packed(candles()), null)).status).toBe(401);
    expect((await send("candles", packed(candles()), "Bearer wrong-token-0123456789")).status).toBe(401);
    expect(await readCloudCandles()).toBeNull();
  });

  it("refuses a wrong kind, a body that is not packed, and candles of the hidden set", async () => {
    online();
    expect((await send("snapshot", packed(candles()))).status).toBe(400);
    expect((await send("candles", new TextEncoder().encode(JSON.stringify(candles())))).status).toBe(400);
    expect((await send("candles", packed(reports))).status).toBe(400);
    expect((await send("candles", packed(candles({ H1: [row(HIDDEN_TO - HOUR)] })))).status).toBe(400);
    expect((await send("reports", packed(candles()))).status).toBe(400);
    expect(await readCloudCandles()).toBeNull();
    expect(await readCloudReports()).toBeNull();
  });

  it("keeps good candles and reports packed as they came", async () => {
    online();
    const body = packed(candles());
    const response = await send("candles", body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, bytes: body.length });
    expect(await readCloudCandles()).toEqual(candles());
    expect((await send("reports", packed(reports))).status).toBe(200);
    expect(await readCloudReports()).toEqual(reports);
    expect(unpack(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("serves the news that came with the candles, for the instrument's currencies (TZ 17.61)", async () => {
    online();
    const askNews = async (query: string): Promise<NewsResponse> =>
      (await (await newsRoute(new Request(`http://localhost/api/news?${query}`))).json()) as NewsResponse;
    const range = `from=${HIDDEN_TO / 1000}&to=${HIDDEN_TO / 1000 + 10 * 3600}`;
    expect((await send("candles", packed(candles()))).status).toBe(200);
    expect(await askNews(`symbol=EURUSD&${range}&importance=HIGH`)).toEqual({ items: [], problem: "компьютер ещё не присылал новости" });
    const sent = [news(1), news(2, "EUR", "MODERATE"), news(3, "JPY"), news(20)];
    expect((await send("candles", packed({ ...candles(), news: sent }))).status).toBe(200);
    expect(await askNews(`symbol=EURUSD&${range}&importance=HIGH`)).toEqual({ items: [sent[0]], problem: null });
    expect((await askNews(`symbol=EURUSD&${range}&importance=MODERATE`)).items).toEqual([sent[0], sent[1]]);
    expect((await askNews(`symbol=US500&${range}&importance=MODERATE`)).items).toEqual([sent[0]]);
  });

  it("serves the online chart from the candles that were sent, and nothing else", async () => {
    online();
    expect((await send("candles", packed(candles({ H1: hours(10) })))).status).toBe(200);
    const { status, body } = await ask("symbol=EURUSD&timeframe=H1&limit=4");
    expect(status).toBe(200);
    expect(body.digits).toBe(5);
    expect(body.total).toBe(10);
    expect(body.offset).toBe(6);
    expect(body.bars.map((bar) => bar.time)).toEqual(hours(10).slice(6).map((item) => item[0]));
    // The server time of Athens in late October 2026 is UTC+2.
    expect((body.bars[0]?.serverTime ?? 0) - (body.bars[0]?.time ?? 0)).toBe(7200);
    expect(body.hiddenFrom).toBe(HIDDEN_FROM / 1000);
    expect(body.hiddenTo).toBe(HIDDEN_TO / 1000);
    expect((await ask("symbol=EURUSD&timeframe=D1")).status).toBe(404);
    expect((await ask("symbol=GBPUSD&timeframe=H1")).status).toBe(404);
  });
});
