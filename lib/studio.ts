import { spawn, type ChildProcess } from "child_process";
import { existsSync } from "fs";
import fs from "fs/promises";
import path from "path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { run } from "./exec";
import { pool } from "./pool";
import { DATA, updateSecrets, withLock } from "./store";
import type { Clip } from "./types";
import { UploadError } from "./youtube";
import { cookieArgs } from "./ytdlp";

/**
 * Uploads through YouTube Studio in a visible Chrome window, for anyone who can't or doesn't
 * want to set up Google Cloud.
 *
 * You log in yourself, in an ordinary Chrome window the app only opens. Uploads then use that
 * same Chrome profile. Nothing here hides that the uploads are automated, and if Google asks
 * for a login or a check, it stops and leaves that to you.
 */
const PROFILE = path.join(DATA, "youtube-chrome");
const STUDIO = process.env.YOUTUBE_STUDIO_URL || "https://studio.youtube.com";
const UPLOAD = process.env.YOUTUBE_UPLOAD_URL || "https://www.youtube.com/upload";

const shared = globalThis as typeof globalThis & { __clippingStudio?: BrowserContext | null; __clippingLogin?: ChildProcess | null };

function chromePath(): string {
  const home = process.env.HOME ?? "", local = process.env.LOCALAPPDATA ?? "";
  const places = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    `${home}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    `${local}\\Google\\Chrome\\Application\\chrome.exe`,
    "/usr/bin/google-chrome",
  ];
  const found = places.find((p) => p && existsSync(p));
  if (!found) throw new Error("Google Chrome isn't installed on this computer.");
  return found;
}

/** Opens a normal Chrome window, with its own profile, for you to log in to YouTube. */
export async function openLogin(): Promise<void> {
  const bin = chromePath();
  await shared.__clippingStudio?.close().catch(() => {});
  await fs.mkdir(PROFILE, { recursive: true });
  if (shared.__clippingLogin?.exitCode === null) return; // already open
  const child = spawn(bin, [`--user-data-dir=${PROFILE}`, "--no-first-run", "--no-default-browser-check", STUDIO], { stdio: "ignore" });
  child.on("error", () => { shared.__clippingLogin = null; });
  child.on("exit", () => { shared.__clippingLogin = null; });
  shared.__clippingLogin = child;
}

async function closeLogin() {
  const child = shared.__clippingLogin;
  if (!child || child.exitCode !== null) return;
  const gone = new Promise<void>((r) => child.once("exit", () => r()));
  child.kill();
  await Promise.race([gone, new Promise((r) => setTimeout(r, 8000))]);
}

async function browser(): Promise<BrowserContext> {
  if (shared.__clippingStudio) return shared.__clippingStudio;
  await closeLogin();
  try {
    const ctx = await chromium.launchPersistentContext(PROFILE, {
      executablePath: chromePath(), headless: process.env.YOUTUBE_HEADLESS === "1", viewport: null,
      // Without these two, Chrome on a Mac can't read the login it saved in the ordinary window.
      ignoreDefaultArgs: ["--use-mock-keychain", "--password-store=basic"],
    });
    shared.__clippingStudio = ctx;
    ctx.on("close", () => { shared.__clippingStudio = null; });
    return ctx;
  } catch (err) {
    if (/isn't installed/.test((err as Error).message)) throw err;
    throw new UploadError("Couldn't open the YouTube window. If it's still open from logging in, quit it and try again.", "login");
  }
}

const loggedOut = (page: Page) => /accounts\.google\.com|\/signin|ServiceLogin/.test(page.url());
const shows = (page: Page, text: RegExp) => page.getByText(text).first().isVisible().catch(() => false);

/** Checks the login worked and remembers which channel it is. */
export async function confirmLogin(): Promise<string> {
  return withLock("youtube-upload", async () => {
    const page = await (await browser()).newPage();
    try {
      await page.goto(STUDIO, { waitUntil: "domcontentloaded", timeout: 60_000 });
      const name = page.locator("#entity-name").first();
      await Promise.race([name.waitFor({ state: "visible", timeout: 30_000 }), page.waitForURL(/accounts\.google\.com/, { timeout: 30_000 })]).catch(() => {});
      if (loggedOut(page)) throw new Error("You're not logged in to YouTube yet. Open the window, log in, then try again.");
      const channel = (await name.textContent({ timeout: 2000 }).catch(() => ""))?.trim();
      if (!channel) throw new Error("YouTube Studio didn't open. Open the window and check your channel loads there.");
      await updateSecrets((s) => { s.youtubeWindow = { channel }; });
      return channel;
    } finally {
      await page.close().catch(() => {});
    }
  });
}

export async function forgetLogin(): Promise<void> {
  await closeLogin();
  await shared.__clippingStudio?.close().catch(() => {});
  await fs.rm(PROFILE, { recursive: true, force: true });
  await updateSecrets((s) => { delete s.youtubeWindow; });
}

export async function uploadInWindow(clip: Clip, file: string): Promise<string> {
  // A fresh tab each time, so a half-finished upload never carries over into the next one.
  const page = await (await browser()).newPage();
  let published = false;
  try {
    await page.goto(UPLOAD, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const input = page.locator('input[type="file"]').first();
    await Promise.race([input.waitFor({ state: "attached", timeout: 45_000 }), page.waitForURL(/accounts\.google\.com/, { timeout: 45_000 })]).catch(() => {});
    if (loggedOut(page)) throw new UploadError("YouTube wants you to log in again. Do that in Settings.", "login");
    if (!(await input.count())) throw new UploadError("YouTube's upload page didn't open.", "clip");
    await input.setInputFiles(file);

    const title = page.locator("#title-textarea #textbox").first();
    const limit = page.getByText(/daily upload limit|upload limit reached/i).first();
    await Promise.race([title.waitFor({ state: "visible", timeout: 120_000 }), limit.waitFor({ state: "visible", timeout: 120_000 })]).catch(() => {});
    if (await limit.isVisible().catch(() => false)) throw new UploadError("Your channel has hit YouTube's daily upload limit.", "channel-limit");
    if (await shows(page, /verify (that )?it.?s you/i)) throw new UploadError("YouTube wants to check it's you. Open the window in Settings and finish that.", "login");

    const fill = async (selector: string, text: string) => {
      const box = page.locator(selector).first();
      await box.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText(text);
      await page.keyboard.press("Escape").catch(() => {}); // closes the hashtag suggestions
    };
    await fill("#description-textarea #textbox", `${clip.description}\n\n${clip.hashtags.map((h) => `#${h}`).join(" ")}`.trim());
    await fill("#title-textarea #textbox", clip.title.slice(0, 100));
    await page.locator('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]').first().click();

    const link = page.locator('a[href*="youtu.be/"], a[href*="/shorts/"], a[href*="watch?v="]').first();
    await link.waitFor({ state: "attached", timeout: 120_000 });
    const videoId = (await link.getAttribute("href"))?.match(/(?:youtu\.be\/|\/shorts\/|[?&]v=)([\w-]{6,})/)?.[1];
    if (!videoId) throw new UploadError("YouTube didn't give the video a link.", "clip");

    const everyone = page.locator('tp-yt-paper-radio-button[name="PUBLIC"]').first();
    for (let i = 0; i < 5 && !(await everyone.isVisible().catch(() => false)); i++) {
      await page.locator("#next-button").first().click();
      await page.waitForTimeout(900);
    }
    await everyone.click({ timeout: 10_000 });

    // The file has to finish sending before Publish means anything.
    const deadline = Date.now() + 20 * 60_000;
    while (await shows(page, /^\s*uploading\b/i)) {
      if (Date.now() > deadline) throw new UploadError("The upload took too long. It's saved as a draft in YouTube Studio.", "clip");
      await page.waitForTimeout(1500);
    }
    if (await limit.isVisible().catch(() => false)) throw new UploadError("Your channel has hit YouTube's daily upload limit.", "channel-limit");

    published = true;
    await page.locator("#done-button").first().click();
    const done = await Promise.race([
      page.getByText(/video published|video processing|we.?ll let you know|still checking/i).first().waitFor({ state: "visible", timeout: 60_000 }).then(() => true, () => false),
      page.locator("#done-button").first().waitFor({ state: "hidden", timeout: 60_000 }).then(() => true, () => false),
    ]);
    if (!done) throw new UploadError("YouTube didn't confirm the upload.", "unknown");
    await page.waitForTimeout(1500);
    return videoId;
  } catch (err) {
    if (err instanceof UploadError) throw err;
    const message = (err as Error).message.split("\n")[0];
    // Before Publish nothing is public, so it's safe to say so. After it, the clip may be up.
    throw published ? new UploadError(message, "unknown") : new UploadError(`YouTube Studio looked different than expected, so nothing was published. ${message}`, "clip");
  } finally {
    await page.close().catch(() => {});
  }
}

/** Public view counts, read the way any visitor could. */
export async function publicStats(ids: string[]): Promise<Map<string, { views: number; likes: number; watched: null }>> {
  const out = new Map<string, { views: number; likes: number; watched: null }>();
  await pool(ids, 2, async (id) => {
    try {
      const d = JSON.parse(await run("yt-dlp", ["-J", "--no-playlist", ...cookieArgs(), "--", `https://www.youtube.com/shorts/${id}`])) as { view_count?: number; like_count?: number };
      if (typeof d.view_count === "number") out.set(id, { views: d.view_count, likes: d.like_count ?? 0, watched: null });
    } catch { /* still processing, or removed: try again next time */ }
  });
  return out;
}
