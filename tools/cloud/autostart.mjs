// Starts the sending of snapshots by itself when the user signs in to Windows
// (TZ 17.56): a scheduled task of the current user that runs
// tools/cloud/push-snapshot.ts --watch --log without a window.
//
// Usage: node tools/cloud/autostart.mjs install   register the task and start it now
//        node tools/cloud/autostart.mjs remove    stop it and take the task away
//        node tools/cloud/autostart.mjs status    the task's state, then what the sender says
//
// The task starts at sign-in and is asked to start again every few minutes; a
// start while it is already running is ignored, so the repeat only brings a
// dead watcher back. The repeat is the only thing that does: the task runs
// under conhost --headless (a console program with no window to close by
// accident), and conhost ends with code 0 whatever became of the program in
// it, so Windows never sees a failure to restart after. What the watcher does
// is in .cloud-push.log.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

const TASK = "AlgotredCloudPush";
const LOCK_FILE = ".cloud-push.lock";
const project = process.cwd();
const node = process.execPath;
const conhost = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "conhost.exe");
const WATCH_ARGS = "--import tsx tools/cloud/push-snapshot.ts --watch --log";
/** How often Windows is asked to start the task again; a dead watcher is back within this. */
const REPEAT_MINUTES = 5;

/** A PowerShell string literal. */
const q = (text) => `'${String(text).replaceAll("'", "''")}'`;

/**
 * Runs a PowerShell script and returns { ok, out }. The script goes in as
 * -EncodedCommand: no quoting on the way, so a project folder with any
 * letters in its name arrives as it is.
 */
function powershell(script) {
  const full = `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`;
  const run = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(full, "utf16le").toString("base64")], {
    encoding: "utf8",
  });
  const error = (run.stderr ?? "").replace(/#< CLIXML[\s\S]*/, "").trim();
  return { ok: run.status === 0, out: (run.stdout ?? "").trim(), error };
}

function stop(message) {
  console.error(message);
  process.exit(1);
}

/** "absent", or "<state>|<last run, ISO>|<last result>". */
function taskFacts() {
  const run = powershell(
    `$task = Get-ScheduledTask -TaskName ${q(TASK)} -ErrorAction SilentlyContinue; ` +
      `if ($null -eq $task) { 'absent' } else { $info = $task | Get-ScheduledTaskInfo; "$($task.State)|$($info.LastRunTime.ToString('s'))|$($info.LastTaskResult)" }`,
  );
  if (!run.ok) stop(`Не удалось спросить у Windows про задачу:\n${run.error}`);
  if (run.out === "absent") return null;
  const [state, lastRun, result] = run.out.split("|");
  return { state, lastRun, result: Number(result) };
}

function install() {
  if (process.platform !== "win32") stop("Автозапуск сделан для Windows.");
  if (!existsSync("tools/cloud/push-snapshot.ts") || !existsSync("node_modules/tsx")) {
    stop("Запускайте из папки проекта, после npm install: здесь нет tools/cloud/push-snapshot.ts или пакета tsx.");
  }
  const run = powershell(
    [
      `$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name`,
      `$action = New-ScheduledTaskAction -Execute ${q(conhost)} -Argument ${q(`--headless "${node}" ${WATCH_ARGS}`)} -WorkingDirectory ${q(project)}`,
      `$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $user`,
      // Without a duration the repeat goes on for as long as the task exists.
      `$again = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(${REPEAT_MINUTES}) -RepetitionInterval (New-TimeSpan -Minutes ${REPEAT_MINUTES})`,
      `$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries`,
      `$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited`,
      `Register-ScheduledTask -TaskName ${q(TASK)} -Action $action -Trigger $atLogon, $again -Settings $settings -Principal $principal -Force -Description ${q(
        "Algotred: sends the Signals snapshot to the online site (tools/cloud/push-snapshot.ts --watch). Remove: npm run cloud:autostart:remove",
      )} | Out-Null`,
      `Start-ScheduledTask -TaskName ${q(TASK)}`,
      `'registered'`,
    ].join("; "),
  );
  if (!run.ok || run.out !== "registered") stop(`Windows не приняла задачу:\n${run.error || run.out}`);
  console.log(`Задача «${TASK}» создана и запущена: отправка снимков будет стартовать сама при входе в Windows, без окна.`);
  console.log("Проверить: npm run cloud:status. Убрать: npm run cloud:autostart:remove.");
}

function remove() {
  const facts = taskFacts();
  if (facts === null) {
    console.log(`Задачи «${TASK}» нет: убирать нечего.`);
    return;
  }
  // The watcher the task started, by its own mark; a watcher in a window of the person's is not touched.
  let pid = null;
  if (facts.state === "Running" && existsSync(LOCK_FILE)) {
    try {
      pid = JSON.parse(readFileSync(LOCK_FILE, "utf8")).pid ?? null;
    } catch {
      pid = null;
    }
  }
  const run = powershell(`Stop-ScheduledTask -TaskName ${q(TASK)}; Unregister-ScheduledTask -TaskName ${q(TASK)} -Confirm:$false; 'removed'`);
  if (!run.ok || run.out !== "removed") stop(`Windows не убрала задачу:\n${run.error || run.out}`);
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid);
    } catch {
      // Already gone with the task.
    }
    rmSync(LOCK_FILE, { force: true });
  }
  console.log(`Задача «${TASK}» остановлена и убрана. Отправку теперь можно запускать только руками: npm run cloud:push`);
}

function status() {
  const facts = taskFacts();
  if (facts === null) console.log("Автозапуск: не установлен. Установить: npm run cloud:autostart");
  else if (facts.state === "Running") console.log(`Автозапуск: установлен, задача работает с ${facts.lastRun.replace("T", " ")}.`);
  else console.log(`Автозапуск: установлен, но сейчас задача не работает (состояние ${facts.state}, последний запуск ${facts.lastRun.replace("T", " ")}). Windows запустит её снова в течение ${REPEAT_MINUTES} минут.`);
  spawnSync(node, [...WATCH_ARGS.split(" ").slice(0, 3), "--status"], { stdio: "inherit" });
}

const command = process.argv[2];
if (command === "install") install();
else if (command === "remove") remove();
else if (command === "status") status();
else stop("Команды: install, remove, status.");
