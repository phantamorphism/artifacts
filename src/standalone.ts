// A Worker with nothing but artifacts in it: a server of its own, that anything can use over HTTP, MCP and in a frame.
// Its front page is the viewer. With a key for a model, that has an agent to talk to, see chat/. This file isn't in the package.
import { Artifacts } from "artifacts/client";
import type { Role } from "artifacts/client";
import { claude } from "../chat/claude";
import { PAGE } from "../chat/page.gen";
import { answer, readAsked } from "../chat/provider";
import type { Provider, Tools } from "../chat/provider";
import { openPass } from "./pass";
import type { Pass } from "./pass";
import { serveArtifacts } from "./serve";
import type { ArtifactsEnv } from "./env";

export { Artifact } from "./artifact";
export { ArtifactIndex } from "./index-object";

interface Env extends ArtifactsEnv {
  /** Origins that may show documents in a frame, with spaces between. */
  ARTIFACTS_FRAME_ANCESTORS?: string;
  /** Turns on the chat in the viewer, with Claude. */
  ANTHROPIC_API_KEY?: string;
  /** Another model than the one in chat/claude.ts. */
  ANTHROPIC_MODEL?: string;
  ANTHROPIC_BASE_URL?: string;
}

/** Who answers in the chat. For another provider, change it here. */
function agentOf(env: Env): { id: string; name: string; provider: Provider } | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  return { id: "claude", name: "Claude", provider: claude({ apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL || undefined, baseURL: env.ANTHROPIC_BASE_URL || undefined }) };
}

let server: ReturnType<typeof serveArtifacts> | undefined;
export default {
  async fetch(request, env) {
    const documents = server ??= serveArtifacts({ frameAncestors: (env.ARTIFACTS_FRAME_ANCESTORS ?? "").split(/\s+/).filter(Boolean) });
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/") return page("page.html", "text/html");
    if (request.method === "GET" && ["/chat/page.js", "/chat/adapter.js"].includes(pathname)) return page(pathname.slice(6), "text/javascript");
    if (pathname === "/agent") return chat(request, env, documents);
    return documents.fetch(request, env);
  },
} satisfies ExportedHandler<Env>;

const page = (name: string, type: string) => new Response(PAGE[name], { headers: { "content-type": `${type}; charset=utf-8`, "cache-control": "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" } });

const refuse = (status: number, text: string) => Response.json({ ok: false, text }, { status });

/** GET says who answers here. POST has it answer the person whose pass it is, with their access and never more. */
async function chat(request: Request, env: Env, documents: ReturnType<typeof serveArtifacts>): Promise<Response> {
  const authorization = request.headers.get("authorization") ?? "";
  const { origin } = new URL(request.url);
  // The server knows best whether a pass counts: signed, not run out, not withdrawn. Asked again before each step, so an agent stops when its person is cut off.
  const refused = async () => { const r = await documents.fetch(new Request(`${origin}/v1/types`, { headers: { authorization } }), env); return r.ok ? null : r; };
  const no = await refused();
  if (no) return no;
  const agent = agentOf(env);
  if (!agent) return refuse(404, "There is no agent here.");
  if (request.method === "GET") return Response.json({ name: agent.name });
  if (request.method !== "POST") return refuse(405, "Use GET or POST.");
  const person = await openPass(env.ARTIFACTS_SECRET, authorization.replace(/^Bearer /i, "")) as unknown as Pass;
  if (person.kind !== "person") return refuse(403, "The chat is for people. Agents have the tools.");
  const asked = await readAsked(request);
  if (!asked) return refuse(400, "This is not a request to an agent.");

  const max: Role = person.max === "view" ? "view" : "edit";
  // A run of its own for each request: what it read for an earlier one, the model no longer has before it.
  const session = new Artifacts({ url: origin, secret: env.ARTIFACTS_SECRET, space: person.space, fetch: (r) => documents.fetch(r, env) })
    .as({ agent: agent.id, name: agent.name, for: { id: person.sub, name: person.name, groups: person.groups }, session: crypto.randomUUID().slice(0, 8) }, { max, document: person.doc, grant: person.grant, share: person.share });
  const tools: Tools = {
    tools: session.tools,
    call: async (...call) => { if (await refused()) throw new Error("Your access has ended."); return session.call(...call); },
  };
  return answer(agent.provider, asked, tools);
}
