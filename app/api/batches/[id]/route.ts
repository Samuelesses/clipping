import { reply, type Ctx } from "@/lib/http";
import { decideWinners, postWinner } from "@/lib/publisher";
import { getSettings, update } from "@/lib/store";

export const POST = (req: Request, { params }: Ctx) => reply(async () => {
  const { id } = await params;
  const { action } = (await req.json()) as { action: string };
  if (action === "close") {
    await update("batches", id, (b) => { b.closed = true; });
    await decideWinners();
  } else if (action === "tiktok") {
    void postWinner(id, (await getSettings()).tiktokAuto);
  } else if (action === "tiktok-done") {
    await update("batches", id, (b) => { b.tiktok = { state: "posted", at: Date.now() }; });
  } else throw new Error("Unknown action.");
});
