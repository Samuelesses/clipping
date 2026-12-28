"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "./icons";
import { ago, compact, length, type Send, type State } from "./shared";

interface Card { id: string; url: string; title: string; channel: string; avatar?: string; thumbnail?: string; duration: number; views: number; createdAt: string; twitchVideoId: string; twitchUserId: string; live: boolean }
const LINK = /^https:\/\/(\S+\.)?(twitch\.tv\/(videos|\w+\/v)|youtube\.com|youtu\.be)\S*/i;
const LANGUAGES = [["en", "English"], ["es", "Spanish"], ["pt", "Portuguese"], ["fr", "French"], ["de", "German"], ["", "Any language"]];

interface Plan { clips: number; deep: boolean; post: "review" | "auto" | "rush"; times: number }
const FIRST_PLAN: Plan = { clips: 5, deep: false, post: "review", times: 1 };

export function Streams({ state, send, go }: { state: State; send: Send; go: (v: "clips" | "settings") => void }) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("en");
  const [sort, setSort] = useState<"views" | "time">("views");
  const [cards, setCards] = useState<Card[] | null>(null);
  const [connect, setConnect] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Map<string, Card>>(new Map());
  const [plan, setPlan] = useState<Plan>(FIRST_PLAN);
  useEffect(() => { try { setPlan({ ...FIRST_PLAN, ...JSON.parse(localStorage.getItem("plan") ?? "{}") }); } catch { /* first visit */ } }, []);
  const change = (part: Partial<Plan>) => setPlan((old) => { const next = { ...old, ...part }; try { localStorage.setItem("plan", JSON.stringify(next)); } catch { /* private window */ } return next; });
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

  const start = async () => {
    setStarting(true);
    const post = plan.post !== "review" && state.connected.youtube ? { times: plan.times, mode: plan.post } : undefined;
    const sources = [...picked.values()].map((c) => (c.twitchVideoId ? { url: c.url, title: c.title, channel: c.channel, thumbnail: c.thumbnail, duration: c.duration, views: c.views, createdAt: c.createdAt, twitchVideoId: c.twitchVideoId, twitchUserId: c.twitchUserId } : { url: c.url }));
    const ok = await send("/api/projects", { sources, target: plan.clips, deep: plan.deep, post });
    setStarting(false);
    if (ok) { setPicked(new Map()); go("clips"); }
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const links = text.split(/\s+/).filter((l) => LINK.test(l));
    if (!links.length) return setQuery(text.trim());
    setPicked((old) => new Map([...old, ...links.map((url) => [url, { id: url, url, title: url } as Card] as const)]));
    setText("");
  };
  const isLink = LINK.test(text.trim());
  const toggle = (c: Card) => setPicked((old) => { const next = new Map(old); if (!next.delete(c.id)) next.set(c.id, c); return next; });

  return (
    <main className="page">
      <form className="finder" onSubmit={submit}>
        <Icon name="search" />
        <input value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value) setQuery(""); }} placeholder="Search a streamer, or paste a link" aria-label="Search a streamer, or paste a Twitch or YouTube link" />
        <button className="primary" >{isLink ? "Add stream" : "Search"}</button>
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

      {picked.size > 0 && <Start count={picked.size} plan={plan} change={change} state={state} busy={starting} clear={() => setPicked(new Map())} start={start} />}
    </main>
  );
}

/** Roughly how long the schedule needs, allowing for the build-up to the daily limit. */
function daysFor(posts: number, state: State): number {
  let left = posts, day = 0;
  for (let limit = Math.max(1, state.posting.allowance); left > 0 && day < 365; day++) {
    left -= limit;
    if (state.settings.rampUp) limit = Math.min(state.settings.perDay, limit + 5);
  }
  return day;
}

function Count({ value, max, change, label }: { value: number; max: number; change: (n: number) => void; label: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const set = (n: number) => change(Math.max(1, Math.min(max, Math.round(n) || 1)));
  return (
    <span className="count" role="group" aria-label={label}>
      <button type="button" onClick={() => set(value - 1)} disabled={value <= 1} aria-label="Fewer">−</button>
      <input inputMode="numeric" value={text} aria-label={label} onChange={(e) => { setText(e.target.value); if (Number(e.target.value) >= 1) set(Number(e.target.value)); }} onBlur={() => setText(String(value))} />
      <button type="button" onClick={() => set(value + 1)} disabled={value >= max} aria-label="More">+</button>
    </span>
  );
}

/** Everything about a run in one place: how many clips, how to find them, and what happens to them. */
function Start({ count, plan, change, state, busy, clear, start }: { count: number; plan: Plan; change: (p: Partial<Plan>) => void; state: State; busy: boolean; clear: () => void; start: () => void }) {
  const youtube = state.connected.youtube;
  const post = youtube ? plan.post : "review";
  const clips = count * plan.clips, posts = clips * plan.times;
  const waiting = state.clips.filter((c) => c.decision === "approved" && c.status === "ready" && !c.youtube && (state.settings.autoPost || c.auto)).length;
  const days = daysFor(posts + waiting, state);
  return (
    <section className="start" aria-label="Start clipping">
      <div className="choices">
        <div><span>Clips from each stream</span><Count value={plan.clips} max={50} change={(clips) => change({ clips })} label="Clips from each stream" /></div>
        <div><span>Find them using</span><select value={plan.deep ? "deep" : "quick"} onChange={(e) => change({ deep: e.target.value === "deep" })} aria-label="Find them using"><option value="quick">Popular viewer clips</option><option value="deep">The whole stream</option></select></div>
        <div><span>When they’re ready</span><div className="segments" role="group" aria-label="When they’re ready">
          <button aria-pressed={post === "review"} onClick={() => change({ post: "review" })}>Let me review</button>
          <button aria-pressed={post === "auto"} disabled={!youtube} onClick={() => change({ post: "auto" })}>Post on schedule</button>
          <button aria-pressed={post === "rush"} disabled={!youtube} onClick={() => change({ post: "rush" })}>Post straight away</button>
        </div></div>
        {post !== "review" && <div><span>Post each clip</span><span className="group"><Count value={plan.times} max={50} change={(times) => change({ times })} label="Times to post each clip" />{plan.times === 1 ? "time" : "times"}</span></div>}
      </div>
      <div className="go">
        <p><b>{count} stream{count === 1 ? "" : "s"}, up to {clips} clip{clips === 1 ? "" : "s"}{post !== "review" ? `, ${posts} public YouTube post${posts === 1 ? "" : "s"}` : ""}</b>
          <span className="muted">{!youtube ? "Connect YouTube in Settings to post automatically." : post === "review" ? "Nothing is posted until you approve it." : post === "auto" ? `Takes about ${days} day${days === 1 ? "" : "s"} at your daily limit.` : posts > 15 ? "YouTube may stop you part way. The rest carry on the next day." : "Each one goes up as soon as it’s made."}</span></p>
        <button className="quiet" onClick={clear}>Clear</button>
        <button className="primary" disabled={!state.connected.openai || busy} onClick={start}>{busy ? "Starting" : post === "review" ? "Make clips" : "Make and post"}</button>
      </div>
    </section>
  );
}
