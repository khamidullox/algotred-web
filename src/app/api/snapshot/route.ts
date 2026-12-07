// The computer sends the snapshot of the "Signals" page here (TZ 17.55).
// Online only, and only with the push token set on the server.
import { isCloud } from "../../_lib/cloud";
import { pushAllowed } from "../../_lib/site-access";
import { parseSnapshot, SNAPSHOT_MAX_BYTES } from "../../_lib/snapshot";
import { writeSnapshotText } from "../../_lib/snapshot-store";

export const dynamic = "force-dynamic";

function fail(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  if (!isCloud()) return fail(404, "Только для сайта в интернете.");
  if (!pushAllowed(request.headers.get("authorization"), process.env.ALGOTRED_PUSH_TOKEN)) return fail(401, "Нужен ключ отправки.");
  const text = await request.text();
  if (text.length > SNAPSHOT_MAX_BYTES) return fail(413, "Снимок слишком большой.");
  const snapshot = parseSnapshot(text);
  if (snapshot === null) return fail(400, "Это не снимок страницы сигналов.");
  await writeSnapshotText(text);
  return Response.json({ ok: true, pushedAt: snapshot.pushedAt }, { headers: { "cache-control": "no-store" } });
}
