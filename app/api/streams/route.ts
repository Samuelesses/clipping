import { reply } from "@/lib/http";
import { browse, NotConnected } from "@/lib/twitch";

export const GET = (req: Request) => reply(async () => {
  const q = new URL(req.url).searchParams;
  try {
    return { streams: await browse((q.get("q") ?? "").trim().replace(/^@/, "").slice(0, 60), (q.get("language") ?? "en").slice(0, 5)) };
  } catch (err) {
    if (err instanceof NotConnected) return { connect: true, streams: [] };
    throw err;
  }
});
