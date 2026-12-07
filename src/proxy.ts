// Runs before every page (Next.js "proxy", the former middleware). At home it
// lets everything through. Online (TZ 17.55) it asks for the site password and
// serves only the pages that work without the computer's files.
import { NextResponse, type NextRequest } from "next/server";
import { accessFor } from "./app/_lib/site-access";

export function proxy(request: NextRequest): NextResponse {
  const access = accessFor({
    cloud: process.env.VERCEL === "1" || process.env.ALGOTRED_CLOUD === "1",
    pathname: request.nextUrl.pathname,
    authorization: request.headers.get("authorization"),
    password: process.env.ALGOTRED_SITE_PASSWORD,
  });
  if (access.kind === "pass") return NextResponse.next();
  const headers: Record<string, string> = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };
  if (access.status === 401) headers["www-authenticate"] = 'Basic realm="Algotred", charset="UTF-8"';
  return new NextResponse(access.message, { status: access.status, headers });
}

export const config = {
  // Everything but the app's own static files, which hold no data.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
