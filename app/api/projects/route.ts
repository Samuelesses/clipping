import { z } from "zod";
import { reply } from "@/lib/http";
import { kick } from "@/lib/pipeline";
import { newId, put } from "@/lib/store";

const Body = z.object({
  target: z.number().int().min(1).max(50),
  deep: z.boolean().default(false),
  sources: z.array(z.object({
    url: z.string().url().refine((u) => {
      const { protocol, hostname } = new URL(u);
      return protocol === "https:" && /(^|\.)(twitch\.tv|youtube\.com|youtu\.be)$/.test(hostname);
    }, "Use a Twitch or YouTube link."),
    title: z.string().max(300).default(""), channel: z.string().max(100).default(""), thumbnail: z.string().url().optional(),
    duration: z.number().optional(), views: z.number().optional(), createdAt: z.string().optional(),
    twitchVideoId: z.string().regex(/^\d+$/).optional(), twitchUserId: z.string().regex(/^\d+$/).optional(),
  })).min(1).max(25),
});

export const POST = (req: Request) => reply(async () => {
  const parsed = Body.safeParse(await req.json());
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  const { sources, target, deep } = parsed.data;
  for (const [i, source] of sources.entries()) {
    await put("projects", { id: newId(), source, target, deep, status: "queued", stage: "Waiting", progress: null, log: [], createdAt: Date.now() + i });
  }
  void kick();
});
