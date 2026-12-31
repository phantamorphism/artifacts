// What stands behind the viewer's chat, on the server. A provider answers one request: a model with the tools, as in
// claude.ts, or a harness or service that is somewhere else. It says so in the events of artifacts/agent, and that is
// all that the rest here knows about it.
import type { Session } from "artifacts/client";
import type { AgentEvent, AgentRequest } from "artifacts/agent";

/** What somebody wrote, and what was said before in the same conversation, oldest first. */
export type Asked = AgentRequest & { before: { from: "person" | "agent"; text: string }[] };
/** The tools, in the name of the person who asks. It can do what they may do, and no more. */
export type Tools = Pick<Session, "tools" | "call">;
/** Returning means finished, throwing means failed, and the person sees the error's message. When signal aborts, they pressed Stop. */
export type Provider = (asked: Asked, tools: Tools, signal: AbortSignal) => AsyncIterable<AgentEvent>;

const MAX = { body: 300_000, text: 20_000, before: 40 };

/** Checks what a browser sent, because anybody with a pass can send anything. Null when it isn't a request. */
export async function readAsked(request: Request): Promise<Asked | null> {
  const text = await request.text();
  if (text.length > MAX.body) return null;
  let m: any;
  try { m = JSON.parse(text); } catch { return null; }
  const string = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
  if (!m || !string(m.conversation, 100) || !string(m.text, MAX.text) || !m.text.trim() || !Array.isArray(m.before)) return null;
  const { document: d, selection: s } = m;
  if (d && !(string(d.address, 200) && string(d.type, 50) && string(d.title, 500) && Number.isInteger(d.version))) return null;
  if (s && !(Array.isArray(s.ids) && s.ids.length <= 50 && s.ids.every((id: unknown) => string(id, 100)) && string(s.text, 5000))) return null;
  if (!m.before.every((b: any) => b && ["person", "agent"].includes(b.from) && string(b.text, MAX.body))) return null;
  return {
    conversation: m.conversation, text: m.text, before: m.before.slice(-MAX.before).map((b: any) => ({ from: b.from, text: b.text })),
    document: d ? { address: d.address, type: d.type, title: d.title, version: d.version } : null, selection: s ? { ids: s.ids, text: s.text } : null,
  };
}

/** An empty line now and then, while the provider thinks. It keeps the connection from being closed for its silence, and only by writing does a server find out that the browser has hung up. */
const PULSE_MS = 2000;

/** The answer to a browser: a line of JSON per event, which adapter.js reads. When the browser hangs up, the provider stops. */
export function answer(provider: Provider, asked: Asked, tools: Tools): Response {
  const stop = new AbortController();
  const events = provider(asked, tools, stop.signal)[Symbol.asyncIterator]();
  const bytes = new TextEncoder(), line = (value: object) => bytes.encode(`${JSON.stringify(value)}\n`);
  let pulse: ReturnType<typeof setInterval>;
  return new Response(new ReadableStream({
    start(stream) { pulse = setInterval(() => { if ((stream.desiredSize ?? 0) >= 0) stream.enqueue(bytes.encode("\n")); }, PULSE_MS); },
    async pull(stream) {
      try {
        const { value, done } = await events.next();
        if (done) { clearInterval(pulse); stream.close(); } else stream.enqueue(line(value));
      } catch (e) {
        clearInterval(pulse);
        if (stop.signal.aborted) return;
        stream.enqueue(line({ error: e instanceof Error ? e.message : String(e) }));
        stream.close();
      }
    },
    cancel() { clearInterval(pulse); stop.abort(); },
  }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
