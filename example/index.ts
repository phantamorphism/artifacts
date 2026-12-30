// Artifacts used from outside: one Worker that knows three people and nothing about documents.
// Everything it does with them goes through the package's two interfaces, serveArtifacts and the client.
import { Artifacts } from "artifacts/client";
import { serveArtifacts } from "artifacts/worker";
import type { ArtifactsEnv } from "artifacts/worker";

export { Artifact, ArtifactIndex } from "artifacts/worker";

const documents = serveArtifacts({ path: "/artifacts" });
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

    // 2. An agent of yours. A model would choose these calls itself, from agent.tools().
    if (request.method === "POST" && url.pathname === "/agent") {
      const { artifact, words } = await request.json<{ artifact: string; words: string }>();
      const agent = artifacts.as({ agent: "helper", name: "Helper", for: who, session: crypto.randomUUID() });
      const read = await agent.call("artifact_read", { artifact });
      if (!read.ok) return Response.json(read);
      const text = words.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      return Response.json(await agent.call("artifact_edit", { artifact, old_string: "</article>", new_string: `<p>${text}</p>\n</article>` }));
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
}
