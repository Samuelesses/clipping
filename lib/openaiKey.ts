import fs from "fs/promises";
import path from "path";
import OpenAI from "openai";
import { DATA } from "./store";

const secretFile = path.join(DATA, "settings", "openai-key");

/** null: never set in the app. "": removed in the app, so a key in the environment is ignored too. */
async function readStoredKey(): Promise<string | null> {
  try {
    return (await fs.readFile(secretFile, "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A key saved in the app always wins over OPENAI_API_KEY from .env.local or the terminal. */
async function currentKey(): Promise<string> {
  return (await readStoredKey()) ?? process.env.OPENAI_API_KEY?.trim() ?? "";
}

export const hasOpenAIKey = async () => Boolean(await currentKey());

/** The last few characters, so you can tell which key is in use. */
export async function keyHint(): Promise<string | null> {
  const key = await currentKey();
  return key ? key.slice(-4) : null;
}

/** Saved in the gitignored data folder on this computer, never sent to the page. */
export async function saveOpenAIKey(key: string): Promise<void> {
  await fs.mkdir(path.dirname(secretFile), { recursive: true, mode: 0o700 });
  const temporary = `${secretFile}-${process.pid}.tmp`;
  await fs.writeFile(temporary, key, { encoding: "utf8", mode: 0o600 });
  await fs.rename(temporary, secretFile);
}

export const clearOpenAIKey = () => saveOpenAIKey("");

export async function createOpenAIClient(): Promise<OpenAI> {
  const apiKey = await currentKey();
  if (!apiKey) throw new Error("Add your OpenAI key in Settings first.");
  return new OpenAI({ apiKey, timeout: 180_000, maxRetries: 1 });
}
