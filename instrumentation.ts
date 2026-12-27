export async function register() {
  // Next also compiles this file for its edge runtime. The nested check lets it drop the import there.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startWorker } = await import("./lib/publisher");
    await startWorker();
  }
}
