import { execFile, spawn } from "child_process";
import { existsSync } from "fs";
import path from "path";
import { promisify } from "util";
import { NonRetryableError } from "./retry";

const execFileAsync = promisify(execFile);

/** Prefer Homebrew's full FFmpeg on macOS, even when regular ffmpeg shadows it in PATH. */
function preferFullFFmpeg(command: string): string | null {
  if (process.platform !== "darwin" || (command !== "ffmpeg" && command !== "ffprobe")) return null;
  const prefixes = [
    process.env.HOMEBREW_PREFIX,
    "/opt/homebrew",
    "/usr/local",
  ].filter((p): p is string => Boolean(p));
  for (const prefix of prefixes) {
    const candidate = path.join(prefix, "opt", "ffmpeg-full", "bin", command);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}


// YouTube sometimes challenges yt-dlp with a bot check - especially common from a
// server/VM IP, but it can happen on a home connection too depending on the video.
// Retrying doesn't help (it'll fail the same way every time), so this is surfaced as a
// NonRetryableError with a pointer to the actual fix (authenticate yt-dlp with cookies)
// instead of burning through withRetry's attempts first.
const YOUTUBE_BOT_CHECK_RE = /sign in to confirm you.?re not a bot/i;

export interface RunOptions {
  /** Called with each raw chunk of stdout as it arrives - not guaranteed to be
   * line-aligned - so a caller can parse live progress out of a long-running command
   * (e.g. yt-dlp's own download percentage) instead of only seeing output at the end. */
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Gives up after this long, so one stuck download can't hold everything up. */
  timeoutMs?: number;
}

export async function run(command: string, args: string[], options: RunOptions = {}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(preferFullFFmpeg(command) ?? command, args);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = options.timeoutMs ? setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, options.timeoutMs) : undefined;

    child.stdout.on("data", (data: Buffer) => {
      const text = data.toString();
      stdout += text;
      options.onStdout?.(text);
    });
    child.stderr.on("data", (data: Buffer) => {
      const text = data.toString();
      stderr += text;
      options.onStderr?.(text);
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(buildError(command, args, stderr || err.message));
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${command} got stuck and was stopped.`));
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(buildError(command, args, stderr.trim() || stdout.trim() || `exited with code ${code}`));
      }
    });
  });
}

function buildError(command: string, args: string[], detail: string): Error {
  const prefix = `${command} ${args[0] ?? ""} failed`;

  if (command === "yt-dlp" && YOUTUBE_BOT_CHECK_RE.test(detail)) {
    return new NonRetryableError(
      `${prefix}: YouTube is asking to verify you're not a bot (this happens especially often from a ` +
        "server/VM IP, but can happen on any connection depending on the video). Fix: authenticate yt-dlp " +
        "with cookies from a browser you're logged into YouTube with - set YTDLP_COOKIES_FROM_BROWSER=chrome " +
        "(or firefox/edge/safari/etc) in .env.local, or export a cookies.txt and set " +
        "YTDLP_COOKIES_FILE=/path/to/cookies.txt. Then restart the app. See " +
        "https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp for details.",
    );
  }

  return new Error(`${prefix}: ${detail}`);
}

export async function checkDependency(command: string, versionFlag: string, installHint: string): Promise<void> {
  try {
    await execFileAsync(preferFullFFmpeg(command) ?? command, [versionFlag]);
  } catch {
    throw new Error(`Required tool "${command}" was not found on your PATH. ${installHint}`);
  }
}

/**
 * Resolves the absolute path to a command on PATH, or null if it can't be found. Used to
 * hand yt-dlp an explicit --ffmpeg-location: yt-dlp does its own (occasionally
 * unreliable, especially for GUI-launched processes with a trimmed PATH) search for
 * ffmpeg, and when that fails it silently leaves video+audio unmerged instead of
 * erroring - being explicit avoids relying on yt-dlp's own detection working.
 */
export async function resolveExecutablePath(command: string): Promise<string | null> {
  const preferred = preferFullFFmpeg(command);
  if (preferred) return preferred;
  try {
    const finder = process.platform === "win32" ? "where" : "which";
    const { stdout } = await execFileAsync(finder, [command]);
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return first ?? null;
  } catch {
    return null;
  }
}
