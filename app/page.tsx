"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Clips } from "@/components/clips";
import { Posting } from "@/components/posting";
import { Settings } from "@/components/settings";
import type { Send, State } from "@/components/shared";
import { Streams } from "@/components/streams";

const VIEWS = [["streams", "Streams"], ["clips", "Clips"], ["posting", "Posting"], ["settings", "Settings"]] as const;
type View = (typeof VIEWS)[number][0];

export default function App() {
  const [state, setState] = useState<State | null>(null);
  const [view, setView] = useState<View>("streams");
  const [toast, setToast] = useState("");
  const [down, setDown] = useState(false);
  const last = useRef("");

  const go = useCallback((v: View) => { setView(v); window.history.replaceState(null, "", `/?view=${v}`); window.scrollTo(0, 0); }, []);
  const refresh = useCallback(async () => {
    try {
      const text = await (await fetch("/api/state")).text();
      setDown(false);
      if (text === last.current) return;
      const data = JSON.parse(text);
      if (data.error) return setToast(data.error);
      last.current = text;
      setState(data);
    } catch { setDown(true); }
  }, []);
  const send: Send = useCallback(async (path, body, method = "POST") => {
    let error = "";
    try {
      const res = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!res.ok) error = (await res.json().catch(() => null))?.error ?? "That didn’t work. Try again.";
    } catch { error = "Couldn’t reach the app. Is it still running?"; }
    if (error) setToast(error);
    await refresh();
    return !error;
  }, [refresh]);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const v = VIEWS.find(([id]) => id === q.get("view"))?.[0];
    if (v) setView(v);
    if (q.get("error")) setToast(q.get("error")!);
    void refresh();
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
    return () => clearInterval(t);
  }, [refresh]);
  useEffect(() => { if (state) document.documentElement.style.setProperty("--accent", state.settings.accent); }, [state]);

  const review = state?.clips.filter((c) => c.decision === "pending" && c.status === "ready").length ?? 0;
  return (
    <>
      <nav className="top">
        <span className="mark">Clipping</span>
        <div>{VIEWS.map(([id, label]) => <button key={id} aria-current={view === id ? "page" : undefined} onClick={() => go(id)}>{label}{id === "clips" && review > 0 && <i>{review}</i>}</button>)}</div>
      </nav>
      {down && <p className="notice bad wide">Clipping has stopped. Start it again with npm start.</p>}
      {state && (view === "streams" ? <Streams state={state} send={send} go={go} /> : view === "clips" ? <Clips state={state} send={send} go={go} /> : view === "posting" ? <Posting state={state} send={send} go={go} /> : <Settings state={state} send={send} />)}
      {toast && <div className="toast" role="alert"><span>{toast}</span><button className="quiet" onClick={() => setToast("")}>Dismiss</button></div>}
    </>
  );
}
