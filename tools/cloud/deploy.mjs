// Uploads the site's code to Vercel (TZ 17.55).
//
// Before anything is sent it asks the Vercel CLI which files it would upload
// and refuses when the list holds anything but the site's own code: candles,
// reports, research and the config stay on the computer (.vercelignore says
// the same; this is the check that it still works).
//
// Usage: node tools/cloud/deploy.mjs          upload and make it the live site
//        node tools/cloud/deploy.mjs --check  only show what would be sent
import { spawnSync } from "node:child_process";

const ALLOWED = [/^src\//, /^package\.json$/, /^package-lock\.json$/, /^next\.config\.ts$/, /^tsconfig\.json$/, /^vercel\.json$/];
const VERCEL = "npx --no-install vercel";

const dry = spawnSync(`${VERCEL} deploy --dry --json --prod`, { shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (dry.status !== 0) {
  console.error(dry.stderr || "Vercel CLI не ответил. Проверьте: npx vercel whoami");
  process.exit(1);
}
let plan;
try {
  plan = JSON.parse(dry.stdout);
} catch {
  console.error("Не разобрал ответ Vercel CLI на пробный запуск; ничего не отправлено.");
  process.exit(1);
}
const paths = plan.files.map((file) => String(file.path).replaceAll("\\", "/"));
const stray = paths.filter((path) => !ALLOWED.some((rule) => rule.test(path)));
if (plan.framework?.slug !== "nextjs" || paths.length === 0 || stray.length > 0) {
  console.error("Ничего не отправлено: список файлов не тот, что должен быть.");
  if (stray.length > 0) console.error(`Лишние файлы (${stray.length}):\n  ${stray.slice(0, 20).join("\n  ")}`);
  process.exit(1);
}
console.log(`К отправке ${paths.length} файлов, ${Math.round(plan.totalSize / 1024)} КБ: только код сайта.`);
if (process.argv.includes("--check")) process.exit(0);

const run = spawnSync(`${VERCEL} deploy --prod --yes`, { shell: true, stdio: "inherit" });
process.exit(run.status ?? 1);
