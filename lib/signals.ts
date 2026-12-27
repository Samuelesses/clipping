import { spawn } from "child_process";
import { resolveExecutablePath } from "./exec";
import type { Marker, Range } from "./types";

export interface Signals {
  /** One value per second: loudness above what is normal for that part of the stream, 0..1. */
  loud: number[];
  /** One value per second from viewer clips or YouTube replays, 0..1. */
  crowd: number[];
  /** Both together, smoothed. */
  heat: number[];
}

/** RMS level in dB, streamed so a ten-hour VOD never sits in memory. */
export async function levels(file: string, perSecond = 1): Promise<number[]> {
  const RATE = 8000;
  const bin = (await resolveExecutablePath("ffmpeg")) ?? "ffmpeg";
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"]);
    const out: number[] = [];
    const block = RATE / perSecond;
    let sum = 0, count = 0, err = "", carry: Buffer | null = null;
    child.stdout.on("data", (chunk: Buffer) => {
      const buf = carry ? Buffer.concat([carry, chunk]) : chunk;
      const usable = buf.length - (buf.length % 2);
      carry = usable < buf.length ? buf.subarray(usable) : null;
      for (let i = 0; i < usable; i += 2) {
        const s = buf.readInt16LE(i) / 32768;
        sum += s * s;
        if (++count === block) {
          out.push(10 * Math.log10(sum / block + 1e-9));
          sum = count = 0;
        }
      }
    });
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`Couldn't read the audio: ${err.slice(-300)}`))));
  });
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1] ?? 0;
};

/**
 * Compares each second with the two minutes either side of it, so a loud game or background
 * music doesn't count as excitement but a sudden shout does.
 */
export function excitement(db: number[]): number[] {
  const STEP = 15, SPAN = 120;
  const base: number[] = [];
  for (let i = 0; i < db.length; i += STEP) base.push(median(db.slice(Math.max(0, i - SPAN), i + SPAN)));
  return db.map((v, i) => Math.max(0, Math.min(1, (v - base[Math.floor(i / STEP)] - 3) / 12)));
}

const smooth = (v: number[], r: number) => {
  let sum = 0;
  const out = new Array<number>(v.length);
  for (let i = -r; i < v.length; i++) {
    if (i + r < v.length) sum += v[i + r];
    if (i - r - 1 >= 0) sum -= v[i - r - 1];
    if (i >= 0) out[i] = sum / (2 * r + 1);
  }
  return out;
};
const normalise = (v: number[]) => {
  let max = 0;
  for (const x of v) if (x > max) max = x;
  return max > 0 ? v.map((x) => x / max) : v;
};

export function buildSignals(db: number[], clips: Marker[], heatmap: { start: number; end: number; value: number }[], duration: number): Signals {
  const n = Math.max(1, Math.ceil(duration));
  const loudRaw = excitement(db);
  const loud = Array.from({ length: n }, (_, i) => loudRaw[i] ?? 0);

  const crowd = new Array<number>(n).fill(0);
  for (const c of clips) {
    const weight = 1 + Math.log10(1 + c.views);
    for (let t = Math.max(0, Math.floor(c.at - 12)); t < Math.min(n, c.at + 12); t++) crowd[t] += weight * (1 - Math.abs(t - c.at) / 13);
  }
  if (!clips.length) for (const h of heatmap) for (let t = Math.floor(h.start); t < Math.min(n, h.end); t++) crowd[t] = Math.max(0, h.value - 0.3);

  const c = normalise(crowd).map(Math.sqrt);
  const l = normalise(smooth(loud, 4));
  const hasCrowd = c.some((x) => x > 0);
  return { loud, crowd: c, heat: l.map((x, i) => (hasCrowd ? 0.35 * x + 0.65 * c[i] : x)) };
}

/** The strongest separate moments, each padded with room for its build-up and reaction. */
export function hotWindows(heat: number[], count: number): Range[] {
  const order = heat.map((v, i) => [v, i] as const).filter(([v]) => v > 0.12).sort((a, b) => b[0] - a[0]);
  const peaks: number[] = [];
  for (const [, i] of order) {
    if (peaks.length >= count) break;
    if (peaks.every((p) => Math.abs(p - i) > 45)) peaks.push(i);
  }
  const windows = peaks.map((p) => ({ start: Math.max(0, p - 70), end: Math.min(heat.length, p + 40) })).sort((a, b) => a.start - b.start);
  const merged: Range[] = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end && w.end - last.start < 600) last.end = Math.max(last.end, w.end);
    else merged.push({ start: Math.max(w.start, last?.end ?? 0), end: w.end });
  }
  return merged;
}

export function peakIn(values: number[], r: Range): number {
  let max = 0;
  for (let i = Math.max(0, Math.floor(r.start)); i < Math.min(values.length, r.end); i++) if (values[i] > max) max = values[i];
  return max;
}

export function downsample(values: number[], points: number): number[] {
  const size = values.length / points;
  return Array.from({ length: points }, (_, i) => Number(peakIn(values, { start: i * size, end: Math.max(i * size + 1, (i + 1) * size) }).toFixed(3)));
}
