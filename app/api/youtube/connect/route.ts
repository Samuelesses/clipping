import { NextResponse } from "next/server";
import { startLogin } from "@/lib/youtube";

export async function GET(req: Request) {
  const origin = `http://${req.headers.get("host")}`;
  try {
    return NextResponse.redirect(await startLogin(origin));
  } catch (err) {
    return NextResponse.redirect(`${origin}/?view=settings&error=${encodeURIComponent((err as Error).message)}`);
  }
}
