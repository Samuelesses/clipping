"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "@/lib/types";
import { Icon } from "./icons";
import { about, clock, compact, Heat, length, poster, uploadsOf, video, viewsOf, type ClipView, type Send, type State } from "./shared";

const SCORES = [["hook", "Hook"], ["payoff", "Payoff"], ["emotion", "Reaction"], ["standalone", "Makes sense alone"], ["visual", "Picture"]] as const;

function Scores({ clip: c }: { clip: ClipView }) {
  return <dl className="scores">{SCORES.map(([k, l]) => <div key={k}><dt>{l}</dt><dd><span style={{ width: `${c.scores[k] * 10}%` }} /></dd><b>{Math.round(c.scores[k])}</b></div>)}</dl>;
}

export function Clips({ state: full, send, go }: { state: State; send: Send; go: (v: "streams" | "posting") => void }) {
  const clips = full.clips.filter((c) => !c.copyOf);
  const queue = clips.filter((c) => c.decision === "pending" && c.status === "ready").sort((a, b) => b.score - a.score);
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<"review" | "all">(queue.length ? "review" : "all");
  const current = clips.find((c) => c.id === open);

  if (!full.projects.length && !clips.length) {
    return <main className="page"><div className="empty"><h1>No clips yet</h1><p>Pick a stream and its best moments will show up here.</p><button className="primary" onClick={() => go("streams")}>Find a stream</button></div></main>;
  }
  return (
    <main className="page">
      <div className="bar">
        <h1>{tab === "review" ? "Review" : "All clips"}</h1>
        <div className="segments" role="group" aria-label="Show">
          <button aria-pressed={tab === "review"} onClick={() => setTab("review")}>Review {queue.length > 0 && <i>{queue.length}</i>}</button>
          <button aria-pressed={tab === "all"} onClick={() => setTab("all")}>All clips</button>
        </div>
      </div>
      {tab === "review"
        ? <Review queue={queue} state={full} send={send} edit={setOpen} blocked={Boolean(open)} all={() => setTab("all")} go={go} />
        : full.projects.map((p) => <Stream key={p.id} project={p} every={full.clips} all={clips.filter((c) => c.projectId === p.id)} send={send} open={setOpen} />)}
      {current && <Editor key={current.id} clip={current} uploads={uploadsOf(current.id, full.clips)} youtube={full.connected.youtube} send={send} close={() => setOpen(null)} />}
    </main>
  );
}

/** One clip at a time, as big as it fits, with the decision on two keys. */
function Review({ queue, state, send, edit, blocked, all, go }: { queue: ClipView[]; state: State; send: Send; edit: (id: string) => void; blocked: boolean; all: () => void; go: (v: "posting") => void }) {
  const [at, setAt] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string; title: string; did: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const c = queue.find((x) => x.id === at) ?? queue[0];
  const index = c ? queue.indexOf(c) : -1;

  const decide = useCallback(async (decision: "approved" | "rejected") => {
    if (!c || busy) return;
    setBusy(true);
    const next = queue[index + 1] ?? queue[index - 1];
    if (await send(`/api/clips/${c.id}`, { decision }, "PATCH")) {
      setAt(next?.id ?? null);
      setUndo({ id: c.id, title: c.title, did: decision === "approved" ? "Approved" : "Rejected" });
    }
    setBusy(false);
  }, [c, busy, queue, index, send]);
  const takeBack = useCallback(async () => {
    if (!undo) return;
    if (await send(`/api/clips/${undo.id}`, { decision: "pending" }, "PATCH")) { setAt(undo.id); setUndo(null); }
  }, [undo, send]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (blocked || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, dialog")) return;
      const k = e.key.toLowerCase();
      if (k === "a") void decide("approved");
      else if (k === "r") void decide("rejected");
      else if (k === "u") void takeBack();
      else if (k === "e" && c) edit(c.id);
      else if ((k === "arrowdown" || k === "arrowright") && queue[index + 1]) setAt(queue[index + 1].id);
      else if ((k === "arrowup" || k === "arrowleft") && queue[index - 1]) setAt(queue[index - 1].id);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [blocked, decide, takeBack, edit, c, queue, index]);

  const last = undo && <p className="undo"><span>{undo.did} “{undo.title}”</span><button className="quiet" onClick={takeBack}><Icon name="undo" />Undo<kbd>U</kbd></button></p>;
  if (!c) {
    const busyStream = state.projects.some((p) => p.status === "running" || p.status === "queued");
    return <div className="empty"><h2>All reviewed</h2><p>{busyStream ? "More clips are on the way. They’ll appear here as they finish." : "Make more from a stream you’ve already searched, or pick a new one."}</p><div className="group"><button className="primary" onClick={all}>Make more clips</button><button onClick={() => go("posting")}>Go to posting</button></div>{last}</div>;
  }
  const from = state.projects.find((p) => p.id === c.projectId)?.source;
  return (
    <div className="review">
      <div className="phone"><Player key={`${c.id}-${c.version}`} clip={c} paused={blocked} /></div>
      <div className="verdict">
        <p className="origin">{from ? <><b>{from.channel}</b> at {clock(c.sourceStart)}</> : clock(c.sourceStart)}</p>
        <h2>{c.title}</h2>
        <p className="why">{about(c)}</p>
        <div className="total"><strong>{c.score}</strong><Scores clip={c} /></div>
        <div className="decide">
          <button className="yes" disabled={busy} onClick={() => decide("approved")}><Icon name="check" />Approve<kbd>A</kbd></button>
          <button className="no" disabled={busy} onClick={() => decide("rejected")}><Icon name="cross" />Reject<kbd>R</kbd></button>
          <button className="quiet" onClick={() => edit(c.id)}><Icon name="edit" />Edit or upload<kbd>E</kbd></button>
        </div>
        {last}
      </div>
      <ol className="reel" aria-label="Waiting for review">
        {queue.map((x) => <li key={x.id}><button aria-current={x.id === c.id} onClick={() => setAt(x.id)} aria-label={x.title}><img src={poster(x)} alt="" loading="lazy" /><b>{x.score}</b></button></li>)}
      </ol>
    </div>
  );
}

function Player({ clip: c, paused }: { clip: ClipView; paused: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (paused) return v.pause();
    // Browsers only allow sound after a click on the page. Until then, play it muted.
    v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
  }, [paused]);
  return <video ref={ref} src={video(c)} poster={poster(c)} controls loop playsInline />;
}

function Stream({ project: p, every, all, send, open }: { project: Project; every: ClipView[]; all: ClipView[]; send: Send; open: (id: string) => void }) {
  const [log, setLog] = useState(false);
  const [sure, setSure] = useState(false);
  const order = { approved: 0, pending: 0, rejected: 1 };
  const shown = [...all].sort((a, b) => order[a.decision] - order[b.decision] || b.score - a.score);
  const pending = all.filter((c) => c.decision === "pending" && c.status === "ready");
  const busy = p.status === "running" || p.status === "queued";
  return (
    <section className="source">
      <header>
        {p.source.thumbnail && <img className="still" src={p.source.thumbnail} alt="" />}
        <div className="about">
          <h2>{p.source.title || p.source.url}</h2>
          <p className="muted"><b>{p.source.channel}</b>{p.source.duration ? `, ${length(p.source.duration)}` : ""}{p.viewerClips ? `, clipped ${compact(p.viewerClips)} times by viewers` : ""}</p>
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
      {p.post && <p className="plan muted">Posting each clip {p.post.times === 1 ? "once" : `${p.post.times} times`}, {p.post.mode === "rush" ? "straight away" : "on your schedule"}. {every.filter((c) => c.projectId === p.id && c.youtube?.state === "posted").length} posted, {every.filter((c) => c.projectId === p.id && (c.rush || c.auto) && !c.youtube).length} waiting. <button className="link" onClick={() => send(`/api/projects/${p.id}`, { stopPosting: true })}>Stop posting</button></p>}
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
  const ref = useRef<HTMLVideoElement>(null);
  const ready = c.status === "ready";
  const posted = uploads.filter((u) => u.youtube?.state === "posted");
  const set = (decision: string) => send(`/api/clips/${c.id}`, { decision: c.decision === decision ? "pending" : decision }, "PATCH");
  return (
    <article className={`tile ${c.decision}`}>
      <button className="screen" onClick={open} aria-label={`Open “${c.title}”`} onMouseEnter={() => void ref.current?.play().catch(() => {})} onMouseLeave={() => { if (ref.current) { ref.current.pause(); ref.current.currentTime = 0; } }}>
        {ready ? <video ref={ref} src={video(c)} poster={poster(c)} muted loop playsInline preload="none" /> : <span className="wait">{c.status === "rendering" ? "Rendering" : "Didn’t render"}</span>}
        <span className="score" title="Score out of 100">{c.score}</span>
        {ready && <span className="len">{clock(c.duration)}</span>}
      </button>
      <h3>{c.title}</h3>
      {posted.length ? <p className="sent"><b>{compact(posted.reduce((n, u) => n + viewsOf(u), 0))}</b> views{posted.length > 1 ? ` from ${posted.length} uploads` : ""}</p> : (
        <div className="choose">
          <button className="yes" aria-pressed={c.decision === "approved"} disabled={!ready} onClick={() => set("approved")}><Icon name="check" />{c.decision === "approved" ? "Approved" : "Approve"}</button>
          <button className="no" aria-pressed={c.decision === "rejected"} onClick={() => set("rejected")} aria-label={c.decision === "rejected" ? "Rejected, undo" : "Reject"} title="Reject"><Icon name="cross" /></button>
        </div>
      )}
    </article>
  );
}

const LAYOUTS = [["split", "Camera on top"], ["focus", "Fill screen"], ["fit", "Full width"]] as const;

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
        <div className="player">{c.status === "ready" ? <video key={c.version} src={video(c)} poster={poster(c)} controls autoPlay loop playsInline /> : <span className="wait">{c.status === "rendering" ? "Rendering" : c.error}</span>}</div>
        <form onSubmit={async (e) => { e.preventDefault(); await send(`/api/clips/${c.id}`, { ...f, render: redraw || c.status === "failed" }, "PATCH"); }}>
          <div className="bar"><h2>Edit clip</h2><button type="button" className="quiet" onClick={() => dialog.current?.close()}><Icon name="cross" />Close</button></div>
          <p className="muted">{about(c)}</p>
          <Scores clip={c} />
          <fieldset disabled={posted}>
            <label>Hook on screen<input value={f.hook} maxLength={90} onChange={(e) => set({ ...f, hook: e.target.value })} /></label>
            <label>YouTube title<input value={f.title} maxLength={95} required onChange={(e) => set({ ...f, title: e.target.value })} /></label>
            <label>Description<textarea rows={2} value={f.description} onChange={(e) => set({ ...f, description: e.target.value })} /></label>
            <div className="layouts" role="group" aria-label="Layout">{LAYOUTS.map(([v, l]) => <button type="button" key={v} aria-pressed={f.layout === v} disabled={v === "split" && !c.plan.hasCam} title={v === "split" && !c.plan.hasCam ? "No camera was found in this clip" : undefined} onClick={() => set({ ...f, layout: v })}><span className={`frame ${v}`}><i /><i /></span>{l}</button>)}</div>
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
  const left = uploads.filter((u) => (u.rush || u.auto) && (!u.youtube || u.youtube.state === "uploading")).length;
  const failed = uploads.filter((u) => u.youtube?.state === "failed").length;
  const upload = async () => { setBusy(true); await send(`/api/clips/${c.id}`, { action: "upload", times: n }); setBusy(false); };
  return (
    <section className="upload">
      <h3>Upload to YouTube now</h3>
      <div className="group">
        <label>Upload <input type="number" min={1} max={50} value={times} onChange={(e) => setTimes(e.target.value)} onBlur={() => setTimes(String(n))} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} /> {n === 1 ? "time" : "times"}</label>
        <button type="button" className="primary" disabled={!youtube || busy || unsaved || left > 0} onClick={upload}>{busy ? (n > 1 || done ? "Writing titles" : "Starting") : n === 1 ? "Upload to YouTube" : `Upload ${n} times to YouTube`}</button>
        <button type="button" disabled={unsaved || c.tiktokTest?.state === "running"} onClick={() => send(`/api/clips/${c.id}`, { action: "tiktok-test" })}>Test TikTok</button>
      </div>
      <p className="muted" aria-live="polite">
        {!youtube ? "Connect YouTube in Settings to upload." : unsaved ? "Save your changes first." : left > 0 ? `${done} uploaded, ${left} to go.` : done > 0 ? `Uploaded ${done === 1 ? "once" : `${done} times`}.` : `Goes public on ${youtube} straight away.`}
        {failed > 0 && ` ${failed} failed, see Posting.`}
        {left > 0 && <> <button type="button" className="link" onClick={() => send("/api/posting", { action: "stop" })}>Stop</button></>}
      </p>
      {n + done > 1 && <p className="muted">Each upload gets its own title, description and hashtags.</p>}
      {uploads.length > 1 && <ol className="versions">{[...uploads].sort((a, b) => viewsOf(b) - viewsOf(a)).map((u) => <li key={u.id}><span title={u.description}>{u.youtube?.videoId ? <a href={`https://www.youtube.com/shorts/${u.youtube.videoId}`} target="_blank" rel="noreferrer">{u.title}</a> : u.title}</span><b>{u.youtube?.state === "posted" ? compact(viewsOf(u)) : u.youtube?.state === "failed" ? "Failed" : u.youtube ? "Uploading" : "Waiting"}</b></li>)}</ol>}
      {c.tiktokTest && <p className="notice">{c.tiktokTest.message}</p>}
    </section>
  );
}
