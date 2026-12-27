import { NextResponse, type NextRequest } from "next/server";

/** This app can post to your accounts, so only pages it served itself, on this computer, may talk to it. */
export function middleware(req: NextRequest) {
  const host = req.headers.get("host") ?? "";
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return new NextResponse("Open this app at localhost.", { status: 403 });
  const origin = req.headers.get("origin");
  if (req.method !== "GET" && req.method !== "HEAD" && (!origin || new URL(origin).host !== host)) return new NextResponse("Blocked.", { status: 403 });
  return NextResponse.next();
}
export const config = { matcher: "/((?!_next/).*)" };
