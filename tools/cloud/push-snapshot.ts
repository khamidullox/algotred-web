// Sends the snapshot of the "Signals" page from this computer to the online
// site (TZ 17.55), and since TZ 17.60 the terminal's candles for the "Chart"
// page and the saved reports for the "Reports" page. The terminal's candles and the engine are here; the online
// site only draws what it is sent.
//
// Settings come from .env.local in the project folder (never committed):
//   ALGOTRED_CLOUD_URL   the address of the online site, e.g. https://name.vercel.app
//   ALGOTRED_PUSH_TOKEN  the same key that is set on the server
//
// Usage: npx tsx tools/cloud/push-snapshot.ts           one send, now
//        npx tsx tools/cloud/push-snapshot.ts --watch   looks every minute, until stopped
//        npx tsx tools/cloud/push-snapshot.ts --status  says whether sending works; sends nothing
//        --log  with --watch: every line also goes to .cloud-push.log (the autostart runs without a window)
//
// With --watch a snapshot goes out when what the rule says has changed and
// otherwise once an hour: the free storage of the online site counts
// uploads (src/app/_lib/snapshot-push.ts). What was sent and when is kept in
// .cloud-push.json, so that a restart does not start the count again.
// Candles (with the news since TZ 17.61) go once an hour when there are new ones, reports when one of them
// changed (src/app/_lib/cloud-data.ts); their count is kept in
// .cloud-push-data.json. The one-off send sends what is due of them too.
//
// Only one watcher works at a time (TZ 17.56): it keeps a mark in
// .cloud-push.lock, and a second one started next to it steps aside. Two
// could read the count of sends at the same moment and both send: uploads
// the count does not see, out of an allowance that must not be overrun.
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { loadConfig, type Config } from "../../src/config";
import { buildCloudCandles, buildCloudReports, pack, reportsFingerprint } from "../../src/app/_lib/cloud-build";
import {
  afterDataPush,
  candlesDue,
  candlesFingerprint,
  CANDLES_DAILY_CAP,
  parseDataPushState,
  REPORTS_MONTHLY_CAP,
  REPORTS_WINDOW_MS,
  reportsDue,
  type DataPushState,
} from "../../src/app/_lib/cloud-data";
import { defaultLiveDir } from "../../src/app/_lib/live-series";
import { buildSnapshot } from "../../src/app/_lib/snapshot";
import {
  afterPush,
  CHECK_EVERY_MS,
  DAILY_CAP,
  NO_PUSHES,
  parsePushState,
  parseWatcherMark,
  pushDecision,
  snapshotFingerprint,
  watcherAlive,
  watcherMark,
  type PushState,
} from "../../src/app/_lib/snapshot-push";
import { defaultFeedDir, readTerminalFeed } from "../../src/signals/terminal-feed";

const STATE_FILE = ".cloud-push.json";
const DATA_STATE_FILE = ".cloud-push-data.json";
/** A packed file larger than this is not sent: the site takes up to 4,000,000 bytes. */
const UPLOAD_MAX_BYTES = 4_000_000;
const DAY_MS = 86_400_000;
const LOCK_FILE = ".cloud-push.lock";
const LOG_FILE = ".cloud-push.log";
/** The log is cut back to its last lines when it has grown past this. */
const LOG_TRIM_BYTES = 300_000;
const LOG_KEEP_LINES = 500;
/** A request that hangs must not outlast the watcher's mark. */
const SEND_TIMEOUT_MS = 30_000;
const WHY = { first: "первая отправка", changed: "сигналы изменились", heartbeat: "прошёл час", asked: "по запросу" } as const;
const NO_SETTINGS = "в .env.local нет адреса сайта и ключа отправки; они появятся после команды npm run cloud:setup";

const logging = process.argv.includes("--log");

/** KEY=value lines of .env.local; the process's own environment wins. */
function settings(): Record<string, string> {
  const values: Record<string, string> = {};
  if (existsSync(".env.local")) {
    for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (match !== null) values[match[1] as string] = (match[2] as string).replace(/^"(.*)"$/, "$1");
    }
  }
  for (const key of ["ALGOTRED_CLOUD_URL", "ALGOTRED_PUSH_TOKEN"]) {
    const own = process.env[key];
    if (own !== undefined && own !== "") values[key] = own;
  }
  return values;
}

const two = (value: number): string => String(value).padStart(2, "0");
const clock = (time: number = Date.now()): string => {
  const at = new Date(time);
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
};
const day = (time: number = Date.now()): string => {
  const at = new Date(time);
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
};

/** One line for the person: to the window, and to the log when one is kept. */
function say(text: string, problem = false): void {
  const line = `${clock()} ${text}`;
  if (problem) console.error(line);
  else console.log(line);
  if (logging) appendFileSync(LOG_FILE, `${day()} ${line}\n`);
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const readState = (): PushState => parsePushState(readText(STATE_FILE) ?? "");
const readDataState = (): DataPushState => parseDataPushState(readText(DATA_STATE_FILE) ?? "");
const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(2)} МБ`;

type Outcome =
  | { readonly kind: "sent"; readonly text: string }
  /** Nothing new to send. */
  | { readonly kind: "quiet" }
  | { readonly kind: "problem"; readonly text: string };

/** One look: sends when it is time. */
async function look(asked: boolean): Promise<Outcome> {
  const { ALGOTRED_CLOUD_URL: url, ALGOTRED_PUSH_TOKEN: token } = settings();
  if (url === undefined || token === undefined) return { kind: "problem", text: NO_SETTINGS };
  const now = Date.now();
  const snapshot = buildSnapshot(loadConfig(), now, defaultFeedDir(), defaultLiveDir());
  const fingerprint = snapshotFingerprint(snapshot);
  const state = readState();
  const decision = pushDecision(state, fingerprint, now, asked);
  if (!decision.send) {
    if (decision.why !== "cap") return { kind: "quiet" };
    return { kind: "problem", text: `дневной запас отправок исчерпан, следующая не раньше ${clock(decision.nextAt)}` };
  }
  const response = await fetch(new URL("/api/snapshot", url), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(snapshot),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!response.ok) return { kind: "problem", text: `сайт ответил ${response.status}: ${(await response.text()).slice(0, 200)}` };
  writeFileSync(STATE_FILE, JSON.stringify(afterPush(state, fingerprint, now)));
  const source = snapshot.view.source;
  const from = source.kind === "terminal" ? `терминал ${source.server}` : "файлы из папки данных";
  return { kind: "sent", text: `отправлено (${WHY[decision.why]}): индексов ${snapshot.view.cards.length}, сделок в журнале ${snapshot.view.journal.length}, ${from}` };
}

async function upload(url: string, token: string, kind: "candles" | "reports", packed: Buffer): Promise<string | null> {
  if (packed.length > UPLOAD_MAX_BYTES) return `слишком большой файл: ${megabytes(packed.length)}`;
  const response = await fetch(new URL(`/api/cloud-upload?kind=${kind}`, url), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/gzip" },
    body: new Uint8Array(packed),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  return response.ok ? null : `сайт ответил ${response.status}: ${(await response.text()).slice(0, 200)}`;
}

/** The chart's candles, when an hour has passed and the terminal has new ones. */
async function lookCandles(config: Config): Promise<Outcome> {
  const { ALGOTRED_CLOUD_URL: url, ALGOTRED_PUSH_TOKEN: token } = settings();
  if (url === undefined || token === undefined) return { kind: "problem", text: NO_SETTINGS };
  const now = Date.now();
  const state = readDataState();
  // Cheap check first: without the time for a send nothing is built.
  if (!candlesDue(state.candles, "", now)) return { kind: "quiet" };
  const feedDir = defaultFeedDir();
  const candles = buildCloudCandles(config, defaultLiveDir(), now, feedDir === null ? { kind: "absent" } : readTerminalFeed(feedDir, now));
  if (candles === null) return { kind: "problem", text: "свечи не отправлены: граница скрытого набора неизвестна (проверьте страницу «Данные»)" };
  const fingerprint = candlesFingerprint(candles);
  if (!candlesDue(state.candles, fingerprint, now)) return { kind: "quiet" };
  const packed = pack(candles);
  const problem = await upload(url, token, "candles", packed);
  if (problem !== null) return { kind: "problem", text: `свечи не отправлены: ${problem}` };
  writeFileSync(DATA_STATE_FILE, JSON.stringify({ ...state, candles: afterDataPush(state.candles, fingerprint, now, DAY_MS) }));
  const rows = candles.symbols.reduce((sum, item) => sum + Object.values(item.series).reduce((count, list) => count + (list?.length ?? 0), 0), 0);
  return { kind: "sent", text: `свечи графика отправлены: инструментов ${candles.symbols.length}, свечей ${rows}, новостей ${candles.news?.length ?? 0}, ${megabytes(packed.length)}` };
}

/** The reports, when one of them was added or changed. */
async function lookReports(config: Config): Promise<Outcome> {
  const { ALGOTRED_CLOUD_URL: url, ALGOTRED_PUSH_TOKEN: token } = settings();
  if (url === undefined || token === undefined) return { kind: "problem", text: NO_SETTINGS };
  const now = Date.now();
  const state = readDataState();
  const fingerprint = reportsFingerprint(config);
  if (!reportsDue(state.reports, fingerprint, now)) return { kind: "quiet" };
  const reports = buildCloudReports(config, now);
  const packed = pack(reports);
  const problem = await upload(url, token, "reports", packed);
  if (problem !== null) return { kind: "problem", text: `отчёты не отправлены: ${problem}` };
  writeFileSync(DATA_STATE_FILE, JSON.stringify({ ...readDataState(), reports: afterDataPush(state.reports, fingerprint, now, REPORTS_WINDOW_MS) }));
  return { kind: "sent", text: `отчёты отправлены: прогонов ${reports.items.length}, ${megabytes(packed.length)}` };
}

async function safely(step: () => Promise<Outcome>, what: string): Promise<Outcome> {
  try {
    return await step();
  } catch (error) {
    return { kind: "problem", text: `${what}не отправлено: ${(error as Error).message}` };
  }
}

/** The snapshot, then the candles, then the reports: each on its own, a failure of one does not hold the others. */
async function lookAll(asked: boolean): Promise<Outcome[]> {
  const outcomes = [await safely(() => look(asked), "")];
  let config: Config;
  try {
    config = loadConfig();
  } catch (error) {
    return [...outcomes, { kind: "problem", text: `свечи и отчёты не отправлены: ${(error as Error).message}` }];
  }
  outcomes.push(await safely(() => lookCandles(config), "свечи: "));
  outcomes.push(await safely(() => lookReports(config), "отчёты: "));
  return outcomes;
}

/** Keeps the last lines of a log that has grown large. */
function trimLog(): void {
  if (!existsSync(LOG_FILE) || statSync(LOG_FILE).size <= LOG_TRIM_BYTES) return;
  const lines = (readText(LOG_FILE) ?? "").split(/\r?\n/).filter((line) => line !== "");
  writeFileSync(LOG_FILE, `${lines.slice(-LOG_KEEP_LINES).join("\n")}\n`);
}

/** True when a process with this id exists. */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // No right to signal it still means it is there.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The mark of a watcher that is at work now, or null. The mark has to be fresh
 * and its process has to exist: a watcher that was killed a moment ago, or one
 * from before a restart of the computer, does not hold a new one back.
 */
function workingWatcher(now: number) {
  const text = readText(LOCK_FILE);
  const mark = parseWatcherMark(text);
  return mark !== null && watcherAlive(text, now) && processExists(mark.pid) ? mark : null;
}

/** Takes the mark away if it is this process's own. */
function dropOwnMark(): void {
  if (parseWatcherMark(readText(LOCK_FILE))?.pid === process.pid) rmSync(LOCK_FILE, { force: true });
}

async function watch(): Promise<void> {
  if (workingWatcher(Date.now()) !== null) {
    console.log("Отправка уже работает: в другом окне или в фоне. Второй раз не запускаю. Проверить: npm run cloud:status");
    return;
  }
  if (logging) trimLog();
  process.on("exit", dropOwnMark);
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) process.on(signal, () => process.exit(0));
  say("слежу за сигналами: снимок уходит на сайт, когда сигналы меняются, и раз в час; свечи графика — раз в час, отчёты — когда появился новый");
  if (!logging) console.log("Остановить: Ctrl+C.");

  // The same trouble is said once, not every minute: until it changes or goes away.
  const lastProblem: (string | null)[] = [];
  for (;;) {
    // Two that started in the same moment, or one started while this one slept
    // with the computer: the mark names one of them, and the other one leaves.
    const other = workingWatcher(Date.now());
    if (other !== null && other.pid !== process.pid) {
      say("рядом работает другая отправка, эта завершается");
      return;
    }
    writeFileSync(LOCK_FILE, watcherMark(process.pid, Date.now()));
    const outcomes = await lookAll(false);
    outcomes.forEach((outcome, index) => {
      if (outcome.kind === "problem") {
        if (outcome.text !== lastProblem[index]) say(outcome.text, true);
        lastProblem[index] = outcome.text;
      } else {
        if (outcome.kind === "sent") say(outcome.text);
        lastProblem[index] = null;
      }
    });
    await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS));
  }
}

/** What a person needs to know to tell whether sending works. Sends nothing and shows no key. */
function status(): void {
  const now = Date.now();
  const { ALGOTRED_CLOUD_URL: url, ALGOTRED_PUSH_TOKEN: token } = settings();
  console.log(url === undefined ? "Адрес сайта: не задан." : `Адрес сайта: ${url}`);
  console.log(token === undefined ? "Ключ отправки: не задан. Нужна команда npm run cloud:setup." : "Ключ отправки: задан.");
  const mark = workingWatcher(now);
  console.log(mark === null ? "Слежение: не работает." : `Слежение: работает, последний раз смотрело в ${clock(mark.at)}.`);
  const sent = readState().sentAt.filter((time) => time <= now);
  const last = sent.at(-1);
  console.log(
    last === undefined
      ? "Снимки: ещё ни один не отправлен."
      : `Снимки: последний отправлен ${day(last)} в ${clock(last)} (${Math.round((now - last) / 60_000)} мин назад); за сутки ${sent.filter((time) => time > now - 86_400_000).length} из ${DAILY_CAP}.`,
  );
  const data = readDataState();
  const told = (name: string, sentAt: readonly number[], window: number, cap: number, windowName: string): string => {
    const list = sentAt.filter((time) => time <= now);
    const latest = list.at(-1);
    return latest === undefined
      ? `${name}: ещё ни разу не отправлены.`
      : `${name}: последний раз отправлены ${day(latest)} в ${clock(latest)}; ${windowName} ${list.filter((time) => time > now - window).length} из ${cap}.`;
  };
  console.log(told("Свечи графика", data.candles.sentAt, DAY_MS, CANDLES_DAILY_CAP, "за сутки"));
  console.log(told("Отчёты", data.reports.sentAt, REPORTS_WINDOW_MS, REPORTS_MONTHLY_CAP, "за 31 день"));
  const lines = (readText(LOG_FILE) ?? "").split(/\r?\n/).filter((line) => line !== "");
  if (lines.length > 0) console.log(`Последние строки журнала (${LOG_FILE}):\n${lines.slice(-6).map((line) => `  ${line}`).join("\n")}`);
}

if (process.argv.includes("--status")) {
  status();
} else if (process.argv.includes("--watch")) {
  await watch();
} else {
  const outcomes = await lookAll(true);
  for (const outcome of outcomes) if (outcome.kind !== "quiet") say(outcome.text, outcome.kind === "problem");
  if (outcomes.every((outcome) => outcome.kind === "quiet")) say("отправлять нечего", true);
  process.exitCode = (outcomes[0] as Outcome).kind === "sent" && outcomes.every((outcome) => outcome.kind !== "problem") ? 0 : 1;
}
