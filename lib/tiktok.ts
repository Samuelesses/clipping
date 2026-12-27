import fs from "fs/promises";
import path from "path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { DATA } from "./store";
import type { Clip } from "./types";

/**
 * Posts one clip through TikTok's own upload page, in a normal visible Chrome window that
 * you are logged in to.
 *
 * It takes no steps to look like anything other than what it is. It posts one clip at a
 * time, waits for TikTok's own checks to finish, and stops and hands over to you if TikTok
 * flags the video, asks for a login, or shows a page it doesn't recognise.
 */
const UPLOAD = process.env.TIKTOK_UPLOAD_URL || "https://www.tiktok.com/tiktokstudio/upload?from=upload";
const PROFILE = path.join(DATA, "tiktok-chrome");
const shared = globalThis as typeof globalThis & { __clippingChrome?: BrowserContext | null };

export interface TiktokResult { state: "posted" | "needs-you" | "failed"; message: string }

async function open(): Promise<Page> {
  let ctx = shared.__clippingChrome;
  if (!ctx) {
    await fs.mkdir(PROFILE, { recursive: true });
    try {
      ctx = await chromium.launchPersistentContext(PROFILE, {
        ...(process.env.TIKTOK_CHROME_PATH ? { executablePath: process.env.TIKTOK_CHROME_PATH } : { channel: "chrome" }),
        headless: process.env.TIKTOK_HEADLESS === "1", viewport: null,
      });
    } catch (err) {
      if (/not found|doesn't exist|is not installed/i.test((err as Error).message)) throw new Error("Google Chrome isn't installed on this computer.");
      throw err;
    }
    shared.__clippingChrome = ctx;
    ctx.on("close", () => { shared.__clippingChrome = null; });
  }
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.bringToFront();
  return page;
}

const appears = (page: Page, text: RegExp, timeout: number) =>
  page.getByText(text).first().waitFor({ state: "visible", timeout }).then(() => true, () => false);

async function isLogin(page: Page): Promise<boolean> {
  if (/\/login/.test(page.url())) return true;
  return page.getByText(/log in to tiktok/i).first().isVisible().catch(() => false);
}

/** Opens the window so you can log in. The login stays in this window's own profile. */
export async function openLogin(): Promise<void> {
  const page = await open();
  await page.goto(UPLOAD, { waitUntil: "domcontentloaded", timeout: 60_000 });
}

export function caption(clip: Clip): string {
  return `${clip.description} ${clip.hashtags.map((h) => `#${h}`).join(" ")}`.trim();
}

export async function post(clip: Clip, file: string, pressPost: boolean): Promise<TiktokResult> {
  const you = (message: string): TiktokResult => ({ state: "needs-you", message });
  let page: Page;
  let pressed = false;
  try {
    page = await open();
    await page.goto(UPLOAD, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const input = page.locator('input[type="file"]').first();
    await Promise.race([
      input.waitFor({ state: "attached", timeout: 30_000 }).catch(() => {}),
      page.getByText(/log in to tiktok/i).first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {}),
    ]);
    if (await isLogin(page)) return you("Log in to TikTok in the Chrome window, then press Post to TikTok again.");
    if (!(await input.count())) return you("TikTok's upload page didn't open as expected. Check the Chrome window.");

    const decline = page.getByRole("button", { name: /decline optional|decline all/i }).first();
    if (await decline.isVisible().catch(() => false)) await decline.click();
    await input.setInputFiles(file);

    const box = page.locator('[contenteditable="true"]').first();
    await box.waitFor({ state: "visible", timeout: 180_000 });
    for (const name of [/^skip$/i, /^got it$/i, /^not now$/i]) {
      const b = page.getByRole("button", { name }).first();
      if (await b.isVisible().catch(() => false)) await b.click();
    }
    await box.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(caption(clip));

    if (!(await appears(page, /^uploaded|upload complete/i, 300_000))) return you("The video didn't finish uploading. Check the Chrome window.");

    // The old version guessed at this. A clip left on "Only you" looks posted but gets no views.
    const everyone =
      (await page.getByText(/^everyone$/i).first().isVisible().catch(() => false)) ||
      (await page.locator("select").evaluateAll((all) => all.some((s) => /^everyone$/i.test((s as HTMLSelectElement).selectedOptions[0]?.text.trim() ?? ""))));
    if (!everyone) return you("Set “Who can watch this video” to Everyone in the Chrome window, then press Post there.");

    // The old version pressed "Post now" while this check was still running.
    if (await appears(page, /content check|checking|check in progress/i, 5_000)) {
      const clear = appears(page, /no issues (found|detected)/i, 20 * 60_000).then((ok) => (ok ? "clear" : "slow"));
      const flagged = appears(page, /may be restricted|not eligible|ineligible|issues? (was |were )?(found|detected)(?<!no issues (found|detected))|unoriginal/i, 20 * 60_000).then((hit) => (hit ? "flagged" : "slow"));
      const result = await Promise.race([clear, flagged]);
      if (result === "flagged") return you("TikTok's check flagged this clip. Read why in the Chrome window before posting it.");
      if (result === "slow") return you("TikTok's check is still running. Post it from the Chrome window once it finishes.");
    }

    if (!pressPost) return you("Ready to post. Check it in the Chrome window and press Post.");

    const before = page.url();
    pressed = true;
    await page.getByRole("button", { name: /^post$/i }).first().click({ timeout: 15_000 });
    if (await appears(page, /continue to post/i, 4_000)) return you("TikTok is asking you to confirm in the Chrome window.");
    const done = await Promise.race([
      page.waitForURL((u) => u.toString() !== before, { timeout: 60_000 }).then(() => true, () => false),
      appears(page, /posted successfully|your video (has been|is) (posted|published|uploaded)|video published/i, 60_000),
    ]);
    if (!done || (await isLogin(page))) return you("TikTok didn't confirm the post. Look in the Chrome window before trying again, so it doesn't go up twice.");
    return { state: "posted", message: "Posted to TikTok." };
  } catch (err) {
    const message = (err as Error).message.split("\n")[0];
    // Once Post has been pressed, never report a plain failure: retrying could double-post.
    return pressed ? you(`Check TikTok before retrying, because it may have posted. ${message}`) : { state: "failed", message };
  }
}
