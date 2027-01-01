// The server's side of the chat: who may use it, what a browser may send, and the answer as a stream. What answers is the
// host's choice, see artifacts/chat. Nothing in here knows a model.
import { waitUntil } from "cloudflare:workers";
import type { Asked, Chat, Provider, Tools } from "../types/chat";
import { Artifacts } from "./client";
import type { Session } from "./client";
import { atLeast } from "./access";
import type { ArtifactsEnv } from "./env";
import { CHAT, openPass } from "./pass";
import type { Pass } from "./pass";

const MAX = { body: 300_000, text: 20_000, before: 40 };
const refuse = (status: number, text: string) => Response.json({ ok: false, text }, { status });

/** Whether the chat is for whoever has this pass. Whoever has only a link to look at something doesn't spend what the chat costs. */
export const mayChat = (pass: Pick<Pass, "kind" | "max" | "grant">): boolean => pass.kind === "person" && pass.max !== "view" && (!pass.grant || Object.values(pass.grant).some((role) => atLeast(role, "edit")));

/**
 * For whoever answers in a chat. Others see an agent at work in a document for a minute after its last call, so it says
 * when it has finished. If it can't any more, the minute does it. `in` takes each call that it makes.
 */
export function presence(session: Session): { in(input: unknown): void; finished(): Promise<unknown> } {
  const touched = new Set<string>(); // also where it was refused something, because it was there
  return {
    in(input) { const about = (input as { artifact?: unknown } | null)?.artifact; if (typeof about === "string") touched.add(about); },
    finished: () => Promise.all([...touched].map((artifact) => session.call("artifact_wait", { artifact, seconds: 1, done: true }).catch(() => {}))),
  };
}

/** GET says who answers here, if anybody does. POST has it answer the person whose pass it is, with their access and never more. */
export async function talk(chat: Chat | undefined, request: Request, env: ArtifactsEnv, base: string, server: (request: Request) => Promise<Response>): Promise<Response> {
  const authorization = request.headers.get("authorization") ?? "";
  // The server knows best whether a pass counts: signed, not run out, not withdrawn. Asked again before each step, so an agent stops when its person is cut off.
  const refused = async () => { const r = await server(new Request(`${base}/v1/types`, { headers: { authorization } })); return r.ok ? null : r; };
  const no = await refused();
  if (no) return no;
  if (request.method !== "GET" && request.method !== "POST") return refuse(405, "Use GET or POST.");
  const person = await openPass(env.ARTIFACTS_SECRET, authorization.replace(/^Bearer /i, "")) as unknown as Pass;
  const may = mayChat(person);
  const behind = chat && may ? await chat.behind(env as unknown as Record<string, unknown>) : null;
  if (request.method === "GET") return Response.json(behind ? { name: behind.name, ...("problem" in behind && { problem: behind.problem }) } : { name: null }, { headers: { "cache-control": "no-store" } });
  if (person.kind !== "person") return refuse(403, "The chat is for people. Agents have the tools.");
  if (!may) return refuse(403, "The chat is for people who may change something.");
  if (!behind) return refuse(404, "There is no chat here.");
  if ("problem" in behind) return refuse(503, behind.problem);
  const asked = await readAsked(request);
  if (!asked) return refuse(400, "This is not a request to the chat.");

  // A run of its own for each request: what it read for an earlier one, the model no longer has before it.
  const session = new Artifacts({ url: base, secret: env.ARTIFACTS_SECRET, space: person.space, fetch: server })
    .as({ agent: CHAT, name: behind.name, for: { id: person.sub, name: person.name, groups: person.groups }, session: crypto.randomUUID().slice(0, 8) }, { max: "edit", document: person.doc, grant: person.grant, share: person.share });
  const here = presence(session);
  return answer(behind.provider, asked, {
    tools: session.tools,
    call: async (...call) => { if (await refused()) throw new Error("Your access has ended."); here.in(call[1]); return session.call(...call); },
  }, () => waitUntil(here.finished())); // the answer doesn't wait for it
}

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

/** The answer to a browser: a line of JSON per event. When the browser hangs up, the provider stops. over: it has ended, in whatever way. */
export function answer(provider: Provider, asked: Asked, tools: Tools, over = () => {}): Response {
  const stop = new AbortController();
  const events = provider(asked, tools, stop.signal)[Symbol.asyncIterator]();
  const bytes = new TextEncoder(), line = (value: object) => bytes.encode(`${JSON.stringify(value)}\n`);
  let pulse: ReturnType<typeof setInterval>;
  return new Response(new ReadableStream({
    start(stream) { pulse = setInterval(() => { if ((stream.desiredSize ?? 0) >= 0) stream.enqueue(bytes.encode("\n")); }, PULSE_MS); },
    async pull(stream) {
      try {
        const { value, done } = await events.next();
        if (done) { clearInterval(pulse); over(); stream.close(); } else stream.enqueue(line(value));
      } catch (e) {
        clearInterval(pulse);
        if (stop.signal.aborted) return;
        over();
        stream.enqueue(line({ error: e instanceof Error ? e.message : String(e) }));
        stream.close();
      }
    },
    cancel() { clearInterval(pulse); stop.abort(); over(); },
  }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
