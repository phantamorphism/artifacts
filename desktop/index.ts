// A server of documents as an app for Cell (github.com/phantamorphism/workerd-desktop), with any document types.
// src/desktop.ts is the one of this repository. An app with types of its own is made the same way, see the README.
//
// Two things are different there. Nobody is around to make a secret, so the app makes its own on the first start. And
// only the app's own windows get past Cell's gate, so whoever opens /start is the person at this computer: "me", by the
// name that their account has.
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
type Env = Omit<ArtifactsEnv, "ARTIFACTS_SECRET"> & ChatEnv & { ARTIFACTS_SECRET?: string; DESK: DurableObjectNamespace<DeskObject>; ACCOUNT_NAME?: NameJob };
/** A job of Cell's that prints the name of whoever's account this is. An app can go without. */
interface NameJob { create(): Promise<{ wait(): Promise<{ status: string; output?: string }> }> }
declare class DeskObject extends DurableObject<Env> { secret(): string; person(): Promise<string | undefined>; examples(origin: string): Promise<void> }

/** How long a window waits for a name. */
const NAME_MS = 2000;
/** What proxies and tunnels add: nothing that comes from this computer itself has one of these. */
const FROM_AFAR = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip", "via", "cdn-loop", "cf-ray", "cf-access-jwt-assertion", "tailscale-user-login"];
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
    /** The name of whoever sits here, or the last one there was. Only to show: they are "me" under any name. */
    async person(): Promise<string | undefined> {
      const { kv } = this.ctx.storage;
      const asked = (async () => {
        const { status, output } = await (await this.env.ACCOUNT_NAME!.create()).wait();
        const name = status === "complete" ? output?.trim() : undefined;
        if (name) kv.put("person", name);
      })().catch((e) => { if (this.env.ACCOUNT_NAME) console.error("No name for whoever is at this computer:", e); });
      await Promise.race([asked, new Promise((done) => setTimeout(done, NAME_MS))]);
      return kv.get<string>("person");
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
      // A tunnel can make a request look as if it came from here. Cell must keep those out, and this is for when it doesn't.
      if (around === undefined || FROM_AFAR.some((name) => request.headers.has(name))) return new Response("This address is only for the desktop app.", { status: 403 });
      await desk.examples(url.origin).catch((e) => console.error("The examples are not in:", e)); // the app is good without them
      const name = (await desk.person().catch(() => undefined)) ?? "Me";
      const pass = await new Artifacts({ url: url.origin, secret: env.ARTIFACTS_SECRET }).passFor({ id: "me", name }, { seconds: YEAR, share: "manage" });
      return new Response(null, { status: 303, headers: { location: `/#pass=${pass}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    },
  };
}
