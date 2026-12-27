import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { ZodType } from "zod";
import { createOpenAIClient } from "./openaiKey";
import { FatalError, NonRetryableError, withRetry } from "./retry";

/** The scout reads existing transcripts, so it is the cheaper model. The editor makes the final call on each clip. */
const MODELS = {
  scout: [process.env.OPENAI_SCOUT_MODEL, "gpt-6.1-terra", "gpt-5.2"],
  editor: [process.env.OPENAI_EDITOR_MODEL, "gpt-6.2-sol", "gpt-5.2"],
};
const missing = new Set<string>();

/** Turns an error that affects every request into one clear sentence. */
export function accountProblem(err: unknown): string | null {
  const e = err as { status?: number; code?: string | null; message?: string };
  if (e.code === "insufficient_quota") return "That OpenAI account has no credit. Add some at platform.openai.com, under Billing.";
  if (e.status === 401) return "OpenAI rejected that key. Copy it again, or make a new one at platform.openai.com/api-keys.";
  if (e.status === 403) return "That OpenAI key isn't allowed to do this. Make a new one with All permissions.";
  return null;
}

/** Makes one tiny real request, so a key is only accepted if it can do the actual work. */
export async function checkKey(apiKey?: string): Promise<void> {
  const client = apiKey ? new OpenAI({ apiKey, timeout: 30_000, maxRetries: 0 }) : await createOpenAIClient();
  for (const model of MODELS.scout) {
    if (!model) continue;
    try {
      await client.chat.completions.create({ model, messages: [{ role: "user", content: "Say ok" }], max_completion_tokens: 16 });
      return;
    } catch (err) {
      const problem = accountProblem(err);
      if (problem) throw new FatalError(problem);
      const e = err as { status?: number; code?: string | null; message?: string };
      if (e.status === 404 || e.code === "model_not_found") continue;
      // It got past the key check and ran out of room to answer, or OpenAI is busy: the key itself is fine.
      if (e.status === 400 || e.status === 429) return;
      throw new Error("Couldn't reach OpenAI to check the key. Try again in a minute.");
    }
  }
  throw new FatalError("That OpenAI account can't use the models this needs.");
}

export async function ask<T>(role: keyof typeof MODELS, name: string, schema: ZodType<T>, system: string, user: string | OpenAI.Chat.ChatCompletionContentPart[]): Promise<T> {
  const client = await createOpenAIClient();
  for (const model of MODELS[role]) {
    if (!model || missing.has(model)) continue;
    try {
      return await withRetry(async () => {
        try {
          const res = await client.chat.completions.parse({
            model,
            messages: [{ role: "system", content: system }, { role: "user", content: user }],
            response_format: zodResponseFormat(schema, name),
          });
          const parsed = res.choices[0]?.message.parsed;
          if (!parsed) throw new Error("The model sent back an empty answer.");
          return parsed as T;
        } catch (err) {
          const e = err as { status?: number; code?: string };
          const problem = accountProblem(err);
          if (problem) throw new FatalError(problem);
          if (e.status === 404 || e.code === "model_not_found") {
            missing.add(model);
            throw new NonRetryableError("model-missing");
          }
          throw err;
        }
      });
    } catch (err) {
      if ((err as Error).message !== "model-missing") throw err;
    }
  }
  throw new Error("Your OpenAI account can't use any of the models this needs. Set OPENAI_SCOUT_MODEL and OPENAI_EDITOR_MODEL in .env.local.");
}
