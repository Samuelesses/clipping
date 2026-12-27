import { existsSync } from "fs";
import fs from "fs/promises";
import path from "path";
import { checkDependency, resolveExecutablePath, run } from "./exec";

const DEFAULT_COOKIES = path.join(process.cwd(), "cookies.txt");

/** YouTube sometimes only serves a video to a signed-in browser; see the README. */
export function cookieArgs(): string[] {
  if (process.env.YTDLP_COOKIES_FILE) return ["--cookies", process.env.YTDLP_COOKIES_FILE];
  if (process.env.YTDLP_COOKIES_FROM_BROWSER) return ["--cookies-from-browser", process.env.YTDLP_COOKIES_FROM_BROWSER];
  return existsSync(DEFAULT_COOKIES) ? ["--cookies", DEFAULT_COOKIES] : [];
}

export async function checkTools() {
  await checkDependency("yt-dlp", "--version", "Install it with `brew install yt-dlp`.");
  await checkDependency("ffmpeg", "-version", "Install it with `brew install ffmpeg-full`.");
}

export interface Info { title: string; duration: number; channel: string; thumbnail?: string; views?: number; heatmap: { start: number; end: number; value: number }[] }

export async function getInfo(url: string): Promise<Info> {
  const d = JSON.parse(await run("yt-dlp", ["-J", "--no-playlist", ...cookieArgs(), "--", url]));
  if (d.is_live || d.live_status === "is_live" || d.live_status === "is_upcoming") {
    throw new Error("This stream is still live. Clip it once it has ended.");
  }
  if (!(d.duration > 0)) throw new Error("Couldn't read the stream's length. Update yt-dlp, then try again.");
  return {
    title: String(d.title ?? "Untitled stream"),
    duration: Number(d.duration),
    channel: String(d.uploader ?? d.channel ?? ""),
    thumbnail: d.thumbnail,
    views: d.view_count ?? undefined,
    // YouTube's "most replayed" graph, when the video has one.
    heatmap: (d.heatmap ?? []).map((h: { start_time: number; end_time: number; value: number }) => ({ start: h.start_time, end: h.end_time, value: h.value })),
  };
}

async function download(url: string, args: string[], out: string, onProgress?: (fraction: number) => void, timeoutMs?: number) {
  const ffmpeg = await resolveExecutablePath("ffmpeg");
  await run(
    "yt-dlp",
    ["--no-playlist", "--newline", "--force-overwrites", ...(ffmpeg ? ["--ffmpeg-location", ffmpeg] : []), ...cookieArgs(), ...args, "-o", out, "--", url],
    { timeoutMs, onStdout: (chunk) => {
      const all = [...chunk.matchAll(/\[download\]\s+(\d+(?:\.\d+)?)%/g)];
      if (all.length) onProgress?.(Number(all[all.length - 1][1]) / 100);
    } },
  );
}

/** Sound only: a few hundred MB for a long stream instead of tens of GB. */
export async function downloadAudio(url: string, dir: string, onProgress: (f: number) => void): Promise<string> {
  const existing = (await fs.readdir(dir)).find((f) => /^audio\.(?!.*(part|ytdl|temp))/.test(f));
  if (existing) return path.join(dir, existing);
  await download(url, ["-f", "ba/worstaudio/worst", "-N", "8"], path.join(dir, "audio-dl.%(ext)s"), onProgress);
  const file = (await fs.readdir(dir)).find((f) => f.startsWith("audio-dl.") && !/\.(part|ytdl)$/.test(f));
  if (!file) throw new Error("The stream's audio didn't download.");
  const final = path.join(dir, file.replace("audio-dl", "audio"));
  await fs.rename(path.join(dir, file), final);
  return final;
}

/** Full-quality video for just the seconds a clip needs. */
export async function downloadSection(url: string, start: number, end: number, out: string) {
  if (existsSync(out)) return;
  const tmp = out.replace(/\.mp4$/, ".partial.mp4");
  await download(
    url,
    ["-f", "bv*[height<=1080][vcodec^=avc]+ba/b[height<=1080][vcodec^=avc]/bv*[height<=1080]+ba/b[height<=1080]/b", "--merge-output-format", "mp4",
      "--download-sections", `*${start.toFixed(2)}-${end.toFixed(2)}`, "--force-keyframes-at-cuts"],
    tmp, undefined, 8 * 60_000,
  );
  await fs.rename(tmp, out);
}
