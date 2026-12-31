// Artifacts used from outside: one Worker that knows three people and nothing about documents.
// Everything it does with them goes through the package's interfaces. It adds two document types and an agent of its own.
import { Artifacts } from "artifacts/client";
import { builtInTypes, serveArtifacts } from "artifacts/worker";
import type { ArtifactsEnv } from "artifacts/worker";
import { board } from "./board";
import { checklist } from "./checklist";
import { helper } from "./helper";
import type { Asked } from "./helper";

const documents = serveArtifacts({ path: "/artifacts", types: [...builtInTypes, checklist, board] });
export class Artifact extends documents.Artifact {} // the documents know the same types
export class ArtifactIndex extends documents.ArtifactIndex {}
const PEOPLE: Record<string, { id: string; name: string }> = { mia: { id: "mia", name: "Mia" }, leo: { id: "leo", name: "Leo" }, kim: { id: "kim", name: "Kim" } };

export default {
  async fetch(request: Request, env: ArtifactsEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/artifacts/")) return documents.fetch(request, env);

    const artifacts = new Artifacts({ url: `${url.origin}/artifacts`, secret: env.ARTIFACTS_SECRET, fetch: (r) => documents.fetch(r, env) });
    // Here goes your own sign-in. This one believes whoever clicks a name, so it is for this machine only.
    if (request.method === "POST" && url.pathname.startsWith("/i-am/")) {
      const id = url.pathname.slice(6);
      if (!Object.hasOwn(PEOPLE, id)) return new Response("Nobody by that name", { status: 404 });
      await fill(artifacts);
      return new Response(null, { headers: { "set-cookie": `who=${id}; Path=/; HttpOnly; SameSite=Strict` } });
    }
    const id = /(?:^|; )who=(\w+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? "";
    const who = Object.hasOwn(PEOPLE, id) ? PEOPLE[id]! : null;
    if (!who) return new Response("Pick a name first", { status: 401 });

    // 1. A person's browser: the viewer in the page asks for this whenever it needs a new pass.
    if (url.pathname === "/pass") return new Response(await artifacts.passFor(who), { headers: { "cache-control": "no-store" } });

    // 2. An agent of yours, for the panel in the viewer. It works with this person's access, whatever the page asks for.
    // Each line of the answer is one event. When the page hangs up, because somebody pressed Stop, the agent stops too.
    if (request.method === "POST" && url.pathname === "/agent") {
      const asked = await request.json<Asked>();
      const events = helper(asked, artifacts.as({ agent: "helper", name: "Helper", for: who, session: asked.conversation.replace(/[^\w-]/g, "").slice(0, 64) }));
      const line = (value: object) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
      return new Response(new ReadableStream({
        async pull(stream) {
          try {
            const { value, done } = await events.next();
            if (done) stream.close(); else stream.enqueue(line(value));
          } catch (e) { stream.enqueue(line({ error: (e as Error).message, code: (e as { code?: string }).code })); stream.close(); }
        },
        async cancel() { await events.return(undefined); },
      }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
    }

    // 3. Somebody else's agent, such as Claude Code or Codex, over MCP.
    if (url.pathname === "/connect") return Response.json(await artifacts.mcp({ agent: "claude-code", name: "Claude", for: who }));
    return new Response("Not found", { status: 404 });
  },
};

/** Something to look at. A name that exists already is left as it is. */
async function fill(artifacts: Artifacts) {
  const make = (document: Parameters<Artifacts["create"]>[0]) => artifacts.create(document).catch((e) => { if (e.code !== "exists") throw e; });
  await make({ name: "trip", type: "html", title: "Weekend trip", content: "<article><h1>Weekend trip</h1><p>We leave on Friday at four.</p></article>", access: { members: { "user:mia": "manage", "user:leo": "edit", "user:kim": "view" } } });
  await make({ name: "surprise", type: "html", title: "Surprise for Kim", content: "<article><h1>Surprise for Kim</h1><p>The cake is in the blue box.</p></article>", access: { members: { "user:mia": "manage", "user:leo": "edit" } } });
  await make({ name: "stall", type: "board", title: "Stall ideas", content: `<board title="Stall ideas"><note x="8" y="10">Coffee first</note><note x="30" y="18">Lemon tart</note><note x="80" y="70">Card reader has no signal by the wall</note></board>`, access: { members: { "user:mia": "manage", "user:leo": "edit", "user:kim": "view" } } });
  await make({ name: "packing", type: "checklist", title: "What to pack", content: `<checklist title="What to pack"><item>Rain jackets</item><item done="yes" by="Leo">Maps</item><item>First aid kit</item></checklist>`, access: { members: { "user:mia": "manage", "user:leo": "edit", "user:kim": "view" } } });
}
