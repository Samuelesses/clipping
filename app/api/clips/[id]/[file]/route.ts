import { createReadStream } from "fs";
import fs from "fs/promises";
import { Readable } from "stream";
import type { Ctx } from "@/lib/http";
import { clipFile, isId, posterFile } from "@/lib/store";

export async function GET(req: Request, { params }: Ctx<{ id: string; file: string }>) {
  const { id, file } = await params;
  if (!isId(id) || !["video", "poster"].includes(file)) return new Response(null, { status: 404 });
  const target = file === "video" ? clipFile(id) : posterFile(id);
  const size = (await fs.stat(target).catch(() => null))?.size;
  if (!size) return new Response(null, { status: 404 });
  const headers: Record<string, string> = { "Content-Type": file === "video" ? "video/mp4" : "image/jpeg", "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=86400" };
  if (new URL(req.url).searchParams.has("download")) headers["Content-Disposition"] = `attachment; filename="clip-${id}.mp4"`;
  // Safari won't play a video unless the server answers range requests.
  const m = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  let start = 0, end = size - 1;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  }
  headers["Content-Length"] = String(end - start + 1);
  return new Response(Readable.toWeb(createReadStream(target, { start, end })) as ReadableStream, { status: headers["Content-Range"] ? 206 : 200, headers });
}
