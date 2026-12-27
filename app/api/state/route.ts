import { reply } from "@/lib/http";
import { keyHint } from "@/lib/openaiKey";
import { allowance, nextSlot } from "@/lib/publisher";
import { getPosting, getSecrets, getSettings, list } from "@/lib/store";
import { localWhisper } from "@/lib/transcribe";

export const dynamic = "force-dynamic";

export const GET = () => reply(async () => {
  const [projects, clips, batches, settings, posting, secrets, openai, whisper] = await Promise.all([
    list("projects"), list("clips"), list("batches"), getSettings(), getPosting(), getSecrets(), keyHint(), localWhisper(),
  ]);
  const now = Date.now();
  const posted = clips.flatMap((c) => (c.youtube?.postedAt ? [c.youtube.postedAt] : []));
  return {
    projects, batches, settings,
    clips: clips.map(({ plan, sectionFile: _s, ...c }) => ({ ...c, plan: { start: plan.start, end: plan.end, layout: plan.layout, cuts: plan.cuts, hasCam: Boolean(plan.facecam) } })),
    connected: { openai: Boolean(openai), openaiHint: openai, whisper: Boolean(whisper), twitch: Boolean(secrets.twitch), youtubeClient: Boolean(secrets.youtubeClient), youtube: secrets.youtube?.channel ?? secrets.youtubeWindow?.channel ?? null },
    posting: { allowance: allowance(settings, posting, now), today: posted.filter((t) => t > now - 86_400_000).length, next: nextSlot(settings, posting, posted, now), paused: posting.pausedUntil > now ? posting.pauseReason : "" },
  };
});
