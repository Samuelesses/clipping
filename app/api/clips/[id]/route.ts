import { z } from "zod";
import { reply, type Ctx } from "@/lib/http";
import { render } from "@/lib/pipeline";
import { runRush, testTiktok, uploadTimes } from "@/lib/publisher";
import { get, update } from "@/lib/store";

const Body = z.object({
  decision: z.enum(["pending", "approved", "rejected"]).optional(),
  hook: z.string().max(90).optional(), title: z.string().min(1).max(100).optional(), description: z.string().max(1000).optional(),
  layout: z.enum(["split", "focus", "fit"]).optional(), cuts: z.boolean().optional(),
  start: z.number().min(0).optional(), end: z.number().min(0).optional(),
  render: z.boolean().optional(), retryUpload: z.boolean().optional(),
});

export const PATCH = (req: Request, { params }: Ctx) => reply(async () => {
  const { id } = await params;
  const b = Body.parse(await req.json());
  const clip = await get("clips", id);
  if (!clip) throw new Error("That clip no longer exists.");
  const start = b.start ?? clip.plan.start, end = b.end ?? clip.plan.end;
  if (end - start < 3 || end - start > 60) throw new Error("A clip has to be between 3 and 60 seconds.");
  if (b.layout === "split" && !clip.plan.facecam) throw new Error("No camera was found in this clip.");
  const posted = clip.youtube?.state === "posted" || clip.youtube?.state === "uploading";
  if (posted && (b.render || b.decision)) throw new Error("This clip has already gone to YouTube.");
  await update("clips", id, (c) => {
    if (b.decision) c.decision = b.decision;
    if (b.hook !== undefined) c.hook = b.hook;
    if (b.title) c.title = b.title.replace(/[<>]/g, "");
    if (b.description !== undefined) c.description = b.description.replace(/[<>]/g, "");
    if (b.layout) c.plan.layout = b.layout;
    if (b.cuts !== undefined) c.plan.cuts = b.cuts;
    c.sourceStart += start - c.plan.start; // keeps track of which part of the stream is used
    c.plan.start = start; c.plan.end = end;
    if (b.retryUpload && c.youtube?.state === "failed") delete c.youtube;
  });
  if (b.render) void render(id);
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("upload"), times: z.number().int().min(1).max(50) }),
  z.object({ action: z.literal("tiktok-test") }),
]);

export const POST = (req: Request, { params }: Ctx) => reply(async () => {
  const { id } = await params;
  const b = Action.safeParse(await req.json());
  if (!b.success) throw new Error("Pick a number of uploads from 1 to 50.");
  if (b.data.action === "upload") {
    await uploadTimes(id, b.data.times);
    void runRush();
  } else {
    const clip = await get("clips", id);
    if (clip?.status !== "ready") throw new Error("That clip isn't ready yet.");
    if (clip.tiktokTest?.state !== "running") void testTiktok(id);
  }
});
