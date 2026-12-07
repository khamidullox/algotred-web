// One-time setup of the online site (TZ 17.55), run by its owner in a terminal:
//
//   node tools/cloud/setup.mjs        (or: npm run cloud:setup)
//
// 1. asks for the password the site will open with (typed here, not shown,
//    sent straight to Vercel as a secret);
// 2. makes a long random key the computer signs its snapshots with, stores it
//    on Vercel and in .env.local (never committed);
// 3. uploads the site again, because Vercel gives new settings only to a new
//    upload, and sends the first snapshot.
//
// Run it again to change the password: the key is replaced too.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setEnv, VERCEL } from "./vercel-env.mjs";

const SITE = "https://algotred-web.vercel.app";
const MIN_PASSWORD = 10;
/** A variable left by the check that values reach Vercel unchanged; not used by the site. */
const PROBE = "ALGOTRED_SETUP_PROBE";

/** Reads one line from the keyboard without showing it. */
function askHidden(question) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk) => {
      for (const letter of chunk) {
        if (letter === "\r" || letter === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (letter === "\u0003") {
          stdin.setRawMode(false);
          stdout.write("\nОтменено, ничего не изменено.\n");
          process.exit(1);
        }
        if (letter === "\u007f" || letter === "\b") value = value.slice(0, -1);
        else if (letter >= " ") value += letter;
      }
    };
    stdin.on("data", onData);
  });
}

function stop(message) {
  console.error(message);
  process.exit(1);
}

if (!process.stdin.isTTY) stop("Запустите эту команду в обычном окне терминала: пароль вводится с клавиатуры.");
if (!existsSync(".vercel/project.json")) stop("Папка не привязана к проекту Vercel. Сначала: npx vercel link --yes --project algotred-web");
const who = spawnSync(`${VERCEL} whoami`, { shell: true, encoding: "utf8" });
if (who.status !== 0) stop("Vercel CLI не вошёл в аккаунт. Сначала: npx vercel login");

console.log(`Настройка сайта ${SITE}`);
console.log(`Придумайте пароль для входа на сайт: не короче ${MIN_PASSWORD} знаков, латинские буквы и цифры.`);
console.log("Его нужно будет ввести один раз в каждом браузере, с которого вы открываете сайт. Знаки при вводе не показываются.\n");
const password = await askHidden("Пароль: ");
if (password.length < MIN_PASSWORD) stop(`Слишком короткий: нужно не меньше ${MIN_PASSWORD} знаков. Ничего не изменено.`);
if (!/^[\x21-\x7e]+$/.test(password)) stop("В пароле должны быть только латинские буквы, цифры и знаки, без пробелов. Ничего не изменено.");
if ((await askHidden("Ещё раз: ")) !== password) stop("Пароли не совпали. Ничего не изменено.");

const token = randomBytes(32).toString("hex");
for (const [name, value, label] of [
  ["ALGOTRED_SITE_PASSWORD", password, "пароль сайта"],
  ["ALGOTRED_PUSH_TOKEN", token, "ключ отправки снимков"],
]) {
  const problem = setEnv(name, value);
  if (problem !== null) stop(`Vercel не принял ${label}:\n${problem}`);
  console.log(`На Vercel записан ${label}.`);
}

// The key and the address for tools/cloud/push-snapshot.ts. Keys the Vercel CLI
// may have left here are dropped: this computer does not need them.
const dropped = new Set(["ALGOTRED_CLOUD_URL", "ALGOTRED_PUSH_TOKEN", "BLOB_READ_WRITE_TOKEN", "VERCEL_OIDC_TOKEN"]);
const kept = (existsSync(".env.local") ? readFileSync(".env.local", "utf8").split(/\r?\n/) : []).filter(
  (line) => line.trim() !== "" && !dropped.has((/^\s*([A-Z0-9_]+)\s*=/.exec(line) ?? [])[1]),
);
writeFileSync(".env.local", [...kept, `ALGOTRED_CLOUD_URL=${SITE}`, `ALGOTRED_PUSH_TOKEN=${token}`, ""].join("\n"));
console.log("Ключ отправки и адрес сайта записаны в .env.local на этом компьютере.");

// Best effort: the probe is harmless, and a refusal here must not stop the setup.
spawnSync(`${VERCEL} env rm ${PROBE} --environment development --confirm-name ${PROBE}`, { shell: true, encoding: "utf8" });

console.log("\nВыкладываю сайт с новыми настройками (около минуты)...");
const deploy = spawnSync(`"${process.execPath}" tools/cloud/deploy.mjs`, { shell: true, stdio: ["ignore", "ignore", "inherit"] });
if (deploy.status !== 0) stop("Выкладка не прошла. Повторите: npm run cloud:deploy");

console.log("Отправляю первый снимок сигналов...");
const push = spawnSync("npx tsx tools/cloud/push-snapshot.ts", { shell: true, stdio: "inherit" });

console.log(`\nГотово. Сайт: ${SITE}`);
console.log("Браузер спросит имя и пароль: имя любое (можно одну букву), пароль — тот, что вы ввели.");
console.log(push.status === 0 ? "Первый снимок уже на сайте." : "Первый снимок не ушёл: посмотрите сообщение выше.");
console.log("Чтобы сайт обновлялся, отправка должна работать: либо автозапуск (npm run cloud:autostart, один раз), либо открытое окно с командой npm run cloud:push.");
console.log("Проверить, работает ли она: npm run cloud:status");
