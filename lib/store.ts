import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { DEFAULT_SETTINGS, type Batch, type Clip, type Project, type Settings } from "./types";

export const DATA = process.env.CLIPPING_DATA_DIR || path.join(process.cwd(), "data");
const ROOT = path.join(DATA, "studio");

interface Kinds { projects: Project; clips: Clip; batches: Batch }
type Kind = keyof Kinds;

// Next bundles routes and the background worker separately, so anything shared between
// them has to live on globalThis rather than in module scope.
const shared = globalThis as typeof globalThis & { __clippingLocks?: Map<string, Promise<unknown>> };
const locks = (shared.__clippingLocks ??= new Map());

export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, next);
  try {
    return await next;
  } finally {
    if (locks.get(key) === next) locks.delete(key);
  }
}

export const newId = () => crypto.randomBytes(8).toString("hex");
export const isId = (id: string) => /^[a-f0-9]{16}$/.test(id);

const fileFor = (kind: Kind, id: string) => {
  if (!isId(id)) throw new Error("Invalid id.");
  return path.join(ROOT, kind, `${id}.json`);
};

export async function writeJson(file: string, value: unknown, mode?: number) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value), { mode });
  await fs.rename(tmp, file);
}

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export const get = <K extends Kind>(kind: K, id: string) => readJson<Kinds[K]>(fileFor(kind, id));
export const put = <K extends Kind>(kind: K, value: Kinds[K]) => writeJson(fileFor(kind, value.id), value);

export async function list<K extends Kind>(kind: K): Promise<Kinds[K][]> {
  const names = await fs.readdir(path.join(ROOT, kind)).catch(() => [] as string[]);
  const all = await Promise.all(
    names.filter((n) => n.endsWith(".json")).map((n) => readJson<Kinds[K]>(path.join(ROOT, kind, n))),
  );
  return (all.filter(Boolean) as Kinds[K][]).sort((a, b) => b.createdAt - a.createdAt);
}

/** Read, change and save one record without losing a concurrent change. */
export function update<K extends Kind>(kind: K, id: string, change: (value: Kinds[K]) => void): Promise<Kinds[K] | null> {
  return withLock(`${kind}/${id}`, async () => {
    const value = await get(kind, id);
    if (!value) return null; // deleted while work was in flight
    change(value);
    await put(kind, value);
    return value;
  });
}

export const remove = (kind: Kind, id: string) => fs.rm(fileFor(kind, id), { force: true });

export const projectDir = (id: string) => {
  if (!isId(id)) throw new Error("Invalid id.");
  return path.join(ROOT, "work", id);
};
export const clipFile = (id: string) => {
  if (!isId(id)) throw new Error("Invalid id.");
  return path.join(ROOT, "videos", `${id}.mp4`);
};
export const posterFile = (id: string) => clipFile(id).replace(/mp4$/, "jpg");

export async function getSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await readJson<Partial<Settings>>(path.join(ROOT, "settings.json"))) };
}
export const saveSettings = (s: Settings) => writeJson(path.join(ROOT, "settings.json"), s);

/** Keys and logins. Stays in the gitignored data folder and is never sent to the browser. */
export interface Secrets {
  twitch?: { clientId: string; clientSecret: string };
  youtubeClient?: { clientId: string; clientSecret: string };
  youtube?: { refreshToken: string; accessToken: string; expiresAt: number; channel: string };
  /** Logged in through the browser window instead of Google Cloud. */
  youtubeWindow?: { channel: string };
}
const secretsFile = path.join(DATA, "secrets", "accounts.json");
export const getSecrets = async (): Promise<Secrets> => (await readJson<Secrets>(secretsFile)) ?? {};
export const updateSecrets = (change: (s: Secrets) => void) =>
  withLock("secrets", async () => {
    const s = await getSecrets();
    change(s);
    await writeJson(secretsFile, s, 0o600);
  });

/** Small bits of worker state that must survive a restart. */
export interface PostingState { lastUploadAt: number; pausedUntil: number; pauseReason: string; rampStart: number; statsAt: number; lastTiktokAt: number; ceiling: number }
const postingFile = path.join(ROOT, "posting.json");
export const getPosting = async (): Promise<PostingState> => ({
  lastUploadAt: 0, pausedUntil: 0, pauseReason: "", rampStart: 0, statsAt: 0, lastTiktokAt: 0, ceiling: 100,
  ...(await readJson<Partial<PostingState>>(postingFile)),
});
export const updatePosting = (change: (p: PostingState) => void) =>
  withLock("posting", async () => {
    const p = await getPosting();
    change(p);
    await writeJson(postingFile, p);
  });
