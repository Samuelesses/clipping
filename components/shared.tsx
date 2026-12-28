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

export const video = (c: ClipView) => `/api/clips/${c.id}/video?v=${c.version}`;
export const poster = (c: ClipView) => `/api/clips/${c.id}/poster?v=${c.version}`;
/** Clips made before summaries existed only have a note meant for the model, so show the description instead. */
export const about = (c: ClipView) => (/^(Something happens around|Clipped by \d)/.test(c.reason) ? c.description : c.reason);
export const viewsOf = (c: ClipView) => c.youtube?.result?.views ?? c.youtube?.latest?.views ?? 0;
/** Every upload of one clip, repeats included. */
export const uploadsOf = (id: string, clips: ClipView[]) => clips.filter((c) => (c.id === id || c.copyOf === id) && (c.youtube || c.rush || c.auto));

export function Switch({ on, change, children, note }: { on: boolean; change: (on: boolean) => void; children: React.ReactNode; note?: string }) {
  return <label className="switch"><span>{children}{note && <small>{note}</small>}</span><input type="checkbox" role="switch" checked={on} onChange={(e) => change(e.target.checked)} /></label>;
}

/** The whole stream at a glance: how exciting each part was, and where each clip came from. */
export function Heat({ project, clips, onPick }: { project: Project; clips: ClipView[]; onPick: (id: string) => void }) {
  const heat = project.heat, total = project.source.duration ?? 0;
  if (!heat || !total) return null;
  const inClip = (i: number) => clips.some((c) => { const t = ((i + 0.5) / heat.length) * total; return c.decision !== "rejected" && t >= c.sourceStart - total / heat.length && t <= c.sourceStart + c.plan.end - c.plan.start + total / heat.length; });
  return (
    <div className="heat">
      <svg viewBox={`0 0 ${heat.length} 40`} preserveAspectRatio="none" role="img" aria-label="Interest across the stream">
        {heat.map((v, i) => { const h = Math.max(1.4, v * 40); return <rect key={i} className={inClip(i) ? "used" : ""} x={i + 0.14} width={0.72} y={40 - h} height={h} />; })}
      </svg>
      {clips.map((c) => {
        const at = (c.sourceStart / total) * 100;
        return (
          <button key={c.id} className={`pin ${c.decision}`} style={{ left: `${at}%` }} onClick={() => onPick(c.id)} aria-label={`${c.title}, at ${clock(c.sourceStart)}`}>
            {c.status === "ready" && <span className={`peek ${at > 80 ? "left" : at < 12 ? "right" : ""}`}><img src={poster(c)} alt="" loading="lazy" /><b>{clock(c.sourceStart)}</b></span>}
          </button>
        );
      })}
      <div className="ends"><span>0:00</span><span>{clock(total)}</span></div>
    </div>
  );
}
