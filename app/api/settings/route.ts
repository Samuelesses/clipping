import { z } from "zod";
import { checkKey } from "@/lib/ai";
import { reply } from "@/lib/http";
import { clearOpenAIKey, saveOpenAIKey } from "@/lib/openaiKey";
import { getSettings, saveSettings, updatePosting, updateSecrets } from "@/lib/store";
import { forgetLogin } from "@/lib/studio";
import { checkTwitch } from "@/lib/twitch";
import { parseClientFile } from "@/lib/youtube";

const Prefs = z.object({
  minScore: z.number().int().min(0).max(95), autoApprove: z.boolean(), autoPost: z.boolean(), perDay: z.number().int().min(1).max(100), rampUp: z.boolean(),
  postFrom: z.number().int().min(0).max(23), postTo: z.number().int().min(1).max(24), batchSize: z.number().int().min(2).max(100),
  compareHours: z.number().int().min(12).max(168), tiktokAuto: z.boolean(), accent: z.string().regex(/^#[0-9a-fA-F]{6}$/), showCredit: z.boolean(),
}).partial();

export const POST = (req: Request) => reply(async () => {
  const b = (await req.json()) as { prefs?: unknown; openai?: string; twitch?: { clientId: string; clientSecret: string }; youtubeFile?: string; disconnect?: string };
  if (b.prefs) {
    const p = Prefs.safeParse(b.prefs);
    if (!p.success) throw new Error("One of those settings is out of range.");
    await saveSettings({ ...(await getSettings()), ...p.data });
    // Raising the daily number means trying past a limit found earlier.
    if (p.data.perDay) await updatePosting((x) => { x.ceiling = 100; });
  }
  if (b.openai !== undefined) {
    const key = b.openai.trim().replace(/^["']|["']$/g, "");
    if (!/^sk-\S{20,}$/.test(key)) throw new Error("That doesn't look like a full OpenAI key. It starts with sk-.");
    await checkKey(key);
    await saveOpenAIKey(key);
  }
  if (b.twitch) {
    const clientId = b.twitch.clientId.trim(), clientSecret = b.twitch.clientSecret.trim();
    await checkTwitch(clientId, clientSecret);
    await updateSecrets((s) => { s.twitch = { clientId, clientSecret }; });
  }
  if (b.youtubeFile) {
    const client = parseClientFile(b.youtubeFile);
    await updateSecrets((s) => { s.youtubeClient = client; delete s.youtube; });
  }
  if (b.disconnect === "openai") await clearOpenAIKey();
  if (b.disconnect === "twitch") await updateSecrets((s) => { delete s.twitch; });
  if (b.disconnect === "youtube") {
    await updateSecrets((s) => { delete s.youtube; });
    await forgetLogin();
  }
});
