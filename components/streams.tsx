"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "./icons";
import { ago, compact, length, type Send, type State } from "./shared";

interface Card { id: string; url: string; title: string; channel: string; avatar?: string; thumbnail?: string; duration: number; views: number; createdAt: string; twitchVideoId: string; twitchUserId: string; live: boolean }
const LINK = /^https:\/\/(\S+\.)?(twitch\.tv\/(videos|\w+\/v)|youtube\.com|youtu\.be)\S*/i;
const LANGUAGES = [["en", "English"], ["es", "Spanish"], ["pt", "Portuguese"], ["fr", "French"], ["de", "German"], ["", "Any language"]];

export function Streams({ state, send, go }: { state: State; send: Send; go: (v: "clips" | "settings") => void }) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("en");
  const [sort, setSort] = useState<"views" | "time">("views");
  const [cards, setCards] = useState<Card[] | null>(null);
  const [connect, setConnect] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Map<string, Card>>(new Map());
  const [target, setTarget] = useState(10);
  const [deep, setDeep] = useState(false);
  const [starting, setStarting] = useState(false);
  const twitch = state.connected.twitch;

  const load = useCallback(async (signal: AbortSignal) => {
    setCards(null);
    setError("");
    try {
      const res = await fetch(`/api/streams?${new URLSearchParams({ q: query, language })}`, { signal });
      const data = await res.json();
      if (data.error) setError(data.error);
      setConnect(Boolean(data.connect));
      setCards(data.streams ?? []);
    } catch (err) {
      if (!signal.aborted) { setError("Couldn't reach the app. Is it still running?"); setCards([]); }
    }
  }, [query, language]);
  useEffect(() => { const c = new AbortController(); void load(c.signal); return () => c.abort(); }, [load, twitch]);

  const sorted = useMemo(() => [...(cards ?? [])].sort((a, b) => Number(a.live) - Number(b.live) || (sort === "views" ? b.views - a.views : +new Date(b.createdAt) - +new Date(a.createdAt))), [cards, sort]);
  const used = useMemo(() => new Set(state.projects.map((p) => p.source.twitchVideoId)), [state.projects]);
  const ready = state.connected.openai;

  const start = async (sources: unknown[]) => {
    setStarting(true);
    const ok = await send("/api/projects", { sources, target, deep });
    setStarting(false);
    if (ok) { setPicked(new Map()); setText(""); go("clips"); }
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const links = text.split(/\s+/).filter((l) => LINK.test(l));
    if (links.length) void start(links.map((url) => ({ url })));
    else setQuery(text.trim());
  };
  const isLink = LINK.test(text.trim());
  const toggle = (c: Card) => setPicked((old) => { const next = new Map(old); if (!next.delete(c.id)) next.set(c.id, c); return next; });

  return (
    <main className="page">
      <form className="finder" onSubmit={submit}>
        <Icon name="search" />
        <input value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value) setQuery(""); }} placeholder="Search a streamer, or paste a link" aria-label="Search a streamer, or paste a Twitch or YouTube link" />
        <button className="primary" disabled={isLink && (!ready || starting)}>{isLink ? "Clip this" : "Search"}</button>
      </form>

      {!ready && <p className="notice">Add an OpenAI key before you clip anything. <button className="link" onClick={() => go("settings")}>Open settings</button></p>}

      <div className="bar">
        <h1>{query ? `Streams from “${query}”` : "Big streams this week"}</h1>
        <div className="group">
          {!query && <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Language">{LANGUAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
          <div className="segments" role="group" aria-label="Sort by">
            <button aria-pressed={sort === "views"} onClick={() => setSort("views")}>Most viewed</button>
            <button aria-pressed={sort === "time"} onClick={() => setSort("time")}>Newest</button>
          </div>
        </div>
      </div>

      {error && <p className="notice bad">{error}</p>}
      {connect ? (
        <div className="empty"><h2>See what’s big on Twitch</h2><p>It takes about two minutes and it’s free. You can still paste links without it.</p><button className="primary" onClick={() => go("settings")}>Connect Twitch</button></div>
      ) : cards === null ? (
        <ul className="streams" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <li key={i} className="ghost" />)}</ul>
      ) : !sorted.length && !error ? (
        <div className="empty"><h2>No recent streams</h2><p>{query ? "Check the spelling. Some streamers also don’t save their streams." : "Try another language."}</p></div>
      ) : (
        <ul className={`streams ${query ? "" : "lead"}`}>
          {sorted.map((c) => (
            <li key={c.id}>
              <button className="stream" aria-pressed={picked.has(c.id)} disabled={c.live} onClick={() => toggle(c)}>
                <span className="thumb">
                  {c.thumbnail && !c.live ? <img src={c.thumbnail} alt="" loading="lazy" /> : <span className="blank">{c.channel}</span>}
                  <span className="views">{compact(c.views)} views</span>
                  <span className={c.live ? "len on" : "len"}>{c.live ? "Live now" : length(c.duration)}</span>
                  <span className="tick"><Icon name="check" /></span>
                </span>
                <span className="who">{c.avatar && <img src={c.avatar} alt="" loading="lazy" />}<span><b>{c.channel}</b><span className="name">{c.title}</span><span className="facts">{c.live ? "Clip it once it ends" : ago(c.createdAt)}{used.has(c.id) && <em>Already clipped</em>}</span></span></span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {picked.size > 0 && (
        <div className="dock">
          <span><b>{picked.size}</b> selected</span>
          <label>Up to <input type="number" min={1} max={50} value={target} onChange={(e) => setTarget(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} /> clips from each</label>
          <select value={deep ? "deep" : "quick"} onChange={(e) => setDeep(e.target.value === "deep")} aria-label="How to find moments"><option value="quick">Use popular viewer clips</option><option value="deep">Search the whole stream</option></select>
          <button className="quiet" onClick={() => setPicked(new Map())}>Clear</button>
          <button className="primary" disabled={!ready || starting} onClick={() => start([...picked.values()].map(({ url, title, channel, thumbnail, duration, views, createdAt, twitchVideoId, twitchUserId }) => ({ url, title, channel, thumbnail, duration, views, createdAt, twitchVideoId, twitchUserId })))}>Clip {picked.size === 1 ? "this stream" : "these streams"}</button>
        </div>
      )}
    </main>
  );
}
