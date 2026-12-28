import fs from "fs/promises";
import path from "path";
import { checkKey } from "./ai";
import { lineUp } from "./copies";
import { fetchCaptions } from "./captions";
import { alreadyClipped, fromReactions, fromViewerClips, overlap, regionsFor, scout, type Candidate } from "./detect";
import { editClip } from "./editor";
import { probe } from "./media";
import { renderClip } from "./render";
import { FatalError } from "./retry";
import { buildSignals, downsample, levels, type Signals } from "./signals";
import { clipFile, get, getSettings, list, newId, posterFile, projectDir, put, readJson, remove, update, writeJson } from "./store";
import { ensureModel, localWhisper, transcribe } from "./transcribe";
import { lookUpVideo, viewerClips } from "./twitch";
import type { Clip, Line, Marker, Project, Range } from "./types";
import { checkTools, downloadAudio, downloadSection, getInfo, type Info } from "./ytdlp";

const shared = globalThis as typeof globalThis & { __clippingBusy?: boolean; __clippingRenders?: Set<string> };

const PAD = 12;

/** Starts the next waiting stream, if nothing is running. Safe to call at any time. */
export async function kick() {
  if (shared.__clippingBusy) return;
  shared.__clippingBusy = true;
  try {
    for (;;) {
      const next = (await list("projects")).filter((p) => p.status === "queued").pop();
      if (!next) break;
      await work(next.id);
    }
  } finally {
    shared.__clippingBusy = false;
  }
}

/** Anything that was mid-way when the app closed goes back in line and picks up from its saved steps. */
export async function recover() {
  for (const p of await list("projects")) if (p.status === "running") await update("projects", p.id, (x) => { x.status = "queued"; x.stage = "Waiting"; });
  for (const c of await list("clips")) if (c.status === "rendering") await update("clips", c.id, (x) => { x.status = "failed"; x.error = "The app closed while this was rendering. Render it again."; });
}

const timestamp = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** What has actually worked on this channel so far, fed back to the model once there is enough of it. */
async function lessons(): Promise<string> {
  const done = (await list("clips")).filter((c) => c.youtube?.result && !c.copyOf).sort((a, b) => b.youtube!.result!.score - a.youtube!.result!.score);
  if (done.length < 10) return "";
  const line = (c: Clip) => `- ${c.youtube!.result!.views} views${c.youtube!.result!.watched ? `, ${Math.round(c.youtube!.result!.watched)}% watched` : ""}: "${c.hook}" (${c.reason})`;
  return `\n\nResults from this channel's own posts. Learn from the pattern, don't copy the wording.\nBest:\n${done.slice(0, 6).map(line).join("\n")}\nWorst:\n${done.slice(-6).map(line).join("\n")}`;
}

async function work(id: string) {
  const dir = projectDir(id);
  const say = (message: string) => update("projects", id, (p) => { p.log = [...p.log, message].slice(-80); });
  let lastTick = 0;
  const stage = (name: string) => { lastTick = 0; return update("projects", id, (p) => { p.stage = name; p.progress = null; }); };
  const tick = (f: number) => {
    if (Date.now() - lastTick < 700 && f < 1) return;
    lastTick = Date.now();
    void update("projects", id, (p) => { if (p.status === "running") p.progress = Math.max(0, Math.min(1, f)); }).catch(() => {});
  };
  const saved = async <T>(name: string, make: () => Promise<T>): Promise<T> => {
    const file = path.join(dir, `${name}.json`);
    const old = await readJson<T>(file);
    if (old !== null) return old;
    const value = await make();
    await writeJson(file, value);
    return value;
  };

  try {
    const started = await update("projects", id, (p) => { p.status = "running"; p.error = undefined; });
    if (!started) return;
    const project = started;
    await fs.mkdir(dir, { recursive: true });
    await stage("Checking the stream");
    await checkTools();
    await checkKey();
    const { url } = project.source;
    const info = await saved<Info>("info", () => getInfo(url));
    await update("projects", id, (p) => {
      p.source = { ...p.source, title: p.source.title || info.title, channel: p.source.channel || info.channel, thumbnail: p.source.thumbnail || info.thumbnail, duration: info.duration, views: p.source.views ?? info.views };
    });
    const channel = project.source.channel || info.channel;

    const markers = await saved<Marker[]>("markers", async () => {
      const videoId = project.source.twitchVideoId ?? url.match(/twitch\.tv\/videos\/(\d+)/)?.[1];
      if (!videoId) return [];
      await stage("Finding clips viewers already made");
      try {
        const v = await lookUpVideo(videoId);
        return v ? await viewerClips(videoId, v.userId, v.createdAt, info.duration) : [];
      } catch (err) {
        await say(`Couldn't read viewer clips (${(err as Error).message}) Using sound and speech only.`);
        return [];
      }
    });
    await say(markers.length ? `Viewers made ${markers.length} clips of this stream.` : info.heatmap.length ? "Using YouTube's most replayed graph." : "No viewer clips to go on.");

    const notes = await lessons();
    const popular = fromViewerClips(markers, info.duration);
    // Enough popular clips means the crowd has already found the moments, so skip listening to the whole stream.
    const quick = !project.deep && popular.length >= Math.min(project.target, 6);
    // Saved, because asking for more clips later has to carry on down this exact list.
    const candidates = await saved<Candidate[]>("moments", () => (quick ? fromCrowd() : fromWholeStream()));
    await say(`Found ${candidates.length} possible moments${quick ? " from viewer clips" : ""}.`);
    if (!candidates.length) throw new Error("Nothing in this stream was strong enough to clip.");

    async function fromCrowd(): Promise<Candidate[]> {
      await update("projects", id, (p) => { p.heat = downsample(buildSignals([], markers, [], info.duration).heat, 240); p.viewerClips = markers.length; });
      return popular;
    }
    async function fromWholeStream(): Promise<Candidate[]> {
      const signals = await saved<Signals>("signals", async () => {
        await stage("Downloading the sound");
        const audio = await downloadAudio(url, dir, tick);
        await stage("Listening for reactions");
        return buildSignals(await levels(audio), markers, info.heatmap, info.duration);
      });
      await update("projects", id, (p) => { p.heat = downsample(signals.heat, 240); p.viewerClips = markers.length; });

      // Only a transcript that already exists is used here. Never transcribe a whole stream.
      await stage("Looking for an existing transcript");
      const lines = await saved<Line[]>("transcript", async () => (await fetchCaptions(url, dir)) ?? []);
      if (!lines.length) {
        await say("This stream has no transcript, so going by its biggest reactions.");
        return fromReactions(signals.heat, 80);
      }
      await say("Using the stream's existing transcript.");
      await stage("Finding the best moments");
      return saved<Candidate[]>("candidates", () => scout(info.title, channel, regionsFor(info.duration), lines, signals, markers, notes, tick));
    }

    const settings = await getSettings();
    const seen = new Set((await readJson<number[]>(path.join(dir, "seen.json"))) ?? []);
    const mine = async () => (await list("clips")).filter((c) => c.projectId === id && !c.copyOf);
    const rangeOf = (c: Clip): Range => ({ start: c.sourceStart, end: c.sourceStart + c.plan.end - c.plan.start });
    let made = (await list("clips")).filter((c) => c.projectId === id && c.status === "ready" && !c.copyOf).length;
    if (await localWhisper()) {
      await stage("Getting the speech model (first time only)");
      await ensureModel(tick);
    }
    await stage("Editing clips");
    let failures = 0;
    const had = made;
    let tried = 0, target = project.target;
    const markSeen = (i: number) => { seen.add(i); return writeJson(path.join(dir, "seen.json"), [...seen]); };
    for (let i = 0; i < candidates.length; i++) {
      const now = await get("projects", id); // read again each time, because more clips can be asked for while it runs
      if (!now) return; // deleted
      // Look a little past what's wanted, but never scrape the barrel to fill it.
      target = now.target;
      if (made >= target || tried >= (target - had) * 2 + 3) break;
      if (seen.has(i)) continue;
      if (alreadyClipped(candidates[i], (await mine()).map(rangeOf))) { await markSeen(i); continue; }
      tried++;
      const c = candidates[i];
      const label = timestamp(c.start);
      // Says which moment and which step, so a slow one never looks stuck.
      const step = (doing: string) => update("projects", id, (x) => { x.stage = `Clip ${made + 1} of ${x.target}, trying moment ${i + 1}: ${doing}`; x.progress = made / x.target; });
      try {
        const from = Math.max(0, c.start - PAD), to = Math.min(info.duration, c.end + PAD);
        const section = path.join(dir, `section-${i}.mp4`);
        await step("downloading");
        await downloadSection(url, from, to, section);
        const p = await probe(section);
        // Just this section, about a minute, for the captions and the edit.
        await step("listening");
        const words = p.audio ? await transcribe(section, { start: 0, end: p.duration }, dir) : [];
        await step("planning the edit");
        const edit = await editClip({
          section, duration: p.duration, words, what: c.what, from: Math.min(c.start - from, p.duration - 1), to: Math.min(c.end - from, p.duration),
          title: info.title, channel, lessons: notes, scratch: dir, credit: settings.showCredit ? channel : "",
        });
        const range = { start: from + edit.plan.start, end: from + edit.plan.end };
        if ((await mine()).some((x) => overlap(range, rangeOf(x)) > 0.3)) {
          await say(`Skipped ${label}: already in another clip.`);
          await fs.rm(section, { force: true });
        } else if (!edit.usable || edit.score < settings.minScore) {
          await say(`Skipped ${label}: ${edit.usable ? `scored ${edit.score}, needs ${settings.minScore}` : edit.problem}`);
          await fs.rm(section, { force: true });
        } else {
          const clip: Clip = {
            id: newId(), projectId: id, status: "rendering", decision: settings.autoApprove ? "approved" : "pending", sourceStart: from + edit.plan.start,
            hook: edit.hook, title: edit.title, description: edit.description, hashtags: edit.hashtags, reason: edit.summary || c.what,
            scores: edit.scores, score: edit.score, duration: 0, plan: edit.plan, sectionFile: section, version: 1, createdAt: Date.now(),
          };
          await put("clips", clip);
          await step("rendering");
          await render(clip.id);
          const after = await get("clips", clip.id);
          if (after?.status === "ready") {
            made++;
            const post = (await get("projects", id))?.post; // read again, in case it was called off
            if (post) {
              if (post.times > 1) await step("writing titles");
              await lineUp(clip.id, post.times, post.mode).catch(async (err) => {
                if (err instanceof FatalError) throw err;
                await say(`${(err as Error).message} Posting ${label} once.`);
                await lineUp(clip.id, 1, post.mode);
              });
            }
          }
          else if (after) throw new Error(after.error);
        }
        await markSeen(i);
        failures = 0;
      } catch (err) {
        if (err instanceof FatalError) throw err;
        await say(`Problem at ${label}: ${(err as Error).message}`);
        if (++failures >= 3) throw err;
      }
    }
    await update("projects", id, (p) => {
      p.progress = null;
      p.status = "done";
      if (p.target > target) { p.status = "queued"; p.stage = "Waiting"; return; } // more were asked for just as this finished
      p.left = candidates.length - seen.size;
      p.stage = made ? `${made} clip${made === 1 ? "" : "s"} made` : "Nothing scored high enough";
    });
    for (const f of await fs.readdir(dir)) if (f.startsWith("audio")) await fs.rm(path.join(dir, f), { force: true });
  } catch (err) {
    await update("projects", id, (p) => { p.status = "error"; p.error = (err as Error).message; p.progress = null; });
  }
}

/** Renders a clip from its saved plan. Used the first time and whenever it is edited. */
export async function render(id: string): Promise<void> {
  const busy = (shared.__clippingRenders ??= new Set());
  if (busy.has(id)) return;
  busy.add(id);
  try {
    const clip = await update("clips", id, (c) => { c.status = "rendering"; c.error = undefined; });
    if (!clip) return;
    const { accent } = await getSettings();
    const duration = await renderClip(clip.sectionFile, clip.plan, clip.hook, accent, clipFile(id), posterFile(id));
    await update("clips", id, (c) => { c.status = "ready"; c.duration = duration; c.version++; });
  } catch (err) {
    await update("clips", id, (c) => { c.status = "failed"; c.error = (err as Error).message; });
  } finally {
    busy.delete(id);
  }
}

export async function deleteProject(id: string) {
  const clips = (await list("clips")).filter((c) => c.projectId === id);
  await remove("projects", id);
  // Posted clips keep their record so the results still count towards picking a winner.
  for (const c of clips) {
    if (c.youtube) continue;
    await remove("clips", c.id);
    await Promise.all([clipFile(c.id), posterFile(c.id)].map((f) => fs.rm(f, { force: true })));
  }
  await fs.rm(projectDir(id), { recursive: true, force: true });
}
export type { Project };
