import fs from "fs/promises";
import { clipFile, get, list, newId, posterFile, put, update, withLock } from "./store";
import type { Clip } from "./types";
import { writeVersions } from "./versions";

/** "rush" goes up straight away, "auto" waits for its slot in the posting schedule. */
export type Mode = "rush" | "auto";

/**
 * Lines a clip up to be posted several times. Every post gets its own title, description and
 * hashtags, so each one is a real test of what makes people watch.
 */
export async function lineUp(id: string, times: number, mode: Mode): Promise<void> {
  await withLock(`versions/${id}`, async () => {
    const clip = await get("clips", id);
    if (!clip || clip.status !== "ready") throw new Error("That clip isn't ready to upload.");
    const all = await list("clips");
    const family = all.filter((c) => c.id === id || c.copyOf === id);
    const first = !clip.youtube && !clip.rush && !clip.auto;
    const copies = first ? times - 1 : times;
    // Written before anything is queued, so a problem here never leaves half the uploads behind.
    const versions = copies ? await writeVersions(clip, copies, family.map((c) => ({ title: c.title, description: c.description, views: c.youtube?.latest?.views ?? null })), all) : [];
    if (first) await update("clips", id, (c) => { c.decision = "approved"; c[mode] = true; });
    for (const [i, v] of versions.entries()) {
      const copy: Clip = { ...clip, ...v, id: newId(), copyOf: id, decision: "approved", rush: false, auto: false, [mode]: true, createdAt: Date.now() + i };
      delete copy.youtube;
      delete copy.tiktokTest;
      for (const [from, to] of [[clipFile(id), clipFile(copy.id)], [posterFile(id), posterFile(copy.id)]]) await fs.link(from, to).catch(() => fs.copyFile(from, to));
      await put("clips", copy);
    }
  });
}

/** First posts of every clip come before second posts of any, best scores first. */
export function postingOrder(waiting: Clip[], all: Clip[]): Clip[] {
  const family = (c: Clip) => c.copyOf ?? c.id;
  const posted = new Map<string, number>();
  for (const c of all) if (c.youtube?.postedAt) posted.set(family(c), (posted.get(family(c)) ?? 0) + 1);
  const latest = all.filter((c) => c.youtube?.postedAt).sort((a, b) => b.youtube!.postedAt! - a.youtube!.postedAt!)[0];
  const same = (c: Clip) => Number(Boolean(latest) && c.projectId === latest.projectId);
  return [...waiting].sort((a, b) => (posted.get(family(a)) ?? 0) - (posted.get(family(b)) ?? 0) || same(a) - same(b) || b.score - a.score);
}
