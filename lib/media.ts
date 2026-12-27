import { run } from "./exec";

export interface Probe { width: number; height: number; fps: number; duration: number; audio: boolean }

export async function probe(file: string): Promise<Probe> {
  const d = JSON.parse(await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file])) as {
    streams: { codec_type: string; width?: number; height?: number; avg_frame_rate?: string }[]; format: { duration?: string };
  };
  const v = d.streams.find((s) => s.codec_type === "video");
  if (!v?.width || !v.height) throw new Error("The downloaded video has no picture.");
  const [a, b] = (v.avg_frame_rate ?? "30/1").split("/").map(Number);
  return { width: v.width, height: v.height, fps: b ? a / b : 30, duration: Number(d.format.duration ?? 0), audio: d.streams.some((s) => s.codec_type === "audio") };
}

/** A small JPEG at a given time, as a data URL the model can look at. */
export async function frameAt(file: string, at: number, out: string, width = 640): Promise<void> {
  await run("ffmpeg", ["-v", "error", "-y", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "4", out]);
}
