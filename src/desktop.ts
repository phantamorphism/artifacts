// The server of npm start as a desktop app, on Cell. app.json names this file. It isn't in the package.
//
// Two things are different there. Nobody is around to make a secret, so the app makes its own on the first start. And
// only the app's own windows get past Cell's gate, so whoever opens /start is the person at this computer.
import { DurableObject } from "cloudflare:workers";
import { Artifacts } from "artifacts/client";
import { id } from "../app.json";
import { addExamples } from "../scripts/examples.mjs";
import server from "./standalone";

export { Artifact, ArtifactIndex, Chat, ChatDesk } from "./standalone";

type Env = Omit<Parameters<typeof server.fetch>[1], "ARTIFACTS_SECRET" | "DESK"> & { DESK: DurableObjectNamespace<Desk> };

/** What this computer's copy keeps for itself. There is one. */
export class Desk extends DurableObject<Env> {
  secret(): string {
    const kept = this.ctx.storage.kv.get<string>("secret");
    if (kept) return kept;
    const made = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    this.ctx.storage.kv.put("secret", made);
    return made;
  }
  private adding: Promise<void> | undefined;
  /** Once, so that somebody who deletes the examples is rid of them. */
  async examples(origin: string): Promise<void> {
    if (this.ctx.storage.kv.get("examples")) return;
    await (this.adding ??= (async () => {
      const env = { ...this.env, ARTIFACTS_SECRET: this.secret() };
      await addExamples(new Artifacts({ url: origin, secret: env.ARTIFACTS_SECRET, fetch: async (request) => server.fetch(request as Parameters<typeof server.fetch>[0], env) }));
      this.ctx.storage.kv.put("examples", true);
    })().finally(() => { this.adding = undefined; }));
  }
}

const YEAR = 365 * 24 * 3600;
let secret: Promise<string> | undefined;

/**
 * The page that may show this app in a frame, or "" for none. Undefined: this isn't an address of the app at all. In its
 * own window the app is at 127.0.0.1. In a browser Cell gives every app a name, <id>.<the core's name>.cell.localhost,
 * and shows it in a frame at cell.localhost. Other apps end in .cell.localhost too, so that ending alone is not enough:
 * an app that could put this one in a frame of its own could have its person press things they don't see.
 */
function shownBy({ protocol, hostname, port }: URL): string | undefined {
  if (hostname === "127.0.0.1") return "";
  const ours = hostname.startsWith(`${id}.`) && /^[a-z0-9-]+\.cell\.localhost$/.test(hostname.slice(id.length + 1));
  return ours ? `${protocol}//cell.localhost${port && `:${port}`}` : undefined;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const around = shownBy(url);
    const desk = env.DESK.getByName("desk");
    const ARTIFACTS_SECRET = await (secret ??= desk.secret());
    if (url.pathname !== "/start") {
      const response = await server.fetch(request, { ...env, ARTIFACTS_SECRET });
      const policy = response.headers.get("content-security-policy");
      if (!around || !policy?.includes("frame-ancestors 'self'")) return response;
      const framed = new Response(response.body, response);
      framed.headers.set("content-security-policy", policy.replace("frame-ancestors 'self'", `frame-ancestors 'self' ${around}`));
      return framed;
    }

    // This hands out full access. If the app is ever put on the web, there is no gate in front of it, so not there.
    if (around === undefined) return new Response("This address is only for the desktop app.", { status: 403 });
    await desk.examples(url.origin).catch((e) => console.error("The examples are not in:", e)); // the app is good without them
    const pass = await new Artifacts({ url: url.origin, secret: ARTIFACTS_SECRET }).passFor({ id: "me", name: "Me" }, { seconds: YEAR, share: "manage" });
    return new Response(null, { status: 303, headers: { location: `/#pass=${pass}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  },
} satisfies ExportedHandler<Env>;
