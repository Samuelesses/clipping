import { z } from "zod";
import { reply, type Ctx } from "@/lib/http";
import { deleteProject, kick } from "@/lib/pipeline";
import { stopPosts } from "@/lib/publisher";
import { list, update } from "@/lib/store";

const Body = z.object({ more: z.number().int().min(1).max(50).optional(), stopPosting: z.boolean().optional() });

export const POST = (req: Request, { params }: Ctx) => reply(async () => {
  const { id } = await params;
  const b = Body.safeParse(await req.json());
  if (!b.success) throw new Error("Pick a number of clips from 1 to 50.");
  if (b.data.stopPosting) return stopPosts(id);
  const { more } = b.data;
  const made = more ? (await list("clips")).filter((c) => c.projectId === id && c.status === "ready" && !c.copyOf).length : 0;
  await update("projects", id, (p) => {
    if (more) {
      const busy = p.status === "running" || p.status === "queued";
      p.target = (busy ? p.target : made) + more;
      if (p.status === "done") { p.status = "queued"; p.stage = "Waiting"; }
    }
    if (p.status === "error") { p.status = "queued"; p.stage = "Waiting"; p.error = undefined; } });
  void kick();
});
export const DELETE = (_: Request, { params }: Ctx) => reply(async () => deleteProject((await params).id));
