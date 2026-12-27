import { NextResponse } from "next/server";

/** Wraps a handler so every error reaches the page as a sentence it can show. */
export async function reply(fn: () => Promise<unknown>) {
  try {
    return NextResponse.json((await fn()) ?? { ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || "Something went wrong." }, { status: 400 });
  }
}
export type Ctx<T = { id: string }> = { params: Promise<T> };
