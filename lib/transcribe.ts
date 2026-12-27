import { createReadStream, existsSync } from "fs";
import fs from "fs/promises";
import path from "path";
import { accountProblem } from "./ai";
import { resolveExecutablePath, run } from "./exec";
import { createOpenAIClient } from "./openaiKey";
import { FatalError, NonRetryableError, withRetry } from "./retry";
import { DATA, withLock } from "./store";
import type { Range, Word } from "./types";

const MODEL_FILE = "ggml-large-v3-turbo-q5_0.bin";
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_FILE}`;

/** whisper.cpp runs on this machine, costs nothing and gives a time for every word. */
export async function localWhisper(): Promise<string | null> {
  return process.env.WHISPER_CLI || (await resolveExecutablePath("whisper-cli"));
}

export function ensureModel(onProgress: (f: number) => void = () => {}): Promise<string> {
  if (process.env.WHISPER_MODEL) return Promise.resolve(process.env.WHISPER_MODEL);
  const file = path.join(DATA, "models", MODEL_FILE);
  return withLock("whisper-model", async () => {
    if (existsSync(file)) return file;
    await fs.mkdir(path.dirname(file), { recursive: true });
    const res = await fetch(MODEL_URL);
    if (!res.ok || !res.body) throw new Error("The speech model didn't download. Check your connection and retry.");
    const total = Number(res.headers.get("content-length")) || 0;
    const handle = await fs.open(`${file}.part`, "w");
    let done = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        await handle.write(chunk);
        done += chunk.length;
        if (total) onProgress(done / total);
      }
    } finally {
      await handle.close();
    }
    if (total && done !== total) throw new Error("The speech model download was cut short. Retry to fetch it again.");
    await fs.rename(`${file}.part`, file);
    return file;
  });
}

/** Whisper writes things like "[Music]" and repeats itself over silence. Neither belongs in captions. */
export function cleanWords(words: Word[]): Word[] {
  const out: Word[] = [];
  let bracket = false;
  for (const w of words) {
    const text = w.text.trim();
    if (/^[[(*♪]/.test(text)) bracket = true;
    const skip = bracket;
    if (/[\])*♪]\W*$/.test(text)) bracket = false;
    if (skip || !/[\p{L}\p{N}]/u.test(text)) continue;
    const n = out.length;
    if (n >= 3 && out.slice(-3).every((p) => p.text.toLowerCase() === text.toLowerCase())) continue;
    out.push({ start: w.start, end: Math.max(w.end, w.start + 0.05), text });
  }
  return out;
}

/**
 * Word timings for a clip, so it can have captions. Only ever used on the short section a clip
 * is cut from. Whole streams are never transcribed.
 */
export async function transcribe(file: string, range: Range, scratch: string): Promise<Word[]> {
  const cli = await localWhisper();
  const base = path.join(scratch, `speech-${Math.round(range.start * 1000)}-${Math.round(range.end * 1000)}`);
  const cut = ["-v", "error", "-y", "-ss", String(range.start), "-t", String(range.end - range.start), "-i", file, "-vn", "-ac", "1", "-ar", "16000"];
  let words: Word[];
  try {
    if (cli) {
      const model = await ensureModel();
      await run("ffmpeg", [...cut, `${base}.wav`]);
      await run(cli, ["-m", model, "-f", `${base}.wav`, "-l", process.env.WHISPER_LANGUAGE || "auto", "-ml", "1", "-sow", "-mc", "0", "-oj", "-of", base, "-np"], { timeoutMs: 10 * 60_000 });
      const json = JSON.parse(await fs.readFile(`${base}.json`, "utf8")) as { transcription: { offsets: { from: number; to: number }; text: string }[] };
      words = json.transcription.map((t) => ({ start: t.offsets.from / 1000, end: t.offsets.to / 1000, text: t.text }));
    } else {
      await run("ffmpeg", [...cut, "-b:a", "64k", `${base}.mp3`]);
      const client = await createOpenAIClient();
      const res = await withRetry(async () => {
        try {
          return await client.audio.transcriptions.create({
            file: createReadStream(`${base}.mp3`), model: "whisper-1", response_format: "verbose_json", timestamp_granularities: ["word"],
          });
        } catch (err) {
          const status = (err as { status?: number }).status;
          const problem = accountProblem(err);
          if (problem) throw new FatalError(problem);
          if (status === 404 || status === 410) throw new NonRetryableError("OpenAI has retired whisper-1. Run `brew install whisper-cpp` to make captions on this computer instead.");
          throw err;
        }
      });
      words = ((res as unknown as { words?: { start: number; end: number; word: string }[] }).words ?? []).map((w) => ({ start: w.start, end: w.end, text: w.word }));
    }
  } finally {
    await Promise.all(["wav", "mp3", "json"].map((x) => fs.rm(`${base}.${x}`, { force: true })));
  }
  return cleanWords(words).map((w) => ({ ...w, start: w.start + range.start, end: w.end + range.start }));
}
