// A model that speaks OpenAI's chat completions, with the documents' tools. Many do: OpenRouter, servers on one's own
// machine, Workers AI. Where they differ, this takes what each of them sends.
import type { Asked, Provider } from "../types/chat";
import { ASK, doing, earlier, linesOf, MAX_ROUNDS, open, SYSTEM, TOO_MANY, Work } from "./work";

/** Sends one request and returns its stream of events. Throws what the person should read. */
export type Send = (body: { model: string; stream: true; messages: unknown[]; tools: unknown[] }, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;

interface Call { id: string; name: string; input: string; /** What some models need to get back, such as a signature of their thoughts. */ more: Record<string, unknown> }

export function completions(name: string, model: string, send: Send): Provider {
  return async function* (asked, session, signal) {
    yield { type: "activity", text: "Thinking" };
    const work = new Work(session);
    const tools = (await work.tools()).map(({ name, description, input_schema }) => ({ type: "function", function: { name, description, parameters: input_schema } }));
    const messages: unknown[] = conversation(asked);
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let text = "", reasoning = "", why: string | null = null, over = false;
      const details: unknown[] = [], calls: Call[] = [];
      try {
        for await (const line of linesOf(await send({ model, stream: true, messages, tools }, signal))) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") { over = true; break; }
          let m: any;
          try { m = JSON.parse(data); } catch { continue; }
          if (m.error) throw new Error(`${name} has a problem: ${String(m.error.message ?? m.error).slice(0, 300)}`);
          const choice = m.choices?.[0], delta = choice?.delta ?? (typeof m.response === "string" || m.tool_calls ? { content: m.response, tool_calls: m.tool_calls } : {});
          if (typeof delta.content === "string" && delta.content) { text += delta.content; yield { type: "text", text: delta.content }; }
          if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
          if (Array.isArray(delta.reasoning_details)) details.push(...delta.reasoning_details);
          for (const part of delta.tool_calls ?? []) {
            const { index, id, type: _type, function: f = part, ...more } = part;
            // A part belongs to the call with its number. Some servers send whole calls and no numbers.
            const at = Number.isInteger(index) ? index : id || f.name ? calls.length : calls.length - 1;
            const call = calls[at] ??= { id: id || `call_${crypto.randomUUID().slice(0, 12)}`, name: "", input: "", more: "function" in part ? more : {} };
            if (f.name && !call.name) { call.name = f.name; if (f.name !== ASK) yield { type: "activity", text: doing(f.name) }; }
            if (f.arguments !== undefined && f.arguments !== null) call.input += typeof f.arguments === "string" ? f.arguments : JSON.stringify(f.arguments);
          }
          if (choice?.finish_reason) why = choice.finish_reason;
        }
      } catch (e) {
        if (signal.aborted) return;
        throw e;
      }
      if (signal.aborted) return;
      // A call that was cut off may still look whole, so nothing is run unless the answer came to its end.
      if (why === "length") throw new Error("The answer got too long. Ask for it in smaller parts.");
      if (why === "content_filter") throw new Error(`${name} declined to answer this.`);
      if (!why && !over) throw new Error(`${name} stopped in the middle of its answer. Try again.`);
      const made = calls.filter((c) => c?.name);
      if (!made.length) return;

      messages.push({ role: "assistant", content: text || null, ...(reasoning && { reasoning_content: reasoning }), ...(details.length && { reasoning_details: details }),
        tool_calls: made.map((c) => ({ ...c.more, id: c.id, type: "function", function: { name: c.name, arguments: c.input || "{}" } })) });
      for (const { id, name, input } of made) {
        if (signal.aborted) return;
        let read: unknown;
        try { read = JSON.parse(input || "{}"); } catch { messages.push({ role: "tool", tool_call_id: id, content: "The arguments were not JSON. Nothing was done." }); continue; }
        const result = yield* work.call(name, read, id);
        messages.push({ role: "tool", tool_call_id: id, content: result.failed ? `Error: ${result.text}` : result.text });
      }
      if (work.question) { yield work.question; return; }
      if (text) yield { type: "text", text: "\n\n" }; // what comes next is another paragraph
      yield { type: "activity", text: "Thinking" };
    }
    throw new Error(TOO_MANY);
  };
}

const conversation = (asked: Asked) => [{ role: "system", content: SYSTEM }, ...earlier(asked), { role: "user", content: `${open(asked)}\n\nThey write:\n${asked.text}` }];
