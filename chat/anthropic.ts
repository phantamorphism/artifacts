// Claude over Anthropic's API, with a key.
import Anthropic from "@anthropic-ai/sdk";
import type { Asked, ChatPlugin, Provider } from "../types/chat";
import { ASK, doing, earlier, MAX_ROUNDS, open, setting, SYSTEM, TOO_MANY, Work } from "./work";

type Beta = Anthropic.Beta.Messages.BetaMessage;
type Message = Anthropic.Beta.Messages.BetaMessageParam;
type Tool = Anthropic.Beta.Messages.BetaTool;

export interface ClaudeOptions {
  apiKey: string;
  /** Any current model. */
  model?: string;
  /** Another address that speaks the same API. */
  baseURL?: string;
}

const MODEL = "claude-opus-5-6";

export const anthropic: ChatPlugin = {
  name: "anthropic",
  needs: "It needs ANTHROPIC_API_KEY.",
  find(env) {
    const apiKey = setting(env, "ANTHROPIC_API_KEY");
    return apiKey ? { name: "Claude", provider: claude({ apiKey, model: setting(env, "ARTIFACTS_CHAT_MODEL") ?? setting(env, "ANTHROPIC_MODEL"), baseURL: setting(env, "ANTHROPIC_BASE_URL") }) } : null;
  },
};

export function claude({ apiKey, model = MODEL, baseURL }: ClaudeOptions): Provider {
  const client = new Anthropic({ apiKey, baseURL });
  return async function* (asked, session, signal) {
    yield { type: "activity", text: "Thinking" };
    const work = new Work(session);
    const tools = await work.tools() as Tool[];
    const messages: Message[] = conversation(asked);
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const stream = client.beta.messages.stream({
          model, max_tokens: 64_000, system: SYSTEM, tools, messages, cache_control: { type: "ephemeral" },
          // When this model declines something that another one would do, the API lets that one answer.
          ...(model === MODEL && { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        }, { signal });
        let spoke = false;
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            spoke = true;
            yield { type: "text", text: event.delta.text };
          } else if (event.type === "content_block_start" && event.content_block.type === "tool_use" && event.content_block.name !== ASK) yield { type: "activity", text: doing(event.content_block.name) };
        }
        const message = await stream.finalMessage();
        const { said, calls } = parts(message);
        if (message.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: said }); continue; }
        if (message.stop_reason === "refusal") throw new Error("Claude declined to answer this.");
        if (message.stop_reason === "max_tokens") throw new Error("The answer got too long. Ask for it in smaller parts.");
        if (message.stop_reason !== "tool_use") {
          if (message.stop_reason !== "end_turn" && message.stop_reason !== "stop_sequence") throw new Error(`Claude stopped early (${message.stop_reason}).`);
          return;
        }

        messages.push({ role: "assistant", content: said });
        const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
        for (const { id, name, input } of calls) {
          if (signal.aborted) return;
          const { text, failed } = yield* work.call(name, input, id);
          results.push({ type: "tool_result", tool_use_id: id, content: text, is_error: failed });
        }
        if (work.question) { yield work.question; return; }
        messages.push({ role: "user", content: results });
        if (spoke) yield { type: "text", text: "\n\n" }; // what comes next is another paragraph
        yield { type: "activity", text: "Thinking" };
      }
      throw new Error(TOO_MANY);
    } catch (e) {
      if (signal.aborted) return;
      throw explained(e);
    }
  };
}

/** What Claude said, as it goes back to it, and the tools it calls. After a fallback, what the first model had begun doesn't count any more, except for its words. */
function parts({ content }: Beta): { said: Beta["content"]; calls: Anthropic.Beta.Messages.BetaToolUseBlock[] } {
  const from = content.findLastIndex((b) => b.type === "fallback");
  const said = content.filter((b, i) => i >= from || b.type === "text" || b.type === "fallback");
  return { said, calls: said.filter((b) => b.type === "tool_use") };
}

const conversation = (asked: Asked): Message[] => [...earlier(asked), { role: "user", content: [{ type: "text", text: open(asked) }, { type: "text", text: asked.text }] }];

/** The person can do something about some errors, so those are said in words. */
function explained(e: unknown): Error {
  if (e instanceof Anthropic.AuthenticationError) return new Error("Anthropic doesn't accept the API key. Check ANTHROPIC_API_KEY.");
  if (e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError) return new Error(`This API key can't use the model: ${e.message}`);
  if (e instanceof Anthropic.RateLimitError) return new Error("The API key has reached its limit for now. Try again in a moment.");
  if (e instanceof Anthropic.APIConnectionError) return new Error("Claude can't be reached. Try again in a moment.");
  if (e instanceof Anthropic.InternalServerError) return new Error("Claude has a problem at the moment. Try again in a moment.");
  return e instanceof Error ? e : new Error(String(e));
}
