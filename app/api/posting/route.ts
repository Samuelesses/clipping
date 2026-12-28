import { reply } from "@/lib/http";
import { postNext, refreshStats, stopPosts } from "@/lib/publisher";
import { confirmLogin, openLogin as openYoutube } from "@/lib/studio";
import { openLogin } from "@/lib/tiktok";

export const POST = (req: Request) => reply(async () => {
  const { action } = (await req.json()) as { action: string };
  if (action === "post-now") await postNext("now");
  else if (action === "refresh") await refreshStats(true);
  else if (action === "tiktok-login") await openLogin();
  else if (action === "youtube-login") await openYoutube();
  else if (action === "youtube-check") await confirmLogin();
  else if (action === "stop") await stopPosts();
  else throw new Error("Unknown action.");
});
