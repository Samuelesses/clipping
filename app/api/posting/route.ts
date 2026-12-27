import { reply } from "@/lib/http";
import { postNext, refreshStats, stopRush } from "@/lib/publisher";
import { openLogin } from "@/lib/tiktok";

export const POST = (req: Request) => reply(async () => {
  const { action } = (await req.json()) as { action: string };
  if (action === "post-now") await postNext("now");
  else if (action === "refresh") await refreshStats(true);
  else if (action === "tiktok-login") await openLogin();
  else if (action === "stop") await stopRush();
  else throw new Error("Unknown action.");
});
