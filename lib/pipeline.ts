import fs from "fs/promises";
import path from "path";
import { fetchCaptions } from "./captions";
import { fromViewerClips, regionsFor, scout, type Candidate } from "./detect";
import { editClip } from "./editor";
import { probe } from "./media";
import { renderClip } from "./render";
import { buildSignals, downsample, hotWindows, levels, type Signals } from "./signals";
import { clipFile, get, getSettings, list, newId, posterFile, projectDir, put, readJson, remove, update, writeJson } from "./store";
import { ensureModel, localWhisper, transcribe, transcribeRegions } from "./transcribe";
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
  const done = (await list("clips")).filter((c) => c.youtube?.result).sort((a, b) => b.youtube!.result!.score - a.youtube!.result!.score);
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
    // Enough popular clips means the crowd has already found the moments, so skip reading the whole stream.
    const quick = !project.deep && popular.length >= Math.min(project.target, 6);
    const candidates = quick ? await fromCrowd() : await fromWholeStream();
    await say(`Found ${candidates.length} possible moments${quick ? " from viewer clips" : ""}.`);
    if (!candidates.length) throw new Error("Nothing in this stream was strong enough to clip.");

    async function fromCrowd(): Promise<Candidate[]> {
      await update("projects", id, (p) => { p.heat = downsample(buildSignals([], markers, [], info.duration).heat, 240); p.viewerClips = markers.length; });
      return popular;
    }
    async function fromWholeStream(): Promise<Candidate[]> {
      await stage("Downloading the sound");
      const audio = await downloadAudio(url, dir, tick);

      await stage("Listening for reactions");
      const signals = await saved<Signals>("signals", async () => buildSignals(await levels(audio), markers, info.heatmap, info.duration));
      await update("projects", id, (p) => { p.heat = downsample(signals.heat, 240); p.viewerClips = markers.length; });

      const speech = await saved<{ regions: Range[]; lines: Line[] }>("speech", async () => {
        if (await localWhisper()) {
          await stage("Getting the speech model (first time only)");
          await ensureModel(tick);
          const regions = regionsFor(info.duration);
          await stage("Transcribing the whole stream");
          // Split without overlap so nothing is transcribed twice.
          const parts: Range[] = [];
          for (let s = 0; s < info.duration; s += 600) parts.push({ start: s, end: Math.min(info.duration, s + 600) });
          return { regions, lines: await transcribeRegions(audio, parts, dir, tick) };
        }
        const captions = /youtu\.?be/.test(url) ? await fetchCaptions(url, dir) : null;
        if (captions) return { regions: regionsFor(info.duration), lines: captions };
        // Paid by the minute here, so only transcribe where something seems to be happening.
        const regions = hotWindows(signals.heat, Math.max(20, project.target * 3));
        if (!regions.length) throw new Error("Nothing stood out in the sound. Install whisper-cpp to search the full transcript instead.");
        const minutes = Math.round(regions.reduce((n, r) => n + r.end - r.start, 0) / 60);
        await say(`Transcribing the ${minutes} busiest minutes with OpenAI. Install whisper-cpp to do the whole stream for free.`);
        await stage("Transcribing the busiest parts");
        return { regions, lines: await transcribeRegions(audio, regions, dir, tick) };
      });

      await stage("Finding the best moments");
      return saved<Candidate[]>("candidates", () => scout(info.title, channel, speech.regions, speech.lines, signals, markers, notes, tick));
    }

    const settings = await getSettings();
    const seen = new Set((await readJson<number[]>(path.join(dir, "seen.json"))) ?? []);
    let made = (await list("clips")).filter((c) => c.projectId === id && c.status === "ready").length;
    // Look a little past the target, but never scrape the barrel to fill it.
    const tries = Math.min(candidates.length, Math.ceil(project.target * 2) + 3);
    if (await localWhisper()) {
      await stage("Getting the speech model (first time only)");
      await ensureModel(tick);
    }
    await stage("Editing clips");
    let failures = 0;
    for (let i = 0; i < tries && made < project.target; i++) {
      if (!(await get("projects", id))) return; // deleted while running
      tick(made / project.target);
      if (seen.has(i)) continue;
      const c = candidates[i];
      const label = timestamp(c.start);
      try {
        const from = Math.max(0, c.start - PAD), to = Math.min(info.duration, c.end + PAD);
        const section = path.join(dir, `section-${i}.mp4`);
        await downloadSection(url, from, to, section);
        const p = await probe(section);
        // Transcribed again from the section itself, so captions line up with this exact file.
        const words = p.audio ? await transcribe(section, { start: 0, end: p.duration }, dir) : [];
        const edit = await editClip({
          section, duration: p.duration, words, what: c.what, from: Math.min(c.start - from, p.duration - 1), to: Math.min(c.end - from, p.duration),
          title: info.title, channel, lessons: notes, scratch: dir, credit: settings.showCredit ? channel : "",
        });
        if (!edit.usable || edit.score < settings.minScore) {
          await say(`Skipped ${label}: ${edit.usable ? `scored ${edit.score}, needs ${settings.minScore}` : edit.problem}`);
          await fs.rm(section, { force: true });
        } else {
          const clip: Clip = {
            id: newId(), projectId: id, status: "rendering", decision: settings.autoApprove ? "approved" : "pending", sourceStart: from + edit.plan.start,
            hook: edit.hook, title: edit.title, description: edit.description, hashtags: edit.hashtags, reason: c.what,
            scores: edit.scores, score: edit.score, duration: 0, plan: edit.plan, sectionFile: section, version: 1, createdAt: Date.now(),
          };
          await put("clips", clip);
          await render(clip.id);
          const after = await get("clips", clip.id);
          if (after?.status === "ready") made++;
          else if (after) throw new Error(after.error);
        }
        seen.add(i);
        await writeJson(path.join(dir, "seen.json"), [...seen]);
        failures = 0;
      } catch (err) {
        await say(`Problem at ${label}: ${(err as Error).message}`);
        if (++failures >= 3) throw err;
      }
    }
    await update("projects", id, (p) => {
      p.status = "done"; p.progress = null;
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
