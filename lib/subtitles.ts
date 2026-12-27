import fs from "fs";
import path from "path";
import opentype from "opentype.js";
import type { Layout, Word } from "./types";

export const W = 1080, H = 1920;
export const FONTS_DIR = path.join(process.cwd(), "fonts");
const FONT = "Montserrat ExtraBold";
/** Height of the camera panel in the split layout. */
export const CAM_H = 700;

let font: opentype.Font | null = null;
function measure(text: string, size: number): number {
  if (!font) {
    const buf = fs.readFileSync(path.join(FONTS_DIR, "Montserrat-ExtraBold.ttf"));
    font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  }
  // libass sizes a font by its Windows line height rather than its em square.
  const os2 = font.tables.os2 as unknown as { usWinAscent: number; usWinDescent: number };
  return font.getAdvanceWidth(text, (size * font.unitsPerEm) / (os2.usWinAscent + os2.usWinDescent));
}

const time = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};
const clean = (t: string) => t.replace(/[{}\\]/g, "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+/g, " ").trim();
/** #RRGGBB to ASS's &HBBGGRR&. */
const colour = (hex: string) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();

/** Two to three words at a time, never running across a pause or a full stop. */
export function groupWords(words: Word[]): Word[][] {
  const groups: Word[][] = [];
  let cur: Word[] = [];
  for (const w of words) {
    const prev = cur[cur.length - 1];
    const chars = cur.reduce((n, x) => n + x.text.length + 1, 0) + w.text.length;
    if (prev && (cur.length >= 3 || chars > 17 || w.start - prev.end > 0.45 || /[.?!,]$/.test(prev.text))) {
      groups.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

/** Splits a hook over at most two lines of similar width, shrinking only if it must. */
export function fitHook(text: string, maxWidth = 880): { lines: string[]; size: number } {
  const words = clean(text).split(" ").filter(Boolean);
  for (let size = 74; size >= 44; size -= 3) {
    if (measure(words.join(" "), size) <= maxWidth * 0.75) return { lines: [words.join(" ")], size };
    let best: { lines: string[]; width: number } | null = null;
    for (let i = 1; i < words.length; i++) {
      const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
      const width = Math.max(...lines.map((l) => measure(l, size)));
      if (!best || width < best.width) best = { lines, width };
    }
    if (best && best.width <= maxWidth) return { lines: best.lines, size };
  }
  return { lines: [words.join(" ")], size: 40 };
}

function roundedRect(w: number, h: number, r: number): string {
  const k = r * 0.45;
  const n = Math.round;
  return [
    `m ${n(r)} 0`, `l ${n(w - r)} 0`, `b ${n(w - k)} 0 ${n(w)} ${n(k)} ${n(w)} ${n(r)}`,
    `l ${n(w)} ${n(h - r)}`, `b ${n(w)} ${n(h - k)} ${n(w - k)} ${n(h)} ${n(w - r)} ${n(h)}`,
    `l ${n(r)} ${n(h)}`, `b ${n(k)} ${n(h)} 0 ${n(h - k)} 0 ${n(h - r)}`,
    `l 0 ${n(r)}`, `b 0 ${n(k)} ${n(k)} 0 ${n(r)} 0`,
  ].join(" ");
}

export interface TextOptions { words: Word[]; hook: string; duration: number; layout: Layout; emphasis: string[]; accent: string; credit: string }

/** Everything written on screen. The platform's own buttons cover the top 150px, bottom 370px and right 120px, so nothing goes there. */
export function buildAss(o: TextOptions): string {
  const captionY = o.layout === "fit" ? 1400 : 1320;
  const hookY = o.layout === "split" ? CAM_H : 300;
  const events: string[] = [];
  const add = (layer: number, from: number, to: number, style: string, text: string) => {
    if (to > from) events.push(`Dialogue: ${layer},${time(from)},${time(to)},${style},,0,0,0,,${text}`);
  };

  const strong = new Set(o.emphasis.flatMap((e) => e.toLowerCase().split(/\s+/)).map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")));
  const groups = groupWords(o.words.filter((w) => clean(w.text) && w.start < o.duration));
  groups.forEach((g, gi) => {
    const nextStart = groups[gi + 1]?.[0].start ?? o.duration;
    const groupEnd = Math.min(o.duration, nextStart, g[g.length - 1].end + 0.35);
    const texts = g.map((w) => clean(w.text).toUpperCase().replace(/[.,]+$/, ""));
    const isStrong = g.map((w) => strong.has(w.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")));
    const base = isStrong.some(Boolean) ? 112 : 98;
    const size = Math.floor(Math.min(base, (base * 900) / measure(texts.join(" "), base)));
    g.forEach((w, i) => {
      const to = i + 1 < g.length ? g[i + 1].start : groupEnd;
      const line = texts.map((t, j) => (j === i || isStrong[j] ? `{\\c${colour(o.accent)}}${t}{\\c&HFFFFFF&}` : t)).join(" ");
      const pop = i === 0 ? "\\fscx82\\fscy82\\t(0,90,\\fscx100\\fscy100)" : "";
      add(2, w.start, to, "Caption", `{\\an5\\pos(${W / 2 - 20},${captionY})\\fs${size}${pop}}${line}`);
    });
  });

  if (clean(o.hook)) {
    const { lines, size } = fitHook(o.hook);
    const until = Math.min(4, o.duration * 0.45);
    const lineH = size * 1.04;
    const boxW = Math.max(...lines.map((l) => measure(l, size))) + 76;
    const boxH = lineH * lines.length + 44;
    const x = (W - boxW) / 2, y = hookY - boxH / 2;
    const fade = "\\fad(0,160)";
    add(3, 0, until, "Hook", `{\\an7\\pos(${x.toFixed(0)},${y.toFixed(0)})\\bord0\\shad0\\c&HFFFFFF&${fade}\\p1}${roundedRect(boxW, boxH, 26)}{\\p0}`);
    lines.forEach((l, i) => add(4, 0, until, "Hook", `{\\an5\\pos(${W / 2},${(y + 22 + lineH * (i + 0.5)).toFixed(0)})\\fs${size}${fade}}${l}`));
  }
  if (clean(o.credit)) add(1, 0, o.duration, "Credit", `{\\an5\\pos(${W / 2 - 20},1490)}${clean(o.credit)}`);

  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,${FONT},98,&H00FFFFFF,&H00FFFFFF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,8,3,5,0,0,0,1
Style: Hook,${FONT},70,&H00141414,&H00141414,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
Style: Credit,${FONT},42,&H30FFFFFF,&H00FFFFFF,&H60101010,&H00000000,0,0,0,0,100,100,0,0,1,3,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join("\n")}
`;
}
