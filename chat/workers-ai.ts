// Cloudflare's Workers AI. It needs no key, only the binding: "ai": { "binding": "AI" } in wrangler.jsonc.
import type { ChatPlugin } from "../types/chat";
import { completions } from "./completions";
import { setting } from "./work";

/** Calls tools, and is one of the cheap ones, because nobody has picked it. */
const MODEL = "@cf/zai-org/glm-4.7-flash";
interface AI { run(model: string, input: object, options?: object): Promise<unknown> }

export const workersAI: ChatPlugin = {
  name: "workers-ai",
  needs: 'It needs the binding AI, which is "ai": { "binding": "AI" } in wrangler.jsonc.',
  find(env) {
    const ai = env.AI as AI | undefined;
    if (typeof ai?.run !== "function") return null;
    const model = setting(env, "ARTIFACTS_CHAT_MODEL") ?? MODEL;
    return { name: "Workers AI", provider: completions("Workers AI", model, async ({ model, ...input }, signal) => {
      let answer: unknown;
      try { answer = await ai.run(model, input, { signal }); } catch (e) { if (signal.aborted) throw e; throw new Error(`Workers AI refused the request for ${model}: ${String((e as Error)?.message ?? e).slice(0, 300)}`); }
      if (answer instanceof ReadableStream) return answer;
      // A model that can't stream gives its whole answer at once.
      return new Response(`data: ${JSON.stringify(whole(answer))}\n\ndata: [DONE]\n\n`).body!;
    }) };
  },
};
const whole = (answer: any) => (answer?.choices?.[0]?.message ? { choices: [{ delta: answer.choices[0].message, finish_reason: answer.choices[0].finish_reason }] } : answer);
