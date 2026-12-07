// Sends the snapshot of the "Signals" page from this computer to the online
// site (TZ 17.55). The terminal's candles and the engine are here; the online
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
// otherwise once in half an hour: the free storage of the online site counts
// uploads (src/app/_lib/snapshot-push.ts). What was sent and when is kept in
// .cloud-push.json, so that a restart does not start the count again.
//
// Only one watcher works at a time (TZ 17.56): it keeps a mark in
// .cloud-push.lock, and a second one started next to it steps aside. Two
// could read the count of sends at the same moment and both send: uploads
// the count does not see, out of an allowance that must not be overrun.
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { loadConfig } from "../../src/config";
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
import { defaultFeedDir } from "../../src/signals/terminal-feed";

const STATE_FILE = ".cloud-push.json";
const LOCK_FILE = ".cloud-push.lock";
const LOG_FILE = ".cloud-push.log";
/** The log is cut back to its last lines when it has grown past this. */
const LOG_TRIM_BYTES = 300_000;
const LOG_KEEP_LINES = 500;
/** A request that hangs must not outlast the watcher's mark. */
const SEND_TIMEOUT_MS = 30_000;
const WHY = { first: "первая отправка", changed: "сигналы изменились", heartbeat: "прошло полчаса", asked: "по запросу" } as const;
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

async function lookSafely(asked: boolean): Promise<Outcome> {
  try {
    return await look(asked);
  } catch (error) {
    return { kind: "problem", text: `не отправлено: ${(error as Error).message}` };
  }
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
  say("слежу за сигналами: снимок уходит на сайт, когда сигналы меняются, и раз в полчаса");
  if (!logging) console.log("Остановить: Ctrl+C.");

  // The same trouble is said once, not every minute: until it changes or goes away.
  let lastProblem: string | null = null;
  for (;;) {
    // Two that started in the same moment, or one started while this one slept
    // with the computer: the mark names one of them, and the other one leaves.
    const other = workingWatcher(Date.now());
    if (other !== null && other.pid !== process.pid) {
      say("рядом работает другая отправка, эта завершается");
      return;
    }
    writeFileSync(LOCK_FILE, watcherMark(process.pid, Date.now()));
    const outcome = await lookSafely(false);
    if (outcome.kind === "problem") {
      if (outcome.text !== lastProblem) say(outcome.text, true);
      lastProblem = outcome.text;
    } else {
      if (outcome.kind === "sent") say(outcome.text);
      lastProblem = null;
    }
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
  const lines = (readText(LOG_FILE) ?? "").split(/\r?\n/).filter((line) => line !== "");
  if (lines.length > 0) console.log(`Последние строки журнала (${LOG_FILE}):\n${lines.slice(-6).map((line) => `  ${line}`).join("\n")}`);
}

if (process.argv.includes("--status")) {
  status();
} else if (process.argv.includes("--watch")) {
  await watch();
} else {
  const outcome = await lookSafely(true);
  if (outcome.kind === "sent") say(outcome.text);
  else say(outcome.kind === "problem" ? outcome.text : "отправлять нечего", true);
  process.exitCode = outcome.kind === "sent" ? 0 : 1;
}
