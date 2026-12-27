"use client";
import type { Batch, Clip, Layout, Project, Settings } from "@/lib/types";

export type ClipView = Omit<Clip, "plan" | "sectionFile"> & { plan: { start: number; end: number; layout: Layout; cuts: boolean; hasCam: boolean } };
export interface State {
  projects: Project[]; clips: ClipView[]; batches: Batch[]; settings: Settings;
  connected: { openai: boolean; openaiHint: string | null; whisper: boolean; twitch: boolean; youtubeClient: boolean; youtube: string | null };
  posting: { allowance: number; today: number; next: number; paused: string };
}
export type Send = (path: string, body?: unknown, method?: string) => Promise<boolean>;

export const compact = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
export const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`;
};
export const length = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.round(s / 60)}m`);
export function ago(t: string | number) {
  const mins = Math.round((Date.now() - new Date(t).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return mins < 60 * 48 ? "yesterday" : `${Math.round(mins / 1440)} days ago`;
}
export const when = (t: number) => {
  const d = new Date(t), time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
};

/** The whole stream at a glance: how exciting each part was, and where the clips came from. */
export function Heat({ project, clips, onPick }: { project: Project; clips: ClipView[]; onPick: (id: string) => void }) {
  const heat = project.heat, total = project.source.duration ?? 0;
  if (!heat || !total) return null;
  return (
    <div className="heat">
      <svg viewBox={`0 0 ${heat.length} 40`} preserveAspectRatio="none" role="img" aria-label="Interest across the stream">
        {heat.map((v, i) => <rect key={i} x={i + 0.12} width={0.76} y={40 - Math.max(1.5, v * 40)} height={Math.max(1.5, v * 40)} />)}
      </svg>
      {clips.map((c) => (
        <button key={c.id} className={`pin ${c.decision}`} style={{ left: `${(c.sourceStart / total) * 100}%` }} onClick={() => onPick(c.id)} aria-label={`${c.hook}, at ${clock(c.sourceStart)}`} title={`${clock(c.sourceStart)}  ${c.hook}`} />
      ))}
      <div className="ends"><span>0:00</span><span>{clock(total)}</span></div>
    </div>
  );
}
