import { existsSync } from "fs";
import fs from "fs/promises";
import { kick, recover } from "./pipeline";
import { clipFile, posterFile, remove, get, getPosting, getSecrets, getSettings, list, newId, put, update, updatePosting, withLock, type PostingState } from "./store";
import { post } from "./tiktok";
import type { Batch, Clip, Settings, Stat } from "./types";
import { publicStats, uploadInWindow } from "./studio";
import { writeVersions } from "./versions";
import { stats, upload, UploadError } from "./youtube";

const HOUR = 3_600_000, DAY = 24 * HOUR;

/** How many uploads are allowed today. A new channel starts at 10 a day and adds 5 each day. */
export function allowance(s: Settings, p: PostingState, now: number): number {
  const ramp = s.rampUp ? 10 + 5 * Math.max(0, Math.floor((now - (p.rampStart || now)) / DAY)) : 100;
  return Math.max(1, Math.min(s.perDay, ramp, p.ceiling, 100));
}

export function postingHours(s: Settings): number {
  return s.postTo > s.postFrom ? s.postTo - s.postFrom : 24 - s.postFrom + s.postTo;
}

/** When the next upload may go out, or a reason why none can. */
export function nextSlot(s: Settings, p: PostingState, posted: number[], now: number): number {
  const limit = allowance(s, p, now);
  let at = Math.max(now, p.pausedUntil, p.lastUploadAt + (postingHours(s) * HOUR) / limit);
  const recent = posted.filter((t) => t > now - DAY).sort((a, b) => a - b);
  if (recent.length >= limit) at = Math.max(at, recent[recent.length - limit] + DAY);
  const d = new Date(at), h = d.getHours();
  const open = s.postTo > s.postFrom ? h >= s.postFrom && h < s.postTo : h >= s.postFrom || h < s.postTo;
  if (!open) {
    if (h >= s.postFrom) d.setDate(d.getDate() + 1);
    d.setHours(s.postFrom, 0, 0, 0);
  }
  return d.getTime();
}

/** Views, lifted or lowered by how much of the clip people watched compared with the batch's average. */
export function resultScore(stat: Stat, postedAt: number, compareHours: number, averageWatched: number | null): number {
  const age = Math.max(1, (stat.at - postedAt) / HOUR);
  const views = stat.views * Math.min(1, compareHours / age); // only matters if the app was closed at the right moment
  const watched = stat.watched && averageWatched ? Math.max(0.6, Math.min(1.6, stat.watched / averageWatched)) : 1;
  return views * watched;
}

export function pickWinner(clips: Clip[], compareHours: number): Clip | null {
  const done = clips.filter((c) => c.youtube?.result);
  // Watch time only counts when every clip has it, otherwise late data would skew the result.
  const watched = done.map((c) => c.youtube!.result!.watched);
  const average = done.length && watched.every((w) => w) ? watched.reduce<number>((a, b) => a + b!, 0) / watched.length : null;
  let best: Clip | null = null, top = -1;
  for (const c of done) {
    const score = resultScore(c.youtube!.result!, c.youtube!.postedAt!, compareHours, average);
    if (score > top) { top = score; best = c; }
  }
  return top > 0 ? best : null;
}

/**
 * Uploads one clip. "auto" waits for its slot, "now" ignores the schedule, and "rush" only
 * takes clips someone asked to upload by hand. Returns whether something went up.
 */
export async function postNext(mode: "auto" | "now" | "rush" = "auto"): Promise<boolean> {
  return withLock("youtube-upload", async () => {
    const [s, p, secrets] = await Promise.all([getSettings(), getPosting(), getSecrets()]);
    if (!(secrets.youtube || secrets.youtubeWindow) || (mode === "auto" && !s.autoPost)) return false;
    if (mode === "rush" && p.pausedUntil > Date.now()) return false; // YouTube said wait
    const clips = await list("clips");
    const posted = clips.flatMap((c) => (c.youtube?.postedAt ? [c.youtube.postedAt] : []));
    if (mode === "auto" && nextSlot(s, p, posted, Date.now()) > Date.now()) return false;
    const waiting = clips.filter((c) => c.decision === "approved" && c.status === "ready" && !c.youtube && (mode !== "rush" || c.rush) && existsSync(clipFile(c.id)));
    if (!waiting.length) return false;
    // Best first, but not the same stream twice in a row when there is a choice.
    const lastPosted = clips.filter((c) => c.youtube?.postedAt).sort((a, b) => b.youtube!.postedAt! - a.youtube!.postedAt!)[0];
    waiting.sort((a, b) => b.score - a.score);
    const clip = waiting.find((c) => c.projectId !== lastPosted?.projectId) ?? waiting[0];

    await update("clips", clip.id, (c) => { c.youtube = { state: "uploading" }; });
    try {
      const videoId = await (secrets.youtube ? upload : uploadInWindow)(clip, clipFile(clip.id));
      const now = Date.now();
      await update("clips", clip.id, (c) => { c.youtube = { state: "posted", videoId, postedAt: now }; });
      await updatePosting((x) => { x.lastUploadAt = now; x.rampStart ||= now; x.pauseReason = ""; x.pausedUntil = 0; });
      await addToBatch(clip.id, s.batchSize);
      return true;
    } catch (err) {
      const kind = err instanceof UploadError ? err.kind : "unknown";
      const message = (err as Error).message;
      if (kind === "channel-limit" || kind === "quota" || kind === "login") {
        await update("clips", clip.id, (c) => { delete c.youtube; });
        const today = posted.filter((t) => t > Date.now() - DAY).length;
        await updatePosting((x) => {
          x.pauseReason = message;
          x.pausedUntil = Date.now() + (kind === "login" ? HOUR : kind === "quota" ? 12 * HOUR : DAY);
          if (kind === "channel-limit" && today > 0) x.ceiling = today; // what this channel really allows
        });
      } else {
        // The connection may have dropped after YouTube had the whole file, so don't retry blindly.
        await update("clips", clip.id, (c) => { c.youtube = { state: "failed", error: kind === "clip" ? message : `${message} Check your channel before retrying, in case it went up.` }; });
        await updatePosting((x) => { x.lastUploadAt = Date.now(); });
      }
      if (mode === "now") throw err;
      return false;
    }
  });
}

/**
 * Queues a clip to go up several times, straight away. Every upload gets its own title,
 * description and hashtags, so each one is a real test of what makes people watch.
 */
export async function uploadTimes(id: string, times: number): Promise<void> {
  const secrets = await getSecrets();
  if (!secrets.youtube && !secrets.youtubeWindow) throw new Error("Connect YouTube in Settings first.");
  await withLock(`versions/${id}`, async () => {
    const clip = await get("clips", id);
    if (!clip || clip.status !== "ready" || !existsSync(clipFile(id))) throw new Error("That clip isn't ready to upload.");
    const family = (await list("clips")).filter((c) => c.id === id || c.copyOf === id);
    const first = !clip.youtube && !clip.rush;
    const copies = first ? times - 1 : times;
    // Written before anything is queued, so a problem here never leaves half the uploads behind.
    const versions = copies ? await writeVersions(clip, copies, family.map((c) => ({ title: c.title, description: c.description, views: c.youtube?.latest?.views ?? null }))) : [];
    if (first) await update("clips", id, (c) => { c.decision = "approved"; c.rush = true; });
    for (const [i, v] of versions.entries()) {
      const copy: Clip = { ...clip, ...v, id: newId(), copyOf: id, decision: "approved", rush: true, createdAt: Date.now() + i };
      delete copy.youtube;
      delete copy.tiktokTest;
      for (const [from, to] of [[clipFile(id), clipFile(copy.id)], [posterFile(id), posterFile(copy.id)]]) await fs.link(from, to).catch(() => fs.copyFile(from, to));
      await put("clips", copy);
    }
  });
}

export async function runRush(): Promise<void> {
  while (await postNext("rush"));
}

/** Drops any repeat uploads that haven't started. */
export async function stopRush(): Promise<void> {
  await withLock("youtube-upload", async () => {
    for (const c of await list("clips")) {
      if (!c.rush || c.youtube) continue;
      if (c.copyOf) {
        await remove("clips", c.id);
        await Promise.all([clipFile(c.id), posterFile(c.id)].map((f) => fs.rm(f, { force: true })));
      } else await update("clips", c.id, (x) => { x.rush = false; });
    }
  });
}

/** Fills in TikTok's upload page with any clip and stops before posting. */
export async function testTiktok(id: string): Promise<void> {
  await update("clips", id, (c) => { c.tiktokTest = { state: "running", message: "Filling in TikTok's upload page. This can take a few minutes." }; });
  await withLock("tiktok", async () => {
    const clip = await get("clips", id);
    if (!clip) return;
    const { state, message } = await post(clip, clipFile(id), false);
    await update("clips", id, (c) => { c.tiktokTest = { state: state === "failed" ? "failed" : "needs-you", message }; });
  });
}

async function addToBatch(clipId: string, size: number) {
  const all = await list("batches");
  const open = all.find((b) => !b.closed);
  if (open) await update("batches", open.id, (b) => { b.clipIds.push(clipId); b.closed = b.clipIds.length >= size; });
  else await put("batches", { id: newId(), number: all.length + 1, createdAt: Date.now(), clipIds: [clipId], closed: size <= 1 });
}

export async function refreshStats(force = false): Promise<void> {
  const [s, p, secrets] = await Promise.all([getSettings(), getPosting(), getSecrets()]);
  if (!(secrets.youtube || secrets.youtubeWindow) || (!force && Date.now() - p.statsAt < HOUR / 2)) return;
  const clips = (await list("clips")).filter((c) => {
    const y = c.youtube;
    if (!y?.videoId || (y.result && Date.now() - y.postedAt! >= 14 * DAY)) return false;
    if (secrets.youtube || force) return true;
    // Without the API each clip is its own request, so check less often until its result is due.
    const due = !y.result && Date.now() - y.postedAt! >= s.compareHours * HOUR;
    return due || Date.now() - (y.latest?.at ?? 0) >= (y.result ? 24 : 4) * HOUR;
  });
  await updatePosting((x) => { x.statsAt = Date.now(); });
  if (!clips.length) return;
  const found = await (secrets.youtube ? stats : publicStats)(clips.map((c) => c.youtube!.videoId!));
  const at = Date.now();
  for (const c of clips) {
    const v = found.get(c.youtube!.videoId!);
    if (!v) continue;
    await update("clips", c.id, (x) => {
      const y = x.youtube!;
      y.latest = { at, ...v };
      if (!y.result && at - y.postedAt! >= s.compareHours * HOUR) y.result = { at, ...v, score: resultScore({ at, ...v }, y.postedAt!, s.compareHours, null) };
    });
  }
}

export async function decideWinners(): Promise<void> {
  const s = await getSettings();
  const clips = new Map((await list("clips")).map((c) => [c.id, c]));
  for (const b of await list("batches")) {
    if (!b.closed || b.winnerId) continue;
    const members = b.clipIds.flatMap((id) => clips.get(id) ?? []);
    // A clip removed from YouTube never gets a result, so stop waiting for it after a couple of extra days.
    const waiting = members.some((c) => !c.youtube?.result && Date.now() - (c.youtube?.postedAt ?? 0) < (s.compareHours + 48) * HOUR);
    if (waiting) continue;
    const winner = pickWinner(members, s.compareHours);
    if (winner) await update("batches", b.id, (x) => { x.winnerId = winner.id; x.tiktok = { state: "waiting" }; });
  }
}

export async function postWinner(batchId: string, pressPost: boolean): Promise<void> {
  await withLock("tiktok", async () => {
    const batch = await get("batches", batchId);
    if (!batch?.winnerId || batch.tiktok?.state === "posted") return;
    const clip = await get("clips", batch.winnerId);
    if (!clip) return;
    const save = (t: Batch["tiktok"]) => update("batches", batchId, (b) => { b.tiktok = t; });
    await save({ state: "posting" });
    await updatePosting((x) => { x.lastTiktokAt = Date.now(); });
    const result = await post(clip, clipFile(clip.id), pressPost);
    await save({ ...result, at: Date.now() });
  });
}

async function tick() {
  await runRush();
  await postNext();
  await refreshStats();
  await decideWinners();
  const [s, p] = await Promise.all([getSettings(), getPosting()]);
  // One TikTok a day at most, even if several batches finish together.
  if (Date.now() - p.lastTiktokAt < DAY) return;
  const ready = (await list("batches")).filter((b) => b.tiktok?.state === "waiting").pop();
  if (ready && s.tiktokAuto) await postWinner(ready.id, true);
}

const shared = globalThis as typeof globalThis & { __clippingWorker?: boolean };

/** Runs for as long as the app is open. */
export async function startWorker() {
  if (shared.__clippingWorker) return;
  shared.__clippingWorker = true;
  await recover();
  for (const c of await list("clips")) if (c.youtube?.state === "uploading") {
    await update("clips", c.id, (x) => { x.youtube = { state: "failed", error: "The app closed during this upload. Check your channel before retrying, in case it went up." }; });
  }
  for (const c of await list("clips")) if (c.tiktokTest?.state === "running") {
    await update("clips", c.id, (x) => { x.tiktokTest = { state: "failed", message: "The app closed during the test. Try it again." }; });
  }
  for (const b of await list("batches")) if (b.tiktok?.state === "posting") {
    await update("batches", b.id, (x) => { x.tiktok = { state: "needs-you", message: "The app closed while posting. Check TikTok before trying again." }; });
  }
  void kick();
  let running = false;
  const loop = async () => {
    if (running) return;
    running = true;
    try { await tick(); } catch (err) { console.error("[clipping]", (err as Error).message); } finally { running = false; }
  };
  setInterval(loop, Number(process.env.CLIPPING_TICK_MS) || 60_000);
  void loop();
}
