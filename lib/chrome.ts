import { spawn } from "child_process";
import { existsSync } from "fs";
import path from "path";
import { chromium } from "playwright-core";
import { DATA, withLock } from "./store";

function installedChrome(): string | null {
  if (process.env.CLIPPING_BROWSER === "chromium") return null;
  const home = process.env.HOME ?? "", local = process.env.LOCALAPPDATA ?? "";
  return [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    `${home}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    `${local}\\Google\\Chrome\\Application\\chrome.exe`,
    "/usr/bin/google-chrome",
  ].find((p) => p && existsSync(p)) ?? null;
}

/**
 * The browser used for the YouTube and TikTok windows: Google Chrome if it's installed,
 * otherwise a private copy of Chromium that is downloaded once. Your everyday browser is
 * never touched. Each browser gets its own profile, because they can't share a login.
 */
export async function findBrowser(site: "youtube" | "tiktok"): Promise<{ bin: string; profile: string }> {
  const chrome = installedChrome();
  if (chrome) return { bin: chrome, profile: path.join(DATA, `${site}-chrome`) };
  const bin = chromium.executablePath();
  await withLock("chromium-download", async () => {
    if (existsSync(bin)) return;
    const cli = path.join(process.cwd(), "node_modules", "playwright-core", "cli.js");
    const code = await new Promise<number | null>((resolve) => {
      spawn(process.execPath, [cli, "install", "--no-shell", "chromium"], { stdio: "inherit" }).on("error", () => resolve(1)).on("close", resolve);
    });
    if (code !== 0 || !existsSync(bin)) throw new Error("The browser didn't download. Check your connection and try again.");
  });
  return { bin, profile: path.join(DATA, `${site}-chromium`) };
}

export const profiles = (site: "youtube" | "tiktok") => ["chrome", "chromium"].map((b) => path.join(DATA, `${site}-${b}`));
