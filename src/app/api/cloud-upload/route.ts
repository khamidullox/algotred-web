// The computer sends the chart's candles and the saved reports here (TZ 17.60),
// packed with gzip. Online only, and only with the push token set on the server.
import { isCloud } from "../../_lib/cloud";
import { parseCloudCandles, parseCloudReports } from "../../_lib/cloud-data";
import { CANDLES_PATH, REPORTS_PATH, unpack, writeCloudFile } from "../../_lib/cloud-store";
import { pushAllowed } from "../../_lib/site-access";

export const dynamic = "force-dynamic";

/** Under the 4.5 MB a request to a Vercel function may carry. */
const UPLOAD_MAX_BYTES = 4_000_000;

const KINDS = {
  candles: { pathname: CANDLES_PATH, check: (text: string) => parseCloudCandles(text) !== null },
  reports: { pathname: REPORTS_PATH, check: (text: string) => parseCloudReports(text) !== null },
} as const;

function fail(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  if (!isCloud()) return fail(404, "Только для сайта в интернете.");
  if (!pushAllowed(request.headers.get("authorization"), process.env.ALGOTRED_PUSH_TOKEN)) return fail(401, "Нужен ключ отправки.");
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind !== "candles" && kind !== "reports") return fail(400, "kind должен быть candles или reports.");
  const packed = new Uint8Array(await request.arrayBuffer());
  if (packed.length > UPLOAD_MAX_BYTES) return fail(413, "Слишком большой файл.");
  const text = unpack(packed);
  if (text === null || !KINDS[kind].check(text)) return fail(400, "Это не те данные, что ждёт сайт.");
  await writeCloudFile(KINDS[kind].pathname, packed);
  return Response.json({ ok: true, bytes: packed.length }, { headers: { "cache-control": "no-store" } });
}
