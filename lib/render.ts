import fs from "fs/promises";
import path from "path";
import { run } from "./exec";
import { frameAt, probe, type Probe } from "./media";
import { levels } from "./signals";
import { buildAss, CAM_H, FONTS_DIR, H, W } from "./subtitles";
import type { Box, EditPlan, Range, Word } from "./types";

/**
 * Removes the dead air between sentences. A gap only goes if it is also quiet, so gunfire,
 * a crash or a crowd is never cut just because nobody is talking.
 */
export function tighten(plan: Pick<EditPlan, "start" | "end" | "words" | "cuts" | "punchIns">, db: number[], perSecond: number): Range[] {
  const whole = [{ start: plan.start, end: plan.end }];
  if (!plan.cuts) return whole;
  const words = plan.words.filter((w) => w.end > plan.start && w.start < plan.end);
  const level = (a: number, b: number) => {
    const part = db.slice(Math.floor(a * perSecond), Math.max(Math.floor(a * perSecond) + 1, Math.ceil(b * perSecond)));
    return part.reduce((x, y) => x + y, 0) / (part.length || 1);
  };
  if (words.length < 4) return whole;
  const speech = words.map((w) => level(w.start, w.end)).sort((a, b) => a - b)[words.length >> 1];
  const ranges: Range[] = [];
  let from = plan.start;
  for (let i = 1; i < words.length; i++) {
    const a = words[i - 1].end + 0.18, b = words[i].start - 0.12;
    // The reaction right before the end is often a silent stare. Leave it alone.
    if (b - a < 0.55 || b > plan.end - 1.5 || level(a, b) > speech - 9) continue;
    if (plan.punchIns.some((p) => p > a - 0.5 && p < b + 0.5)) continue;
    if (a - from < 0.5) continue;
    ranges.push({ start: from, end: a });
    from = b;
  }
  ranges.push({ start: from, end: plan.end });
  return ranges;
}

export const lengthOf = (ranges: Range[]) => ranges.reduce((n, r) => n + r.end - r.start, 0);

/** Where a moment in the section lands in the finished clip. */
export function mapTime(t: number, ranges: Range[]): number {
  let out = 0;
  for (const r of ranges) {
    if (t <= r.start) return out;
    if (t < r.end) return out + t - r.start;
    out += r.end - r.start;
  }
  return out;
}

export function mapWords(words: Word[], ranges: Range[]): Word[] {
  return words
    .filter((w) => ranges.some((r) => w.start < r.end - 0.03 && w.end > r.start + 0.03))
    .map((w) => ({ text: w.text, start: mapTime(w.start, ranges), end: mapTime(w.end, ranges) }))
    .filter((w) => w.end > w.start);
}

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

/** The largest area of the given shape inside a box, centred as near to focus as it can be. */
export function cropTo(p: Probe, box: Box, aspect: number, focus = 0.5): string {
  const bw = box.w * p.width, bh = box.h * p.height;
  const w = Math.min(bw, bh * aspect), h = w / aspect;
  const x = box.x * p.width + Math.max(0, Math.min(bw - w, bw * focus - w / 2));
  const y = box.y * p.height + (bh - h) / 2;
  return `crop=${even(w)}:${even(h)}:${Math.floor(x)}:${Math.floor(y)}`;
}

/** Slides the game crop off the webcam overlay when a small move is enough, so the face isn't shown twice. */
export function clearOfCam(p: Probe, cam: Box, aspect: number, focus: number): number {
  const w = Math.min(1, (p.height * aspect) / p.width);
  const left = Math.max(0, Math.min(1 - w, focus - w / 2));
  if (left >= cam.x + cam.w || left + w <= cam.x) return focus;
  const options = [cam.x + cam.w, cam.x - w].filter((x) => x >= 0 && x + w <= 1).sort((a, b) => Math.abs(a - left) - Math.abs(b - left));
  return options.length && Math.abs(options[0] - left) <= 0.2 ? options[0] + w / 2 : focus;
}

const FULL: Box = { x: 0, y: 0, w: 1, h: 1 };

export function buildFilter(plan: EditPlan, ranges: Range[], p: Probe, assFile: string): string {
  const fps = p.fps > 45 ? 60 : 30;
  const f: string[] = [];
  const n = ranges.length;
  const audio = p.audio ? "[0:a]" : "[1:a]";
  f.push(`[0:v]fps=${fps},setsar=1,split=${n}${ranges.map((_, i) => `[s${i}]`).join("")}`);
  f.push(`${audio}aresample=48000,aformat=channel_layouts=stereo,asplit=${n}${ranges.map((_, i) => `[t${i}]`).join("")}`);
  ranges.forEach((r, i) => {
    const len = r.end - r.start;
    f.push(`[s${i}]trim=start=${r.start.toFixed(3)}:end=${r.end.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`);
    f.push(`[t${i}]atrim=start=${r.start.toFixed(3)}:end=${r.end.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=0.012,afade=t=out:st=${Math.max(0, len - 0.012).toFixed(3)}:d=0.012[a${i}]`);
  });
  f.push(`${ranges.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${n}:v=1:a=1[cv][ca]`);

  let focusY = 0.45;
  if (plan.layout === "split" && plan.facecam) {
    const gameH = H - CAM_H;
    f.push(`[cv]split[c1][c2]`);
    f.push(`[c1]${cropTo(p, plan.facecam, W / CAM_H)},scale=${W}:${CAM_H}:flags=lanczos,setsar=1[cam]`);
    f.push(`[c2]${cropTo(p, FULL, W / gameH, clearOfCam(p, plan.facecam, W / gameH, plan.focusX))},scale=${W}:${gameH}:flags=lanczos,setsar=1[game]`);
    f.push(`[cam][game]vstack[base]`);
    focusY = 0.2;
  } else if (plan.layout === "fit") {
    const fgH = 1000;
    f.push(`[cv]split[c1][c2]`);
    f.push(`[c1]${cropTo(p, FULL, W / H)},scale=270:480,gblur=sigma=14,eq=brightness=-0.12:saturation=1.1,scale=${W}:${H},setsar=1[bg]`);
    f.push(`[c2]${cropTo(p, FULL, W / fgH, plan.focusX)},scale=${W}:${fgH}:flags=lanczos,setsar=1[fg]`);
    f.push(`[bg][fg]overlay=0:${(H - fgH) / 2 - 40}[base]`);
  } else {
    f.push(`[cv]${cropTo(p, FULL, W / H, plan.focusX)},scale=${W}:${H}:flags=lanczos,setsar=1[base]`);
  }

  const punches = plan.punchIns.filter((t) => t > plan.start && t < plan.end - 0.4).map((t) => mapTime(t, ranges));
  let last = "base";
  if (punches.length) {
    // Snaps in, holds for a beat, eases back out.
    const z = punches.map((t) => `clip((it-${t.toFixed(2)})/0.12,0,1)*clip((${(t + 1.35).toFixed(2)}-it)/0.25,0,1)`).join("+");
    f.push(`[base]zoompan=z='1+0.16*min(1,${z})':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)*${focusY / 0.9}':d=1:s=${W}x${H}:fps=${fps}[zoomed]`);
    last = "zoomed";
  }
  const esc = (s: string) => s.replace(/\\/g, "/").replace(/([:'\\[\],;])/g, "\\\\\\$1");
  f.push(`[${last}]ass=${esc(assFile)}:fontsdir=${esc(FONTS_DIR)},format=yuv420p[v]`);
  // -14 LUFS is the level the platforms play at, so clips never sound quiet next to others.
  f.push(`[ca]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]`);
  return f.join(";\n");
}

export async function renderClip(section: string, plan: EditPlan, hook: string, accent: string, out: string, poster: string): Promise<number> {
  const p = await probe(section);
  const PER = 10;
  const db = plan.cuts && p.audio ? await levels(section, PER) : [];
  const safe = { ...plan, start: Math.max(0, plan.start), end: Math.min(plan.end, p.duration), cuts: plan.cuts && p.audio };
  const ranges = tighten(safe, db, PER);
  const duration = lengthOf(ranges);

  await fs.mkdir(path.dirname(out), { recursive: true });
  const stem = out.replace(/\.mp4$/, "");
  const ass = `${stem}.ass`, script = `${stem}.filter`, tmp = `${stem}.rendering.mp4`;
  await fs.writeFile(ass, buildAss({ words: mapWords(plan.words, ranges), hook, duration, layout: plan.layout, emphasis: plan.emphasis, accent, credit: plan.credit }));
  const filter = buildFilter(safe, ranges, p, ass);
  try {
    await run("ffmpeg", [
      "-v", "error", "-y", "-i", section, ...(p.audio ? [] : ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]),
      "-filter_complex", filter, "-map", "[v]", "-map", "[a]", "-t", duration.toFixed(3),
      "-c:v", "libx264", "-preset", "fast", "-crf", "19", "-maxrate", "14M", "-bufsize", "28M", "-profile:v", "high",
      "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", tmp,
    ]);
    await frameAt(tmp, Math.min(1, duration / 2), poster, 540);
    await fs.rename(tmp, out);
  } finally {
    await Promise.all([ass, script, tmp].map((x) => fs.rm(x, { force: true })));
  }
  return duration;
}
