import crypto from "crypto";
import { createReadStream } from "fs";
import fs from "fs/promises";
import { Readable } from "stream";
import { getSecrets, updateSecrets } from "./store";
import type { Clip } from "./types";

const API = process.env.YOUTUBE_API_BASE || "https://www.googleapis.com";
const ANALYTICS = process.env.YOUTUBE_ANALYTICS_BASE || "https://youtubeanalytics.googleapis.com";
const TOKEN = process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const SCOPES = ["youtube.upload", "youtube.readonly", "yt-analytics.readonly"].map((s) => `https://www.googleapis.com/auth/${s}`);

/** Why an upload stopped, so the queue knows whether to wait or to give up on the clip. */
export class UploadError extends Error {
  constructor(message: string, readonly kind: "channel-limit" | "quota" | "login" | "clip" | "unknown") { super(message); }
}

const shared = globalThis as typeof globalThis & { __clippingOauth?: { state: string; verifier: string; redirect: string } };

/** Accepts the JSON file Google Cloud lets you download. */
export function parseClientFile(text: string) {
  let json: { installed?: { client_id?: string; client_secret?: string }; web?: unknown };
  try { json = JSON.parse(text); } catch { throw new Error("That isn't the JSON file from Google Cloud."); }
  if (json.web) throw new Error("That's a Web application client. Create one of type Desktop app and use its file.");
  const { client_id: clientId, client_secret: clientSecret } = json.installed ?? {};
  if (!clientId || !clientSecret) throw new Error("That file has no client ID in it. Download it again from Google Cloud.");
  return { clientId, clientSecret };
}

export async function startLogin(origin: string): Promise<string> {
  const { youtubeClient } = await getSecrets();
  if (!youtubeClient) throw new Error("Add your Google client file first.");
  const state = crypto.randomBytes(16).toString("hex"), verifier = crypto.randomBytes(32).toString("base64url");
  const redirect = `${origin}/api/youtube/callback`;
  shared.__clippingOauth = { state, verifier, redirect };
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: youtubeClient.clientId, redirect_uri: redirect, response_type: "code", scope: SCOPES.join(" "), access_type: "offline", prompt: "consent",
    state, code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  })}`;
}

interface TokenReply { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string }
async function tokenCall(params: Record<string, string>): Promise<TokenReply> {
  const { youtubeClient } = await getSecrets();
  if (!youtubeClient) throw new UploadError("YouTube isn't connected.", "login");
  const res = await fetch(TOKEN, { method: "POST", body: new URLSearchParams({ client_id: youtubeClient.clientId, client_secret: youtubeClient.clientSecret, ...params }) });
  const data = (await res.json().catch(() => ({}))) as TokenReply;
  if (data.error === "invalid_grant") throw new UploadError("Your YouTube login has expired. Connect it again in Settings.", "login");
  if (!res.ok) throw new UploadError(`Google login failed: ${data.error_description ?? data.error ?? res.status}`, "unknown");
  return data;
}

export async function finishLogin(code: string, state: string) {
  const pending = shared.__clippingOauth;
  if (!pending || pending.state !== state) throw new Error("That login link has expired. Start again from Settings.");
  shared.__clippingOauth = undefined;
  const t = await tokenCall({ code, code_verifier: pending.verifier, redirect_uri: pending.redirect, grant_type: "authorization_code" });
  if (!t.access_token || !t.refresh_token) throw new Error("Google didn't return a login. Try connecting again.");
  const res = await fetch(`${API}/youtube/v3/channels?part=snippet&mine=true`, { headers: { Authorization: `Bearer ${t.access_token}` } });
  const data = (await res.json()) as { items?: { snippet: { title: string } }[]; error?: { message: string } };
  if (!res.ok) throw new Error(data.error?.message ?? "Couldn't read your channel. Check that YouTube Data API v3 is switched on.");
  const channel = data.items?.[0]?.snippet.title;
  if (!channel) throw new Error("That Google account has no YouTube channel.");
  await updateSecrets((s) => { s.youtube = { refreshToken: t.refresh_token!, accessToken: t.access_token!, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000, channel }; });
}

async function accessToken(): Promise<string> {
  const { youtube } = await getSecrets();
  if (!youtube) throw new UploadError("YouTube isn't connected.", "login");
  if (youtube.expiresAt > Date.now() + 60_000) return youtube.accessToken;
  const t = await tokenCall({ refresh_token: youtube.refreshToken, grant_type: "refresh_token" });
  await updateSecrets((s) => { if (s.youtube) { s.youtube.accessToken = t.access_token!; s.youtube.expiresAt = Date.now() + (t.expires_in ?? 3600) * 1000; } });
  return t.access_token!;
}

async function fail(res: Response): Promise<never> {
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
  const reason = body.error?.errors?.[0]?.reason ?? "";
  const message = body.error?.message?.replace(/<[^>]+>/g, "") ?? `YouTube returned ${res.status}`;
  if (reason === "uploadLimitExceeded") throw new UploadError("Your channel has hit YouTube's daily upload limit.", "channel-limit");
  if (/quota|rateLimit/i.test(reason) || res.status === 429) throw new UploadError("Your Google project has used today's 100 uploads.", "quota");
  if (res.status === 401) throw new UploadError("Your YouTube login has expired. Connect it again in Settings.", "login");
  if (res.status === 400) throw new UploadError(message, "clip");
  throw new UploadError(message, "unknown");
}

export async function upload(clip: Clip, file: string): Promise<string> {
  const token = await accessToken();
  const { size } = await fs.stat(file);
  const tags = clip.hashtags.map((h) => `#${h}`).join(" ");
  const start = await fetch(`${API}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,paidProductPlacementDetails`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Upload-Content-Length": String(size), "X-Upload-Content-Type": "video/mp4" },
    body: JSON.stringify({
      snippet: { title: clip.title.slice(0, 100), description: `${clip.description}\n\n${tags}`.trim(), tags: clip.hashtags, categoryId: "20" },
      status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
      paidProductPlacementDetails: { hasPaidProductPlacement: false },
    }),
  });
  if (!start.ok) await fail(start);
  const session = start.headers.get("location");
  if (!session) throw new UploadError("YouTube didn't start the upload.", "unknown");
  const res = await fetch(session, {
    method: "PUT",
    headers: { "Content-Type": "video/mp4", "Content-Length": String(size) },
    body: Readable.toWeb(createReadStream(file)) as unknown as BodyInit,
    duplex: "half",
  } as RequestInit);
  if (!res.ok) await fail(res);
  return ((await res.json()) as { id: string }).id;
}

export async function stats(ids: string[]): Promise<Map<string, { views: number; likes: number; watched: number | null }>> {
  const token = await accessToken();
  const headers = { Authorization: `Bearer ${token}` };
  const out = new Map<string, { views: number; likes: number; watched: number | null }>();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const res = await fetch(`${API}/youtube/v3/videos?part=statistics&id=${batch.join(",")}`, { headers });
    if (!res.ok) await fail(res);
    const data = (await res.json()) as { items: { id: string; statistics: { viewCount?: string; likeCount?: string } }[] };
    for (const v of data.items) out.set(v.id, { views: Number(v.statistics.viewCount ?? 0), likes: Number(v.statistics.likeCount ?? 0), watched: null });

    // How much of each clip people watched. YouTube fills this in a day or two late, so it is a bonus rather than a requirement.
    const report = await fetch(`${ANALYTICS}/v2/reports?${new URLSearchParams({
      ids: "channel==MINE", startDate: "2020-01-01", endDate: new Date().toISOString().slice(0, 10), metrics: "views,averageViewPercentage", dimensions: "video", filters: `video==${batch.join(",")}`,
    })}`, { headers }).catch(() => null);
    if (report?.ok) for (const [id, , pct] of ((await report.json()) as { rows?: [string, number, number][] }).rows ?? []) {
      const s = out.get(id);
      if (s && pct > 0) s.watched = pct;
    }
  }
  return out;
}
