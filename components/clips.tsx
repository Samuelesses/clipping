"use client";
import { useEffect, useRef, useState } from "react";
import type { Project } from "@/lib/types";
import { clock, compact, Heat, length, type ClipView, type Send, type State } from "./shared";

/** Every upload of one clip, repeats included. */
const uploadsOf = (id: string, clips: ClipView[]) => clips.filter((c) => (c.id === id || c.copyOf === id) && (c.youtube || c.rush));

export function Clips({ state: full, send, go }: { state: State; send: Send; go: (v: "streams") => void }) {
  const state = { ...full, clips: full.clips.filter((c) => !c.copyOf) };
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<"pending" | "approved" | "all">("pending");
  const current = state.clips.find((c) => c.id === open);
  const count = (d: string) => state.clips.filter((c) => c.decision === d).length;

  if (!state.projects.length && !state.clips.length) {
    return <main className="page"><div className="empty"><h2>No clips yet</h2><p>Pick a stream and the best moments will show up here.</p><button className="primary" onClick={() => go("streams")}>Find a stream</button></div></main>;
  }
  return (
    <main className="page">
      <div className="bar">
        <h1>Clips</h1>
        <div className="segments" role="group" aria-label="Show">
          <button aria-pressed={filter === "pending"} onClick={() => setFilter("pending")}>To review {count("pending")}</button>
          <button aria-pressed={filter === "approved"} onClick={() => setFilter("approved")}>Approved {count("approved")}</button>
          <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All</button>
        </div>
      </div>
      {state.projects.map((p) => <Stream key={p.id} project={p} every={full.clips} all={state.clips.filter((c) => c.projectId === p.id)} filter={filter} send={send} open={setOpen} />)}
      {current && <Editor key={current.id} clip={current} uploads={uploadsOf(current.id, full.clips)} youtube={state.connected.youtube} send={send} close={() => setOpen(null)} />}
    </main>
  );
}

function Stream({ project: p, every, all, filter, send, open }: { project: Project; every: ClipView[]; all: ClipView[]; filter: string; send: Send; open: (id: string) => void }) {
  const [log, setLog] = useState(false);
  const [sure, setSure] = useState(false);
  const shown = all.filter((c) => filter === "all" || c.decision === filter).sort((a, b) => b.score - a.score);
  const pending = all.filter((c) => c.decision === "pending" && c.status === "ready");
  const busy = p.status === "running" || p.status === "queued";
  return (
    <section className="source">
      <header>
        <div>
          <h2>{p.source.title || p.source.url}</h2>
          <p className="muted">{p.source.channel}{p.source.duration ? `, ${length(p.source.duration)}` : ""}{p.viewerClips ? `, clipped ${compact(p.viewerClips)} times by viewers` : ""}</p>
        </div>
        <div className="group">
          {pending.length > 1 && <button onClick={() => Promise.all(pending.map((c) => send(`/api/clips/${c.id}`, { decision: "approved" }, "PATCH")))}>Approve all {pending.length}</button>}
          {p.status === "error" && <button className="primary" onClick={() => send(`/api/projects/${p.id}`, {})}>Retry</button>}
          <button className="quiet" aria-expanded={log} onClick={() => setLog(!log)}>Details</button>
          <button className="quiet" onBlur={() => setSure(false)} onClick={() => (sure ? send(`/api/projects/${p.id}`, undefined, "DELETE") : setSure(true))}>{sure ? "Delete stream and clips?" : "Delete"}</button>
        </div>
      </header>
      <Heat project={p} clips={all} onPick={open} />
      {p.status === "error" ? <p className="notice bad">{p.error}</p> : (
        <div className="status" aria-live="polite">
          <span>{p.stage}{p.status === "running" && p.progress !== null ? ` ${Math.round(p.progress * 100)}%` : ""}</span>
          {busy && <progress max={1} value={p.status === "running" && p.progress !== null ? p.progress : p.status === "queued" ? 0 : undefined} />}
        </div>
      )}
      {p.heat && p.status !== "error" && <More project={p} send={send} />}
      {log && <ol className="log">{p.log.map((l, i) => <li key={i}>{l}</li>)}</ol>}
      {shown.length > 0 && <ul className="clips">{shown.map((c) => <li key={c.id}><Tile clip={c} uploads={uploadsOf(c.id, every)} send={send} open={() => open(c.id)} /></li>)}</ul>}
    </section>
  );
}

/** Carries on down the list of moments already found, so nothing is downloaded or picked twice. */
function More({ project: p, send }: { project: Project; send: Send }) {
  const [count, setCount] = useState("5");
  const [busy, setBusy] = useState(false);
  const n = Math.max(1, Math.min(50, Math.round(Number(count)) || 1));
  if (p.status === "done" && p.left === 0) return <p className="muted more">Every moment found in this stream has been tried.</p>;
  return (
    <form className="more group" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await send(`/api/projects/${p.id}`, { more: n }); setBusy(false); }}>
      <label>Make <input type="number" min={1} max={50} value={count} onChange={(e) => setCount(e.target.value)} onBlur={() => setCount(String(n))} /> more</label>
      <button disabled={busy}>{n === 1 ? "Make 1 more clip" : `Make ${n} more clips`}</button>
      {p.left !== undefined && p.status === "done" && <span className="muted">{compact(p.left)} moment{p.left === 1 ? "" : "s"} left to try</span>}
    </form>
  );
}

function Tile({ clip: c, uploads, send, open }: { clip: ClipView; uploads: ClipView[]; send: Send; open: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const ready = c.status === "ready";
  return (
    <article className={`tile ${c.decision}`}>
      <button className="screen" onClick={open} aria-label={`Open “${c.hook}”`} onMouseEnter={() => void video.current?.play().catch(() => {})} onMouseLeave={() => { if (video.current) { video.current.pause(); video.current.currentTime = 0; } }}>
        {ready ? <video ref={video} src={`/api/clips/${c.id}/video?v=${c.version}`} poster={`/api/clips/${c.id}/poster?v=${c.version}`} muted loop playsInline preload="none" /> : <span className="wait">{c.status === "rendering" ? "Rendering" : "Didn’t render"}</span>}
        <span className="score" title="Score out of 100">{c.score}</span>
        {ready && <span className="len">{clock(c.duration)}</span>}
      </button>
      <h3>{c.title}</h3>
      {c.youtube?.state === "posted" ? <p className="muted">On YouTube{uploads.length > 1 ? ` ${uploads.filter((u) => u.youtube?.state === "posted").length} times` : ""}{uploads.some((u) => u.youtube?.latest) ? `, ${compact(uploads.reduce((n, u) => n + (u.youtube?.latest?.views ?? 0), 0))} views` : ""}</p> : (
        <div className="choose">
          <button aria-pressed={c.decision === "approved"} disabled={!ready} onClick={() => send(`/api/clips/${c.id}`, { decision: c.decision === "approved" ? "pending" : "approved" }, "PATCH")}>{c.decision === "approved" ? "Approved" : "Approve"}</button>
          <button className="quiet" aria-pressed={c.decision === "rejected"} onClick={() => send(`/api/clips/${c.id}`, { decision: c.decision === "rejected" ? "pending" : "rejected" }, "PATCH")}>{c.decision === "rejected" ? "Rejected" : "Reject"}</button>
        </div>
      )}
    </article>
  );
}

const SCORES = [["hook", "Hook"], ["payoff", "Payoff"], ["emotion", "Reaction"], ["standalone", "Makes sense alone"], ["visual", "Picture"]] as const;
const LAYOUTS = [["split", "Camera on top"], ["focus", "Fill the screen"], ["fit", "Show the full width"]] as const;

function Editor({ clip: c, uploads, youtube, send, close }: { clip: ClipView; uploads: ClipView[]; youtube: string | null; send: Send; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [f, set] = useState({ hook: c.hook, title: c.title, description: c.description, layout: c.plan.layout, cuts: c.plan.cuts, start: c.plan.start, end: c.plan.end });
  useEffect(() => { dialog.current?.showModal(); }, []);
  const posted = c.youtube?.state === "posted";
  const redraw = f.hook !== c.hook || f.layout !== c.plan.layout || f.cuts !== c.plan.cuts || f.start !== c.plan.start || f.end !== c.plan.end;
  const changed = redraw || f.title !== c.title || f.description !== c.description;
  const nudge = (k: "start" | "end", by: number) => set({ ...f, [k]: Math.max(0, Math.round((f[k] + by) * 100) / 100) });
  return (
    <dialog ref={dialog} className="editor" onClose={close} onClick={(e) => e.target === dialog.current && dialog.current?.close()}>
      <div className="inner">
        <div className="player">{c.status === "ready" ? <video src={`/api/clips/${c.id}/video?v=${c.version}`} controls autoPlay loop playsInline /> : <span className="wait">{c.status === "rendering" ? "Rendering" : c.error}</span>}</div>
        <form onSubmit={async (e) => { e.preventDefault(); await send(`/api/clips/${c.id}`, { ...f, render: redraw || c.status === "failed" }, "PATCH"); }}>
          <div className="bar"><h2>Edit clip</h2><button type="button" className="quiet" onClick={() => dialog.current?.close()}>Close</button></div>
          <p className="muted">{c.reason}</p>
          <dl className="scores">{SCORES.map(([k, l]) => <div key={k}><dt>{l}</dt><dd><meter min={0} max={10} value={c.scores[k]} />{c.scores[k]}</dd></div>)}</dl>
          <fieldset disabled={posted}>
            <label>Hook on screen<input value={f.hook} maxLength={90} onChange={(e) => set({ ...f, hook: e.target.value })} /></label>
            <label>YouTube title<input value={f.title} maxLength={95} required onChange={(e) => set({ ...f, title: e.target.value })} /></label>
            <label>Description<textarea rows={2} value={f.description} onChange={(e) => set({ ...f, description: e.target.value })} /></label>
            <label>Layout<select value={f.layout} onChange={(e) => set({ ...f, layout: e.target.value as typeof f.layout })}>{LAYOUTS.map(([v, l]) => <option key={v} value={v} disabled={v === "split" && !c.plan.hasCam}>{l}</option>)}</select></label>
            <div className="trim">
              {(["start", "end"] as const).map((k) => <div key={k}><span>{k === "start" ? "Starts" : "Ends"}</span><button type="button" onClick={() => nudge(k, -0.5)}>½s earlier</button><button type="button" onClick={() => nudge(k, 0.5)}>½s later</button><output>{f[k] === c.plan[k] ? "" : `${f[k] > c.plan[k] ? "+" : "−"}${Math.abs(f[k] - c.plan[k]).toFixed(1)}s`}</output></div>)}
            </div>
            <label className="check"><input type="checkbox" checked={f.cuts} onChange={(e) => set({ ...f, cuts: e.target.checked })} />Cut out silences</label>
          </fieldset>
          <div className="group">
            {!posted && <button className="primary" disabled={(!changed && c.status !== "failed") || c.status === "rendering"}>{redraw || c.status === "failed" ? "Save and render" : "Save"}</button>}
            {c.status === "ready" && <a className="button" href={`/api/clips/${c.id}/video?download`}>Download</a>}
          </div>
          {c.status === "ready" && <Upload clip={c} uploads={uploads} youtube={youtube} send={send} unsaved={changed} />}
        </form>
      </div>
    </dialog>
  );
}

function Upload({ clip: c, uploads, youtube, send, unsaved }: { clip: ClipView; uploads: ClipView[]; youtube: string | null; send: Send; unsaved: boolean }) {
  const [times, setTimes] = useState("1");
  const [busy, setBusy] = useState(false);
  const n = Math.max(1, Math.min(50, Math.round(Number(times)) || 1));
  const done = uploads.filter((u) => u.youtube?.state === "posted").length;
  const left = uploads.filter((u) => u.rush && (!u.youtube || u.youtube.state === "uploading")).length;
  const failed = uploads.filter((u) => u.youtube?.state === "failed").length;
  const upload = async () => { setBusy(true); await send(`/api/clips/${c.id}`, { action: "upload", times: n }); setBusy(false); };
  return (
    <section className="upload">
      <h3>Upload now</h3>
      <div className="group">
        <label>Upload <input type="number" min={1} max={50} value={times} onChange={(e) => setTimes(e.target.value)} onBlur={() => setTimes(String(n))} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} /> {n === 1 ? "time" : "times"}</label>
        <button type="button" className="primary" disabled={!youtube || busy || unsaved || left > 0} onClick={upload}>{n === 1 ? "Upload to YouTube" : `Upload ${n} times to YouTube`}</button>
        <button type="button" disabled={unsaved || c.tiktokTest?.state === "running"} onClick={() => send(`/api/clips/${c.id}`, { action: "tiktok-test" })}>Test TikTok</button>
      </div>
      <p className="muted" aria-live="polite">
        {!youtube ? "Connect YouTube in Settings to upload." : unsaved ? "Save your changes first." : left > 0 ? `${done} uploaded, ${left} to go.` : done > 0 ? `Uploaded ${done === 1 ? "once" : `${done} times`}.` : `Goes public on ${youtube} straight away.`}
        {failed > 0 && ` ${failed} failed, see Posting.`}
        {left > 0 && <> <button type="button" className="link" onClick={() => send("/api/posting", { action: "stop" })}>Stop</button></>}
      </p>
      {c.tiktokTest && <p className="notice">{c.tiktokTest.message}</p>}
    </section>
  );
}
