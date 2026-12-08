// Starts the site at home the way it runs online (TZ 17.55), on port 3100
// next to the usual one: password, only the pages served online ("Signals",
// and since TZ 17.60 "Chart" and "Reports"), data from files next to the
// snapshot file. For looking at the online mode before it is deployed.
//
// The password and the key below are for this local try-out only: they open
// nothing but http://localhost:3100. The real ones live on the server.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

export const LOCAL_PASSWORD = "local-preview-only";
export const LOCAL_PUSH_TOKEN = "local-preview-only-push-token-0000";
const dir = path.resolve(".next-cloud");
mkdirSync(dir, { recursive: true });

const child = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "dev", "-p", "3100"], {
  stdio: "inherit",
  env: {
    ...process.env,
    ALGOTRED_CLOUD: "1",
    ALGOTRED_SITE_PASSWORD: LOCAL_PASSWORD,
    ALGOTRED_PUSH_TOKEN: LOCAL_PUSH_TOKEN,
    ALGOTRED_SNAPSHOT_FILE: path.join(dir, "snapshot.json"),
    // Its own build folder: the usual site may be running from .next at the same time.
    ALGOTRED_DIST_DIR: ".next-cloud",
  },
});
child.on("exit", (code) => process.exit(code ?? 0));
