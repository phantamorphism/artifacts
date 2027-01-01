// A server of documents as an app for Cell (github.com/phantamorphism/workerd-desktop), with any document types.
// src/desktop.ts is the one of this repository. An app with types of its own is made the same way, see the README.
//
// Two things are different there. Nobody is around to make a secret, so the app makes its own on the first start. And
// only the app's own windows get past Cell's gate, so whoever opens /start is the person at this computer.
import { DurableObject } from "cloudflare:workers";
import type { ChatEnv } from "chat-component/server";
import { serveChats } from "../chats";
import { Artifacts } from "../src/client";
import type { DocType } from "../src/contract";
import type { ArtifactsEnv } from "../src/env";
import { serveArtifacts } from "../src/serve";

export { builtInTypes } from "../src/types";

export interface DesktopOptions {
  /** The app's id, as in its app.json. In a browser it is part of the app's address, and nobody else's page may show it. */
  id: string;
  /** As in serveArtifacts. */
  types?: DocType[];
  /** Puts in documents on the first start. Not when there are some already, such as ones brought over from another server. */
  examples?(artifacts: Artifacts): Promise<void>;
}
type Env = Omit<ArtifactsEnv, "ARTIFACTS_SECRET"> & ChatEnv & { ARTIFACTS_SECRET?: string; DESK: DurableObjectNamespace<DeskObject> };
declare class DeskObject extends DurableObject<Env> { secret(): string; examples(origin: string): Promise<void> }

const YEAR = 365 * 24 * 3600;

export function serveDesktop({ id, types, examples }: DesktopOptions) {
  // A window's session is a cookie, and a document's frame has none. So what a type draws with comes inside the frame's page.
  const documents = serveArtifacts({ types, chats: "/chat", viewers: "inline" });
  const withSecret = async (env: Env) => (env.ARTIFACTS_SECRET ? env : { ...env, ARTIFACTS_SECRET: await env.DESK.getByName("desk").secret() });
  // A chat goes on when nobody asks for anything, and then has only the Worker's own environment.
  const chats = serveChats({ documents: (request, env) => documents.fetch(request, env), ready: (env: Env) => withSecret(env) as Promise<Env & ArtifactsEnv> });

  /** What this computer's copy keeps for itself. There is one. */
  class Desk extends DurableObject<Env> {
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
      const { kv } = this.ctx.storage;
      if (!examples || kv.get("examples") === true) return;
      await (this.adding ??= (async () => {
        const env = { ...this.env, ARTIFACTS_SECRET: this.secret() };
        const artifacts = new Artifacts({ url: origin, secret: env.ARTIFACTS_SECRET, fetch: (request) => documents.fetch(request, env) });
        // "begun": it was interrupted, so what is there came from here.
        const others = kv.get("examples") !== "begun" && (await Promise.all([false, true].map((deleted) => artifacts.list({ deleted })))).some((found) => found.length);
        if (!others) { kv.put("examples", "begun"); await examples(artifacts); }
        kv.put("examples", true);
      })().finally(() => { this.adding = undefined; }));
    }
  }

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

  let secret: Promise<string> | undefined;
  return {
    Artifact: documents.Artifact, ArtifactIndex: documents.ArtifactIndex, Chat: chats.Chat, ChatDesk: chats.Desk, Desk,
    async fetch(request: Request, given: Env): Promise<Response> {
      const url = new URL(request.url);
      const around = shownBy(url);
      const desk = given.DESK.getByName("desk");
      const env = { ...given, ARTIFACTS_SECRET: await (secret ??= desk.secret()) };
      if (url.pathname.startsWith("/chat/")) return chats.fetch(request, env);
      if (url.pathname !== "/start") {
        const response = await documents.fetch(request, env);
        const policy = response.headers.get("content-security-policy");
        if (!around || !policy?.includes("frame-ancestors 'self'")) return response;
        const framed = new Response(response.body, response);
        framed.headers.set("content-security-policy", policy.replace("frame-ancestors 'self'", `frame-ancestors 'self' ${around}`));
        return framed;
      }

      // This hands out full access. If the app is ever put on the web, there is no gate in front of it, so not there.
      if (around === undefined) return new Response("This address is only for the desktop app.", { status: 403 });
      await desk.examples(url.origin).catch((e) => console.error("The examples are not in:", e)); // the app is good without them
      const pass = await new Artifacts({ url: url.origin, secret: env.ARTIFACTS_SECRET }).passFor({ id: "me", name: "Me" }, { seconds: YEAR, share: "manage" });
      return new Response(null, { status: 303, headers: { location: `/#pass=${pass}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    },
  };
}
