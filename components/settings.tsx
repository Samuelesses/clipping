"use client";
import { useState } from "react";
import type { Settings as Prefs } from "@/lib/types";
import { Switch, type Send, type State } from "./shared";

const hour = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;

function Opener({ send, action, name }: { send: Send; action: string; name: string }) {
  const [busy, setBusy] = useState(false);
  return <button disabled={busy} onClick={async () => { setBusy(true); await send("/api/posting", { action }); setBusy(false); }}>{busy ? "Opening, the first time can take a minute" : `Open the ${name} window`}</button>;
}

export function Settings({ state, send }: { state: State; send: Send }) {
  const c = state.connected, s = state.settings;
  const [checking, setChecking] = useState(false);
  const [testing, setTesting] = useState(false);
  const [key, setKey] = useState("");
  const [tw, setTw] = useState({ clientId: "", clientSecret: "" });
  const save = (prefs: Partial<Prefs>) => send("/api/settings", { prefs });
  const off = (disconnect: string) => send("/api/settings", { disconnect });
  const num = (k: "minScore" | "perDay" | "batchSize" | "compareHours", min: number, max: number) => (
    <input type="number" min={min} max={max} defaultValue={s[k]} key={s[k]} onBlur={(e) => { const v = Math.max(min, Math.min(max, Math.round(Number(e.target.value)))); e.target.value = String(v || s[k]); if (v && v !== s[k]) void save({ [k]: v }); }} />
  );
  const toggle = (k: "autoApprove" | "rampUp" | "tiktokAuto" | "showCredit", label: string, note?: string) => (
    <Switch on={s[k]} change={(v) => save({ [k]: v })} note={note}>{label}</Switch>
  );
  return (
    <main className="page">
      <h1>Settings</h1>
      <h2 className="part">Accounts</h2>
      <div className="panels">
      <section className="panel">
        <h3 className="account"><i className={c.openai ? "dot on" : "dot"} />OpenAI<small>{c.openai ? "Connected" : "Not connected"}</small></h3>
        {c.openai && <p className="linked">Using the key ending {c.openaiHint} <button className="link" onClick={() => off("openai")}>Remove key</button></p>}
        <form className="inline" onSubmit={async (e) => { e.preventDefault(); setTesting(true); if (await send("/api/settings", { openai: key })) setKey(""); setTesting(false); }}>
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={c.openai ? "Paste a different key" : "sk-…"} aria-label="OpenAI key" autoComplete="off" /><button className="primary" disabled={testing || !key.trim()}>{testing ? "Testing key" : "Test and save"}</button>
        </form>
        <p className="muted">{c.whisper ? "Captions are made on this computer, for free. Only the clips are transcribed, never the whole stream." : <>Run <code>brew install whisper-cpp</code> to make captions for free. Without it, OpenAI transcribes each clip, and that option ends on 26 February 2027.</>}</p>
      </section>

      <section className="panel">
        <h3 className="account"><i className={c.twitch ? "dot on" : "dot"} />Twitch<small>{c.twitch ? "Connected" : "Not connected"}</small></h3>
        {c.twitch ? <p className="linked">Finding streams and viewer clips <button className="link" onClick={() => off("twitch")}>Disconnect</button></p> : <>
          <ol className="steps">
            <li>Open <a href="https://dev.twitch.tv/console/apps/create" target="_blank" rel="noreferrer">Twitch’s developer page</a>. It needs two-factor login switched on.</li>
            <li>Name the app anything, set the redirect URL to <code>http://localhost</code>, and choose Confidential.</li>
            <li>Open the app, press New Secret, and paste both values here.</li>
          </ol>
          <form className="inline" onSubmit={async (e) => { e.preventDefault(); if (await send("/api/settings", { twitch: tw })) setTw({ clientId: "", clientSecret: "" }); }}>
            <input value={tw.clientId} onChange={(e) => setTw({ ...tw, clientId: e.target.value })} placeholder="Client ID" aria-label="Twitch client ID" required autoComplete="off" />
            <input type="password" value={tw.clientSecret} onChange={(e) => setTw({ ...tw, clientSecret: e.target.value })} placeholder="Client secret" aria-label="Twitch client secret" required autoComplete="off" />
            <button className="primary">Connect Twitch</button>
          </form>
        </>}
      </section>

      <section className="panel">
        <h3 className="account"><i className={c.youtube ? "dot on" : "dot"} />YouTube<small>{c.youtube ? "Connected" : "Not connected"}</small></h3>
        {c.youtube ? <p className="linked">Posting to {c.youtube} <button className="link" onClick={() => off("youtube")}>Disconnect</button></p> : <>
          <ol className="steps">
            <li>Open the YouTube window and log in to the channel you want to post to.</li>
            <li>When your channel’s page shows, come back here and press Finish connecting.</li>
          </ol>
          <div className="group">
            <Opener send={send} action="youtube-login" name="YouTube" />
            <button className="primary" disabled={checking} onClick={async () => { setChecking(true); await send("/api/posting", { action: "youtube-check" }); setChecking(false); }}>{checking ? "Checking" : "Finish connecting"}</button>
          </div>
          <details><summary>Use Google Cloud instead</summary>
          <ol className="steps">
            <li>In <a href="https://console.cloud.google.com" target="_blank" rel="noreferrer">Google Cloud</a>, create a project and enable YouTube Data API v3 and YouTube Analytics API.</li>
            <li>Set the OAuth consent screen to External and publish it to production.</li>
            <li>Create an OAuth client of type Desktop app and download its JSON file.</li>
          </ol>
          <div className="group">
            <label className="button">{c.youtubeClient ? "Replace file" : "Choose the JSON file"}<input type="file" accept=".json,application/json" className="sr" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) await send("/api/settings", { youtubeFile: await f.text() }); }} /></label>
            {c.youtubeClient && <a className="button primary" href="/api/youtube/connect">Log in with Google</a>}
          </div>
          </details>
        </>}
      </section>

      <section className="panel">
        <h3 className="account">TikTok</h3>
        <p>Opens its own window that stays logged in. Only the winner of each batch is posted, one a day at most.</p>
        <Opener send={send} action="tiktok-login" name="TikTok" />
        {toggle("tiktokAuto", "Post the winner without asking", "When this is off, everything is filled in and you press Post.")}
      </section>

      </div>
      <h2 className="part">How it works</h2>
      <div className="panels">
      <section className="panel">
        <h3 className="account">Making clips</h3>
        <label className="row"><span>Lowest score to keep<small>Lower keeps more clips, higher keeps better ones.</small></span>{num("minScore", 0, 95)}</label>
        <label className="row"><span>Highlight colour in captions</span><input type="color" defaultValue={s.accent} key={s.accent} onBlur={(e) => e.target.value !== s.accent && save({ accent: e.target.value })} /></label>
        {toggle("showCredit", "Show the streamer’s name on the clip")}
        {toggle("autoApprove", "Approve clips automatically", "They skip review and go straight in the posting queue.")}
      </section>

      <section className="panel">
        <h3 className="account">Posting to YouTube</h3>
        <label className="row"><span>Most uploads in a day</span>{num("perDay", 1, 100)}</label>
        {toggle("rampUp", "Build up to that", "Starts at 10 a day and adds 5 each day.")}
        <div className="row"><span>Post between</span><span className="group">
          <select value={s.postFrom} onChange={(e) => save({ postFrom: Number(e.target.value) })} aria-label="From">{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hour(h)}</option>)}</select>and
          <select value={s.postTo} onChange={(e) => save({ postTo: Number(e.target.value) })} aria-label="Until">{Array.from({ length: 24 }, (_, h) => <option key={h + 1} value={h + 1}>{hour(h + 1)}</option>)}</select></span></div>
        <label className="row"><span>Clips in a batch<small>The best one in each batch goes to TikTok.</small></span>{num("batchSize", 2, 100)}</label>
        <label className="row"><span>Compare after<small>Hours each clip gets before it’s judged.</small></span>{num("compareHours", 12, 168)}</label>
      </section>
      </div>
    </main>
  );
}
