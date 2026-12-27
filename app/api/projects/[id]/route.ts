import { reply, type Ctx } from "@/lib/http";
import { deleteProject, kick } from "@/lib/pipeline";
import { update } from "@/lib/store";

export const POST = (_: Request, { params }: Ctx) => reply(async () => {
  await update("projects", (await params).id, (p) => { if (p.status === "error") { p.status = "queued"; p.stage = "Waiting"; p.error = undefined; } });
  void kick();
});
export const DELETE = (_: Request, { params }: Ctx) => reply(async () => deleteProject((await params).id));
