import assert from "node:assert/strict";
import { test } from "node:test";
import { postingOrder } from "../lib/copies";
import { alreadyClipped, fromReactions, fromViewerClips, overlap, rank, regionsFor } from "../lib/detect";
import { snap, validCam } from "../lib/editor";
import { allowance, nextSlot, pickWinner } from "../lib/publisher";
import { clearOfCam, cropTo, lengthOf, mapTime, mapWords, tighten } from "../lib/render";
import { buildSignals, excitement, peaks } from "../lib/signals";
import { fitHook, groupWords } from "../lib/subtitles";
import { cleanWords } from "../lib/transcribe";
import { parseDuration } from "../lib/twitch";
import { onlyNew } from "../lib/versions";
import { DEFAULT_SETTINGS, type Clip } from "../lib/types";

const say = (text: string, start: number, step = 0.3) => text.split(" ").map((t, i) => ({ text: t, start: start + i * step, end: start + i * step + step * 0.9 }));

test("reads Twitch durations", () => {
  assert.equal(parseDuration("3h8m33s"), 11313);
  assert.equal(parseDuration("3m21s"), 201);
  assert.equal(parseDuration("1h0m5s"), 3605);
});

test("constant loudness is not excitement, a sudden shout is", () => {
  const db = new Array(600).fill(-20);
  assert.ok(excitement(db).every((v) => v === 0));
  db[300] = -5;
  assert.ok(excitement(db)[300] > 0.9);
});

test("viewer clips outweigh noise when picking moments", () => {
  const db = new Array(3000).fill(-30);
  for (let i = 1000; i < 1005; i++) db[i] = -10;
  const s = buildSignals(db, [{ at: 2000, views: 50000, title: "" }, { at: 2003, views: 900, title: "" }], [], 3000);
  assert.ok(Math.abs(peaks(s.heat, 1)[0] - 2000) < 15);
  const found = fromReactions(s.heat, 5);
  assert.equal(found.length, 2);
  assert.ok(found.every((c) => c.end - c.start <= 60));
});

test("regions cover the whole stream", () => {
  const r = regionsFor(8 * 3600);
  assert.equal(r[0].start, 0);
  assert.equal(r[r.length - 1].end, 8 * 3600);
  for (let i = 1; i < r.length; i++) assert.ok(r[i].start < r[i - 1].end);
});

test("the same moment is only kept once", () => {
  const heat = new Array(200).fill(0);
  const kept = rank([{ start: 0, end: 30, what: "a", score: 60 }, { start: 5, end: 32, what: "b", score: 80 }, { start: 100, end: 130, what: "c", score: 50 }], heat);
  assert.deepEqual(kept.map((k) => k.what), ["b", "c"]);
  assert.equal(overlap({ start: 0, end: 10 }, { start: 20, end: 30 }), 0);
});

test("silences go, but loud gaps and the last reaction stay", () => {
  const words = [...say("one two three four", 1), ...say("five six seven eight", 6), ...say("nine ten", 12)];
  const plan = { start: 1, end: 16, words, cuts: true, punchIns: [] };
  const quiet = Array.from({ length: 170 }, (_, i) => (words.some((w) => i / 10 >= w.start - 0.1 && i / 10 <= w.end) ? -15 : -50));
  const cut = tighten(plan, quiet, 10);
  assert.equal(cut.length, 3);
  assert.equal(cut[2].end, 16);
  assert.ok(lengthOf(cut) < 10);
  assert.equal(tighten(plan, new Array(170).fill(-15), 10).length, 1);
  assert.equal(tighten({ ...plan, cuts: false }, quiet, 10).length, 1);
  assert.equal(mapTime(6, cut).toFixed(2), (cut[0].end - 1 + 0.12).toFixed(2));
  const mapped = mapWords(words, cut);
  assert.equal(mapped.length, words.length);
  for (let i = 1; i < mapped.length; i++) assert.ok(mapped[i].start >= mapped[i - 1].start);
});

test("cuts never land inside a word", () => {
  const words = say("this is a test of the cutting", 10, 0.5);
  const r = snap(10.7, 12.2, words, 60);
  assert.ok(r.start <= 10.5 && r.start > 10.3);
  assert.ok(r.end - r.start >= 8.99);
  assert.ok(snap(0, 200, [], 300).end - snap(0, 200, [], 300).start < 60);
});

test("crops stay inside the picture and keep their shape", () => {
  const p = { width: 1920, height: 1080, fps: 60, duration: 1, audio: true };
  for (const focus of [0, 0.3, 1]) {
    const [w, h, x, y] = cropTo(p, { x: 0, y: 0, w: 1, h: 1 }, 9 / 16, focus).slice(5).split(":").map(Number);
    assert.ok(x >= 0 && x + w <= 1920 && y + h <= 1080);
    assert.ok(Math.abs(w / h - 9 / 16) < 0.01);
  }
  const cam = { x: 0, y: 0.7, w: 0.27, h: 0.3 };
  assert.ok(clearOfCam(p, cam, 1080 / 1220, 0.5) - (1080 / 1220) * (1080 / 1920) / 2 >= 0.269);
  assert.equal(clearOfCam(p, cam, 1080 / 1220, 0.75), 0.75);
  assert.equal(validCam({ x: 0, y: 0, w: 0.9, h: 0.9 }), null);
  assert.equal(validCam({ x: 0.9, y: 0.9, w: 0.3, h: 0.3 }), null);
});

test("viewer clips of the same moment are grouped and ranked", () => {
  const c = fromViewerClips([{ at: 100, views: 500, title: "a" }, { at: 110, views: 90000, title: "b" }, { at: 900, views: 2000, title: "c" }, { at: 3, views: 10, title: "d" }], 1000);
  assert.equal(c.length, 3);
  assert.match(c[0].what, /2 viewers, 90500 views/);
  assert.equal(alreadyClipped(c[0], [{ start: 90, end: 120 }]), true);
  assert.equal(alreadyClipped(c[0], [{ start: 40, end: 70 }]), false);
  assert.ok(c[0].start < 100 && c[0].end > 110 && c.every((x) => x.start >= 0 && x.end <= 1000));
});

test("captions break at pauses and hooks fit", () => {
  const g = groupWords([...say("no way he did that.", 0), ...say("what", 5)]);
  assert.ok(g.every((x) => x.length <= 3));
  assert.equal(g[g.length - 1].length, 1);
  assert.ok(fitHook("He bet everything he had on one last spin").lines.length <= 2);
});

test("transcript junk is dropped", () => {
  const w = ["[Music", "playing]", "you", "you", "you", "you", "you", "hello", "♪", "."].map((text, i) => ({ text, start: i, end: i + 0.5 }));
  assert.deepEqual(cleanWords(w).map((x) => x.text).slice(-1), ["hello"]);
  assert.equal(cleanWords(w).filter((x) => x.text === "you").length, 3);
});

const DAY = 86_400_000;
const posting = { lastUploadAt: 0, pausedUntil: 0, pauseReason: "", rampStart: 0, statsAt: 0, lastTiktokAt: 0, ceiling: 100 };

test("uploads build up and respect the limits", () => {
  const now = new Date(2026, 11, 28, 12).getTime();
  assert.equal(allowance(DEFAULT_SETTINGS, posting, now), 10);
  assert.equal(allowance(DEFAULT_SETTINGS, { ...posting, rampStart: now - 3 * DAY }, now), 25);
  assert.equal(allowance(DEFAULT_SETTINGS, { ...posting, rampStart: now - 60 * DAY }, now), 50);
  assert.equal(allowance(DEFAULT_SETTINGS, { ...posting, rampStart: now - 60 * DAY, ceiling: 15 }, now), 15);
  assert.equal(nextSlot(DEFAULT_SETTINGS, posting, [], now), now);
  assert.equal(new Date(nextSlot(DEFAULT_SETTINGS, posting, [], new Date(2026, 11, 28, 23, 30).getTime())).getHours(), 9);
  assert.equal(new Date(nextSlot(DEFAULT_SETTINGS, posting, [], new Date(2026, 11, 28, 23, 30).getTime())).getDate(), 29);
  const full = Array.from({ length: 10 }, (_, i) => now - i * 60_000);
  assert.ok(nextSlot(DEFAULT_SETTINGS, posting, full, now) > now);
});

test("the winner is judged fairly", () => {
  const clip = (id: string, views: number, watched: number | null, hours = 48) => ({ id, youtube: { state: "posted", postedAt: 0, result: { at: hours * 3_600_000, views, likes: 0, watched, score: 0 } } }) as unknown as Clip;
  assert.equal(pickWinner([clip("a", 100, null), clip("b", 300, 20)], 48)?.id, "b");
  assert.equal(pickWinner([clip("a", 280, 95), clip("b", 300, 40)], 48)?.id, "a");
  assert.equal(pickWinner([clip("a", 300, null), clip("b", 400, null, 96)], 48)?.id, "a");
  assert.equal(pickWinner([clip("a", 0, null)], 48), null);
});

test("repeat uploads never share a title or description", () => {
  const v = (title: string, description: string) => ({ title, description, hashtags: ["#a b", ""] });
  const out = onlyNew([v("One last spin!", "New"), v("Fresh", "Used."), v("Fresh", "Also new"), v("fresh?", "Third"), v("", "x")], [{ title: "one last spin", description: "used" }]);
  assert.deepEqual(out, [{ title: "Fresh", description: "Also new", hashtags: ["ab"] }]);
});

test("every clip gets its first post before any gets its second", () => {
  const c = (id: string, score: number, copyOf?: string, postedAt?: number) => ({ id, score, copyOf, projectId: id[0], ...(postedAt ? { youtube: { state: "posted", postedAt } } : {}) }) as unknown as Clip;
  const all = [c("a1", 90, undefined, 5), c("a2", 90, "a1"), c("b1", 70), c("b2", 70, "b1"), c("c1", 60)];
  assert.deepEqual(postingOrder(all.filter((x) => !x.youtube), all).map((x) => x.id), ["b1", "b2", "c1", "a2"]);
});
