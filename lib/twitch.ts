import { pool } from "./pool";
import { getSecrets } from "./store";
import type { Marker, Source } from "./types";

const API = process.env.TWITCH_API_BASE || "https://api.twitch.tv/helix";
const AUTH = process.env.TWITCH_AUTH_BASE || "https://id.twitch.tv/oauth2";

// The live list only shows who is on right now. These channels are always checked too, so
// a big streamer who is offline today still shows up with yesterday's stream.
const ALWAYS_CHECK = [
  "kaicenat", "jynxzi", "caseoh_", "xqc", "stableronaldo", "plaqueboymax", "jasontheween", "lacy", "hasanabi", "summit1g",
  "tarik", "shroud", "pokimane", "zackrawrr", "moistcr1tikal", "sketch", "agent00", "duke", "fanum", "extraemily",
  "loltyler1", "nickmercs", "timthetatman", "cinna", "marlon", "arky", "yourragegaming", "caedrel", "ludwig", "valkyrae",
];

let token: { value: string; id: string; expires: number } | null = null;

export class NotConnected extends Error {}

export async function checkTwitch(clientId: string, clientSecret: string) {
  const res = await fetch(`${AUTH}/token`, {
    method: "POST",
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; message?: string };
  if (!res.ok || !data.access_token) throw new Error(`Twitch rejected those keys: ${data.message ?? res.status}.`);
  token = { value: data.access_token, id: clientId, expires: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000 };
  return token;
}

async function call<T>(path: string, params: Record<string, string | string[]>, retry = true): Promise<{ data: T[]; pagination?: { cursor?: string } }> {
  const { twitch } = await getSecrets();
  if (!twitch) throw new NotConnected("Add your Twitch keys in Settings to browse streams.");
  const auth = token && token.id === twitch.clientId && token.expires > Date.now() ? token : await checkTwitch(twitch.clientId, twitch.clientSecret);
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) for (const x of [v].flat()) if (x) query.append(k, x);
  const res = await fetch(`${API}/${path}?${query}`, {
    headers: { "Client-Id": twitch.clientId, Authorization: `Bearer ${auth.value}` },
  });
  if (res.status === 401 && retry) {
    token = null;
    return call(path, params, false);
  }
  if (res.status === 429 && retry) {
    const reset = Number(res.headers.get("ratelimit-reset")) * 1000 - Date.now();
    await new Promise((r) => setTimeout(r, Math.min(30_000, Math.max(1000, reset || 5000))));
    return call(path, params, false);
  }
  if (!res.ok) throw new Error(`Twitch returned an error (${res.status}). Try again in a minute.`);
  return res.json();
}

interface User { id: string; login: string; display_name: string; profile_image_url: string }
interface Video { id: string; stream_id: string | null; user_id: string; user_name: string; title: string; created_at: string; url: string; thumbnail_url: string; view_count: number; duration: string; language: string }
interface Live { id: string; user_id: string; user_login: string; user_name: string; viewer_count: number }

export interface StreamCard extends Source { id: string; avatar?: string; live: boolean; language: string }

/** "3h8m33s" to seconds. */
export function parseDuration(text: string): number {
  const m = text.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

const cache = new Map<string, { at: number; value: StreamCard[] }>();

async function cardsFor(users: User[], liveIds: Set<string>, perUser: number, period: string): Promise<StreamCard[]> {
  const found = await pool(users, 8, (u) =>
    call<Video>("videos", { user_id: u.id, type: "archive", period, first: String(perUser) }).then((r) => r.data).catch(() => [] as Video[]),
  );
  const avatars = new Map(users.map((u) => [u.id, u.profile_image_url]));
  return found.flat().map((v) => ({
    id: v.id,
    url: v.url,
    title: v.title,
    channel: v.user_name,
    avatar: avatars.get(v.user_id),
    thumbnail: v.thumbnail_url.replace("%{width}", "640").replace("%{height}", "360") || undefined,
    duration: parseDuration(v.duration),
    views: v.view_count,
    createdAt: v.created_at,
    twitchVideoId: v.id,
    twitchUserId: v.user_id,
    language: v.language,
    live: Boolean(v.stream_id && liveIds.has(v.stream_id)),
  }));
}

/** Recent VODs from the biggest channels, or from one channel when a name is given. */
export async function browse(query: string, language: string): Promise<StreamCard[]> {
  const key = `${query}|${language}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.value;

  let cards: StreamCard[];
  if (query) {
    const { data: matches } = await call<{ id: string; broadcaster_login: string }>("search/channels", { query, first: "8" });
    const exact = matches.filter((m) => m.broadcaster_login === query.toLowerCase());
    const ids = (exact.length ? exact : matches.slice(0, 4)).map((m) => m.id);
    if (!ids.length) return [];
    const [users, live] = await Promise.all([call<User>("users", { id: ids }), call<Live>("streams", { user_id: ids })]);
    cards = await cardsFor(users.data, new Set(live.data.map((l) => l.id)), 20, "month");
  } else {
    const live = (await call<Live>("streams", { first: "60", language })).data;
    const [byId, byLogin] = await Promise.all([
      live.length ? call<User>("users", { id: live.map((l) => l.user_id) }) : { data: [] as User[] },
      call<User>("users", { login: ALWAYS_CHECK }),
    ]);
    const users = [...new Map([...byId.data, ...byLogin.data].map((u) => [u.id, u])).values()];
    const extraLive = (await call<Live>("streams", { user_login: ALWAYS_CHECK, first: "100" })).data;
    cards = await cardsFor(users, new Set([...live, ...extraLive].map((l) => l.id)), 4, "week");
    if (language) cards = cards.filter((c) => c.language === language);
  }
  cards = cards.filter((c) => (c.duration ?? 0) >= 300);
  cache.set(key, { at: Date.now(), value: cards });
  return cards;
}

export async function lookUpVideo(id: string): Promise<{ userId: string; createdAt: string; views: number; channel: string } | null> {
  const v = (await call<Video>("videos", { id })).data[0];
  return v ? { userId: v.user_id, createdAt: v.created_at, views: v.view_count, channel: v.user_name } : null;
}

interface TwitchClip { video_id: string; vod_offset: number | null; duration: number; view_count: number; title: string }

/**
 * Every clip viewers made of this stream, with where in the VOD each one starts. Thousands
 * of people already pressing "clip" is the strongest highlight signal there is.
 */
export async function viewerClips(videoId: string, userId: string, createdAt: string, duration: number): Promise<Marker[]> {
  const start = new Date(createdAt).getTime();
  const base = {
    broadcaster_id: userId,
    started_at: new Date(start).toISOString(),
    ended_at: new Date(Math.min(Date.now(), start + (duration + 48 * 3600) * 1000)).toISOString(),
    first: "100",
  };
  const out: Marker[] = [];
  let after = "";
  for (let page = 0; page < 8; page++) {
    const res = await call<TwitchClip>("clips", { ...base, after });
    for (const c of res.data) {
      if (c.video_id !== videoId || c.vod_offset === null) continue;
      // People clip just after something happens, so the moment sits late in the clip.
      out.push({ at: c.vod_offset + c.duration * 0.65, views: c.view_count, title: c.title });
    }
    after = res.pagination?.cursor ?? "";
    if (!after) break;
  }
  return out;
}
