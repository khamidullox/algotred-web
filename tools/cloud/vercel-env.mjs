// Sets one environment variable of the linked Vercel project. The value goes
// to the Vercel CLI through its standard input: it is never part of a command
// line, so it is not quoted, not mangled by the shell and not seen in the
// list of running programs.
import { spawnSync } from "node:child_process";

export const VERCEL = "npx --no-install vercel";

/** Returns null when the variable was set, else what the CLI said. */
export function setEnv(name, value, { environment = "production", sensitive = true } = {}) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error(`not a variable name: ${name}`);
  const command = `${VERCEL} env add ${name} --environment ${environment} ${sensitive ? "--sensitive" : "--no-sensitive"} --force --yes`;
  const run = spawnSync(command, { shell: true, input: value, encoding: "utf8" });
  return run.status === 0 ? null : (run.stderr || run.stdout || "нет ответа").trim().split(/\r?\n/).slice(-3).join("\n");
}
