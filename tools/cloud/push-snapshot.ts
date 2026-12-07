// Sends the snapshot of the "Signals" page from this computer to the online
// site (TZ 17.55). The terminal's candles and the engine are here; the online
// site only draws what it is sent.
//
// Settings come from .env.local in the project folder (never committed):
//   ALGOTRED_CLOUD_URL   the address of the online site, e.g. https://name.vercel.app
//   ALGOTRED_PUSH_TOKEN  the same key that is set on the server
//
// Usage: npx tsx tools/cloud/push-snapshot.ts          one send, now
//        npx tsx tools/cloud/push-snapshot.ts --watch  looks every minute, until stopped
//
// With --watch a snapshot goes out when what the rule says has changed and
// otherwise once in half an hour: the free storage of the online site counts
// uploads (src/app/_lib/snapshot-push.ts). What was sent and when is kept in
// .cloud-push.json, so that a restart does not start the count again.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "../../src/config";
import { defaultLiveDir } from "../../src/app/_lib/live-series";
import { buildSnapshot } from "../../src/app/_lib/snapshot";
import { afterPush, CHECK_EVERY_MS, NO_PUSHES, parsePushState, pushDecision, snapshotFingerprint, type PushState } from "../../src/app/_lib/snapshot-push";
import { defaultFeedDir } from "../../src/signals/terminal-feed";

const STATE_FILE = ".cloud-push.json";
const WHY = { first: "первая отправка", changed: "сигналы изменились", heartbeat: "прошло полчаса", asked: "по запросу" } as const;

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

const clock = (time: number = Date.now()): string => new Date(time).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
const readState = (): PushState => (existsSync(STATE_FILE) ? parsePushState(readFileSync(STATE_FILE, "utf8")) : NO_PUSHES);

/** One look: sends when it is time. Returns false only when a send was due and failed. */
async function look(asked: boolean): Promise<boolean> {
  const { ALGOTRED_CLOUD_URL: url, ALGOTRED_PUSH_TOKEN: token } = settings();
  if (url === undefined || token === undefined) {
    console.error("В .env.local нужны ALGOTRED_CLOUD_URL и ALGOTRED_PUSH_TOKEN.");
    return false;
  }
  const now = Date.now();
  const snapshot = buildSnapshot(loadConfig(), now, defaultFeedDir(), defaultLiveDir());
  const fingerprint = snapshotFingerprint(snapshot);
  const state = readState();
  const decision = pushDecision(state, fingerprint, now, asked);
  if (!decision.send) {
    if (decision.why === "cap") console.error(`${clock()} дневной запас отправок исчерпан, следующая не раньше ${clock(decision.nextAt)}`);
    return decision.why !== "cap" || !asked;
  }
  const response = await fetch(new URL("/api/snapshot", url), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(snapshot),
  });
  if (!response.ok) {
    console.error(`${clock()} сайт ответил ${response.status}: ${(await response.text()).slice(0, 200)}`);
    return false;
  }
  writeFileSync(STATE_FILE, JSON.stringify(afterPush(state, fingerprint, now)));
  const source = snapshot.view.source;
  const from = source.kind === "terminal" ? `терминал ${source.server}` : "файлы из папки данных";
  console.log(`${clock()} отправлено (${WHY[decision.why]}): индексов ${snapshot.view.cards.length}, сделок в журнале ${snapshot.view.journal.length}, ${from}`);
  return true;
}

if (process.argv.includes("--watch")) {
  console.log("Слежу за сигналами. Снимок уходит на сайт, когда сигналы меняются, и раз в полчаса. Остановить: Ctrl+C.");
  for (;;) {
    try {
      await look(false);
    } catch (error) {
      console.error(`${clock()} не отправлено: ${(error as Error).message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS));
  }
} else {
  process.exitCode = (await look(true)) ? 0 : 1;
}
