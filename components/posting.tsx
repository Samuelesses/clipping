"use client";
import { useState } from "react";
import type { Batch } from "@/lib/types";
import { ago, compact, poster, Switch, viewsOf, when, type ClipView, type Send, type State } from "./shared";

export function Posting({ state, send, go }: { state: State; send: Send; go: (v: "settings" | "clips") => void }) {
  const [busy, setBusy] = useState("");
  const act = async (name: string, path: string, body: unknown) => { setBusy(name); await send(path, body); setBusy(""); };
  const { settings: s, posting: p, connected } = state;
  const waiting = state.clips.filter((c) => c.decision === "approved" && c.status === "ready" && !c.youtube).sort((a, b) => b.score - a.score);
  const cleared = waiting.filter((c) => s.autoPost || c.auto || c.rush).length;
  const failed = state.clips.filter((c) => c.youtube?.state === "failed");
  const uploading = state.clips.find((c) => c.youtube?.state === "uploading");

  if (!connected.youtube) return <main className="page"><div className="empty"><h2>Connect YouTube to start posting</h2><p>Approved clips wait here until you do.</p><button className="primary" onClick={() => go("settings")}>Connect YouTube</button></div></main>;
  return (
    <main className="page">
      <div className="bar">
        <h1>Posting</h1>
        <Switch on={s.autoPost} change={(autoPost) => send("/api/settings", { prefs: { autoPost } })}>Post automatically</Switch>
      </div>
      {p.paused && <p className="notice bad">{p.paused} Trying again at {when(p.next)}.</p>}
      <Day state={state} waiting={cleared} />
      <section className="queue">
        <div className="bar">
          <h2>{uploading ? "Uploading now" : waiting.length ? "Up next" : "Nothing waiting"}</h2>
          {waiting.length > 0 ? <button className="primary" disabled={Boolean(busy || uploading)} onClick={() => act("post", "/api/posting", { action: "post-now" })}>{busy === "post" || uploading ? "Posting" : "Post one now"}</button> : !uploading && <button className="primary" onClick={() => go("clips")}>Review clips</button>}
        </div>
        {uploading || waiting.length ? (
          <ol className="lineup">
            {[...(uploading ? [uploading] : []), ...waiting.slice(0, 14)].map((c, i) => <li key={c.id} className={c === uploading ? "going" : ""}><img src={poster(c)} alt="" loading="lazy" /><h3>{c.title}</h3><p className="muted">{c === uploading ? "Uploading" : i === (uploading ? 1 : 0) && (s.autoPost || c.auto) && !c.rush ? `Goes at ${when(p.next)}` : `Scored ${c.score}`}</p></li>)}
            {waiting.length > 14 && <li className="rest">{waiting.length - 14} more</li>}
          </ol>
        ) : <p className="muted">Approve some clips and they’ll line up here.</p>}
      </section>
      {failed.map((c) => <p className="notice bad" key={c.id}><b>{c.title}</b> {c.youtube!.error} <button className="link" onClick={() => send(`/api/clips/${c.id}`, { retryUpload: true }, "PATCH")}>Put back in the queue</button></p>)}
      {state.batches.map((b) => <Board key={b.id} batch={b} state={state} act={act} busy={busy} />)}
    </main>
  );
}

/** Today, midnight to midnight: when posts are allowed, what went out, and what is next. */
function Day({ state, waiting }: { state: State; waiting: number }) {
  const { settings: s, posting: p } = state;
  const at = (t: number) => { const d = new Date(t); return ((d.getHours() * 60 + d.getMinutes()) / 1440) * 100; };
  const today = (t: number) => new Date(t).toDateString() === new Date().toDateString();
  const sent = state.clips.filter((c) => c.youtube?.postedAt && today(c.youtube.postedAt));
  const open = s.postTo > s.postFrom ? [[s.postFrom, s.postTo]] : [[0, s.postTo], [s.postFrom, 24]];
  const next = waiting > 0;
  return (
    <section className="day">
      <p><strong>{p.today}</strong> posted in the last 24 hours. {next ? `Next one at ${when(p.next)}, up to ${p.allowance} a day.` : s.autoPost ? `Up to ${p.allowance} a day go out automatically.` : "Automatic posting is off."}</p>
      <div className="clockface" aria-hidden="true">
        {open.map(([a, b]) => <span key={a} className="open" style={{ left: `${(a / 24) * 100}%`, width: `${((b - a) / 24) * 100}%` }} />)}
        {sent.map((c) => <span key={c.id} className="sentat" style={{ left: `${at(c.youtube!.postedAt!)}%` }} />)}
        {next && today(p.next) && <span className="nextat" style={{ left: `${at(p.next)}%` }} />}
        <span className="now" style={{ left: `${at(Date.now())}%` }} />
      </div>
      <div className="hours" aria-hidden="true">{[0, 6, 12, 18, 24].map((h) => <span key={h}>{String(h % 24).padStart(2, "0")}:00</span>)}</div>
    </section>
  );
}

function Board({ batch: b, state, act, busy }: { batch: Batch; state: State; act: (n: string, p: string, x: unknown) => void; busy: string }) {
  const { settings: s } = state;
  const clips = b.clipIds.flatMap((id) => state.clips.find((c) => c.id === id) ?? []);
  const views = viewsOf;
  const [all, setAll] = useState(false);
  clips.sort((x, y) => (y.id === b.winnerId ? 1 : 0) - (x.id === b.winnerId ? 1 : 0) || views(y) - views(x));
  const top = Math.max(1, ...clips.map(views));
  const judged = clips.filter((c) => c.youtube?.result).length;
  const winner = clips.find((c) => c.id === b.winnerId);
  const t = b.tiktok;
  return (
    <section className="board">
      <div className="bar">
        <div><h2>Batch {b.number}</h2><p className="muted">{b.closed ? `${judged} of ${clips.length} have been up for ${s.compareHours} hours.` : `${clips.length} of ${s.batchSize} posted.`} {winner ? "" : b.closed ? "The winner is picked once they all have." : ""}</p></div>
        <div className="group">
          <button className="quiet" disabled={busy === "refresh"} onClick={() => act("refresh", "/api/posting", { action: "refresh" })}>Refresh views</button>
          {!b.closed && clips.length > 1 && <button onClick={() => act("close", `/api/batches/${b.id}`, { action: "close" })}>Finish batch early</button>}
        </div>
      </div>
      {winner && t && (
        <div className="winner">
          <img src={poster(winner)} alt="" />
          <div>
            <h3>{winner.title}</h3>
            <p className="won">{compact(views(winner))} views{winner.youtube?.result?.watched ? ` and ${Math.round(winner.youtube.result.watched)}% watched` : ""}.</p>
            {t.message && <p className={t.state === "posted" ? "muted" : "notice"}>{t.message}</p>}
            <div className="group">
              {t.state === "posted" ? <span className="muted">On TikTok</span> : <button className="primary" disabled={t.state === "posting"} onClick={() => act("tiktok", `/api/batches/${b.id}`, { action: "tiktok" })}>{t.state === "posting" ? "Posting to TikTok" : "Post to TikTok"}</button>}
              {(t.state === "needs-you" || t.state === "failed") && <button onClick={() => act("done", `/api/batches/${b.id}`, { action: "tiktok-done" })}>It’s posted</button>}
            </div>
          </div>
        </div>
      )}
      <ol className="ranks">{clips.slice(0, all ? undefined : 10).map((c, i) => <Rank key={c.id} clip={c} place={i + 1} share={views(c) / top} won={c.id === b.winnerId} />)}</ol>
      {clips.length > 10 && <button className="quiet" onClick={() => setAll(!all)}>{all ? "Show the top 10" : `Show all ${clips.length}`}</button>}
    </section>
  );
}

function Rank({ clip: c, place, share, won }: { clip: ClipView; place: number; share: number; won: boolean }) {
  return (
    <li className={won ? "won" : ""}>
      <span className="place">{place}</span>
      <img src={poster(c)} alt="" loading="lazy" />
      <div><a href={`https://www.youtube.com/shorts/${c.youtube?.videoId}`} target="_blank" rel="noreferrer">{c.title}</a><span className="track"><span style={{ width: `${share * 100}%` }} /></span></div>
      <b>{compact(viewsOf(c))}</b>
      <span className="muted">{c.youtube?.postedAt ? ago(c.youtube.postedAt) : ""}</span>
    </li>
  );
}
