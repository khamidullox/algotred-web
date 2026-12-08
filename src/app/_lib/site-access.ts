// Who may open what when the site runs online (TZ 17.55). Pure functions with
// Web APIs only: the proxy calls them before any page is rendered.
//
// At home (`cloud` false) nothing is asked. Online everything is behind one
// password, sent the way browsers do it themselves (HTTP Basic), and only the
// pages that work without the computer's files are served. Without a password
// set on the server nothing is served at all.

export type Access =
  | { readonly kind: "pass" }
  | { readonly kind: "deny"; readonly status: 401 | 404 | 503; readonly message: string };

/**
 * The pages that work online: they read what the computer sends, not files.
 * "Chart" and "Reports" since TZ 17.60, with the candles route of the chart,
 * and its news since TZ 17.61.
 */
const ONLINE_PAGES: readonly string[] = ["/", "/signals", "/chart", "/reports", "/api/data/bars", "/api/news"];
const ONLINE_REPORT = /^\/reports\/(dev|test|holdout)\/[\w-]+$/;
/** The route the computer pushes the snapshot to; it checks its own token. */
export const SNAPSHOT_ROUTE = "/api/snapshot";
/** The route the computer pushes the candles and the reports to; it checks its own token. */
export const UPLOAD_ROUTE = "/api/cloud-upload";

/** Compares two strings without stopping at the first difference. */
function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    diff |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return diff === 0;
}

/** The password of an `Authorization: Basic` header, or null when it is not one. Any user name goes. */
function basicPassword(header: string | null): string | null {
  if (header === null || !/^Basic /i.test(header)) return null;
  let text: string;
  try {
    const binary = atob(header.slice(6).trim());
    text = new TextDecoder().decode(Uint8Array.from(binary, (letter) => letter.charCodeAt(0)));
  } catch {
    return null;
  }
  const colon = text.indexOf(":");
  return colon < 0 ? null : text.slice(colon + 1);
}

export function accessFor(input: {
  readonly cloud: boolean;
  readonly pathname: string;
  readonly authorization: string | null;
  /** The site password set on the server; undefined or empty when it is not set. */
  readonly password: string | undefined;
}): Access {
  if (!input.cloud) return { kind: "pass" };
  if (input.pathname === SNAPSHOT_ROUTE || input.pathname === UPLOAD_ROUTE) return { kind: "pass" };
  const expected = input.password ?? "";
  if (expected === "") return { kind: "deny", status: 503, message: "Сайт ещё не настроен: на сервере не задан пароль." };
  const given = basicPassword(input.authorization);
  if (given === null || !sameText(given, expected)) return { kind: "deny", status: 401, message: "Нужен пароль." };
  if (!ONLINE_PAGES.includes(input.pathname) && !ONLINE_REPORT.test(input.pathname)) {
    return { kind: "deny", status: 404, message: "Этот раздел работает только на компьютере: ему нужны файлы данных." };
  }
  return { kind: "pass" };
}

/** True when the request carries the push token set on the server. A short or missing token never matches. */
export function pushAllowed(authorization: string | null, token: string | undefined): boolean {
  const expected = token ?? "";
  if (expected.length < 24) return false;
  if (authorization === null || !authorization.startsWith("Bearer ")) return false;
  return sameText(authorization.slice(7), expected);
}
