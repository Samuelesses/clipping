"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Clips } from "@/components/clips";
import { Icon } from "@/components/icons";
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
  const accent = state?.settings.accent;
  useEffect(() => {
    if (!accent) return;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16));
    document.documentElement.style.setProperty("--accent", accent);
    document.documentElement.style.setProperty("--on-accent", r * 0.299 + g * 0.587 + b * 0.114 > 125 ? "#1f1230" : "#ffffff");
  }, [accent]);

  if (!state) return down ? <p className="notice bad">Clipping isn’t running. Start it with npm start.</p> : null;
  const counts: Partial<Record<View, number>> = {
    clips: state.clips.filter((c) => c.decision === "pending" && c.status === "ready" && !c.copyOf).length,
    posting: state.clips.filter((c) => c.decision === "approved" && c.status === "ready" && !c.youtube).length,
  };
  const job = state.projects.find((p) => p.status === "running");
  const lined = state.projects.filter((p) => p.status === "queued").length;
  const uploading = state.clips.find((c) => c.youtube?.state === "uploading");
  return (
    <div className="shell">
      <nav className="rail">
        <span className="mark">Clipping</span>
        <div className="views">{VIEWS.map(([id, label]) => <button key={id} aria-current={view === id ? "page" : undefined} onClick={() => go(id)}><Icon name={id} /><span>{label}</span>{Boolean(counts[id]) && <i>{counts[id]}</i>}</button>)}</div>
        {(job || uploading) && (
          <div className="live">
            {job && <button onClick={() => go("clips")}><b>{job.source.channel || "Clipping a stream"}</b><span>{job.stage}</span><progress max={1} value={job.progress ?? undefined} />{lined > 0 && <span>{lined} more waiting</span>}</button>}
            {uploading && <button onClick={() => go("posting")}><b>Uploading to YouTube</b><span>{uploading.title}</span></button>}
          </div>
        )}
      </nav>
      <div className="body">
        {down && <p className="notice bad">Clipping has stopped. Start it again with npm start.</p>}
        {view === "streams" ? <Streams state={state} send={send} go={go} /> : view === "clips" ? <Clips state={state} send={send} go={go} /> : view === "posting" ? <Posting state={state} send={send} go={go} /> : <Settings state={state} send={send} />}
      </div>
      {toast && <div className="toast" role="alert"><span>{toast}</span><button className="quiet" onClick={() => setToast("")}>Dismiss</button></div>}
    </div>
  );
}
