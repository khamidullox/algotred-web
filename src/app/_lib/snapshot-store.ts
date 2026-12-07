// Where the online site keeps the snapshot the computer sends (TZ 17.55): one
// private file in the project's Vercel Blob store. With ALGOTRED_SNAPSHOT_FILE
// set it is a local file instead, for trying the online mode at home and for
// the tests. Server-side only.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const PATHNAME = "signals/snapshot.json";

export async function writeSnapshotText(text: string): Promise<void> {
  const file = process.env.ALGOTRED_SNAPSHOT_FILE;
  if (file !== undefined && file !== "") {
    mkdirSync(path.dirname(file), { recursive: true });
    // Written under another name and moved into place: a reader never sees half a file.
    writeFileSync(`${file}.tmp`, text);
    renameSync(`${file}.tmp`, file);
    return;
  }
  const { put } = await import("@vercel/blob");
  // One minute is the shortest the storage lets a copy live: a page opened twice within it costs one read, not two.
  await put(PATHNAME, text, { access: "private", allowOverwrite: true, addRandomSuffix: false, contentType: "application/json", cacheControlMaxAge: 60 });
}

/** The stored text, or null when nothing has been sent yet. */
export async function readSnapshotText(): Promise<string | null> {
  const file = process.env.ALGOTRED_SNAPSHOT_FILE;
  if (file !== undefined && file !== "") {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  }
  const { get } = await import("@vercel/blob");
  // The copy may be a minute old; the page shows the snapshot's own time, so nothing is hidden by that.
  const result = await get(PATHNAME, { access: "private" });
  if (result === null || result.statusCode !== 200) return null;
  return await new Response(result.stream).text();
}
