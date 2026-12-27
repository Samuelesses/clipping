import { NextResponse } from "next/server";
import { finishLogin } from "@/lib/youtube";

export async function GET(req: Request) {
  const origin = `http://${req.headers.get("host")}`;
  const q = new URL(req.url).searchParams;
  let error = "";
  try {
    if (q.get("error")) throw new Error("YouTube wasn't connected, because the login was cancelled.");
    await finishLogin(q.get("code") ?? "", q.get("state") ?? "");
  } catch (err) {
    error = `&error=${encodeURIComponent((err as Error).message)}`;
  }
  return NextResponse.redirect(`${origin}/?view=settings${error}`);
}
