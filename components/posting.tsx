"use client";
import { useState } from "react";
import type { Batch } from "@/lib/types";
import { ago, compact, when, type Send, type State } from "./shared";

export function Posting({ state, send, go }: { state: State; send: Send; go: (v: "settings" | "clips") => void }) {
  const [busy, setBusy] = useState("");
  const act = async (name: string, path: string, body: unknown) => { setBusy(name); await send(path, body); setBusy(""); };
  const { settings: s, posting: p, connected } = state;
  const waiting = state.clips.filter((c) => c.decision === "approved" && c.status === "ready" && !c.youtube).sort((a, b) => b.score - a.score);
  const failed = state.clips.filter((c) => c.youtube?.state === "failed");
  const uploading = state.clips.find((c) => c.youtube?.state === "uploading");

  if (!connected.youtube) return <main className="page"><div className="empty"><h2>Connect YouTube to start posting</h2><p>Approved clips wait here until you do.</p><button className="primary" onClick={() => go("settings")}>Connect YouTube</button></div></main>;
  return (
    <main className="page">
      <div className="bar">
        <h1>Posting</h1>
        <label className="switch"><input type="checkbox" checked={s.autoPost} onChange={(e) => send("/api/settings", { prefs: { autoPost: e.target.checked } })} />Post approved clips automatically</label>
      </div>
      {p.paused && <p className="notice bad">{p.paused} Trying again at {when(p.next)}.</p>}
      <section className="queue">
        <div className="next">
          <h2>{uploading ? "Uploading" : waiting.length ? "Up next" : "Nothing waiting"}</h2>
          <p>{uploading ? uploading.title : waiting.length ? waiting[0].title : "Approve some clips and they’ll line up here."}</p>
          <p className="muted">{p.today} of {p.allowance} posted in the last 24 hours. {waiting.length > 0 && (s.autoPost ? `Next one goes at ${when(p.next)}.` : "Automatic posting is off.")}</p>
          <div className="group">
            {waiting.length > 0 ? <button disabled={Boolean(busy || uploading)} onClick={() => act("post", "/api/posting", { action: "post-now" })}>{busy === "post" ? "Posting" : "Post one now"}</button> : <button onClick={() => go("clips")}>Review clips</button>}
          </div>
        </div>
        {waiting.length > 1 && <ol>{waiting.slice(1, 9).map((c) => <li key={c.id}><img src={`/api/clips/${c.id}/poster?v=${c.version}`} alt="" /><span>{c.title}</span><b>{c.score}</b></li>)}{waiting.length > 9 && <li className="muted">and {waiting.length - 9} more</li>}</ol>}
      </section>
      {failed.map((c) => <p className="notice bad" key={c.id}><b>{c.title}</b> {c.youtube!.error} <button className="link" onClick={() => send(`/api/clips/${c.id}`, { retryUpload: true }, "PATCH")}>Put back in the queue</button></p>)}
      {state.batches.map((b) => <Board key={b.id} batch={b} state={state} act={act} busy={busy} />)}
    </main>
  );
}

function Board({ batch: b, state, act, busy }: { batch: Batch; state: State; act: (n: string, p: string, x: unknown) => void; busy: string }) {
  const { settings: s } = state;
  const clips = b.clipIds.flatMap((id) => state.clips.find((c) => c.id === id) ?? []);
  const views = (c: (typeof clips)[number]) => c.youtube?.result?.views ?? c.youtube?.latest?.views ?? 0;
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
          <img src={`/api/clips/${winner.id}/poster?v=${winner.version}`} alt="" />
          <div>
            <h3>{winner.title}</h3>
            <p>Won with {compact(views(winner))} views{winner.youtube?.result?.watched ? ` and ${Math.round(winner.youtube.result.watched)}% watched` : ""}.</p>
            {t.message && <p className={t.state === "posted" ? "muted" : "notice"}>{t.message}</p>}
            <div className="group">
              {t.state === "posted" ? <span className="muted">On TikTok</span> : <button className="primary" disabled={t.state === "posting"} onClick={() => act("tiktok", `/api/batches/${b.id}`, { action: "tiktok" })}>{t.state === "posting" ? "Posting to TikTok" : "Post to TikTok"}</button>}
              {(t.state === "needs-you" || t.state === "failed") && <button onClick={() => act("done", `/api/batches/${b.id}`, { action: "tiktok-done" })}>It’s posted</button>}
            </div>
          </div>
        </div>
      )}
      <ol className="ranks">
        {clips.map((c) => (
          <li key={c.id} className={c.id === b.winnerId ? "won" : ""}>
            <a href={`https://www.youtube.com/shorts/${c.youtube?.videoId}`} target="_blank" rel="noreferrer">{c.title}</a>
            <span className="track"><span style={{ width: `${(views(c) / top) * 100}%` }} /></span>
            <b>{compact(views(c))}</b>
            <span className="muted">{c.youtube?.postedAt ? ago(c.youtube.postedAt) : ""}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
