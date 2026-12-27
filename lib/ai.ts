import type OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { ZodType } from "zod";
import { createOpenAIClient } from "./openaiKey";
import { NonRetryableError, withRetry } from "./retry";

/** The scout reads existing transcripts, so it is the cheaper model. The editor makes the final call on each clip. */
const MODELS = {
  scout: [process.env.OPENAI_SCOUT_MODEL, "gpt-6.1-terra", "gpt-5.2"],
  editor: [process.env.OPENAI_EDITOR_MODEL, "gpt-6.2-sol", "gpt-5.2"],
};
const missing = new Set<string>();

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
          if (e.status === 401) throw new NonRetryableError("OpenAI rejected your API key. Check it in Settings.");
          if (e.code === "insufficient_quota") throw new NonRetryableError("Your OpenAI account is out of credit. Top it up, then retry.");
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
