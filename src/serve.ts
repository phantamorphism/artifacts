// Routes. Everything that reads or changes a document needs a pass. What doesn't is either the same for everybody
// (the viewer's own files, the empty frame, a type's viewer) or carries a key of its own (pictures, uploads).
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { accessChange, atLeast, callerOf, connectionOf, cutOffNames, mayEndConnections, NAME, objectName, ownersOf, withGroups } from "./access";
import type { Caller } from "./access";
import type { Said } from "./connections";
import { escapeAttr } from "./core/text";
import { EditError } from "./core/types";
import type { ErrorCode, ToolResult } from "./core/types";
import type { ArtifactsEnv } from "./env";
import { Artifact, artifactWith } from "./artifact";
import type { Sharing } from "./artifact";
import type { Chat } from "../types/chat";
import type { DocType } from "./contract";
import { folderPath, isUnder } from "./folders";
import { talk } from "./chat";
import { framePage, viewerScript } from "./frame";
import { ArtifactIndex } from "./index-object";
import { MAX_IMAGE } from "./images";
import { Allowance } from "./limits";
import { CLOSE, hangUp } from "./live";
import { connectionId, EVERYWHERE, openPass, PassError } from "./pass";
import { peopleOf } from "./people";
import { builtIn, Types } from "./registry";
import { signInRoutes } from "./sign-in";
import type { SignInPage } from "./sign-in";
import type { SignIn } from "../types/identity";
import { address, documentOf, Toolbox } from "./tools";
import { FILES, VERSION } from "./web.gen";

export interface ServeOptions {
  /** Where this is mounted, such as "/artifacts". The root if left out. */
  path?: string;
  /** Origins of pages that may show a document in a frame, such as "https://app.example.com". Its own origin always may. */
  frameAncestors?: string[];
  /**
   * Every document type there is here, such as [...builtInTypes, checklist]. The built-in ones if left out. With types
   * of your own, export classes made from the two that serveArtifacts returns, because the documents have to know the types too.
   */
  types?: DocType[];
  /** What answers in the viewer's chat, such as chat() from artifacts/chat. Without it there is no chat, unless the page around the viewer brings one. */
  chat?: Chat;
  /** Where the chat component is on this origin, such as "/chat". The viewer then has that chat, and not the one that `chat` gives. See chats/ in the repository. */
  chats?: string;
  /**
   * "inline" puts the script of a type's viewer into the page of the frame, instead of at an address of its own. For a server
   * behind something that lets in only who has a cookie, because the frame has none. The page is then as large as the script.
   */
  viewers?: "inline";
  /** Who signs people in when no page around the viewer does, with plugins from artifacts/identity. Left out, only passes that the host has signed count. */
  signIn?: SignIn;
}

const MAX_BODY = 2_000_000;

export interface Served {
  /** Answers every request under the path. */
  fetch(request: Request, env: ArtifactsEnv): Promise<Response>;
  /** The Durable Object classes that go with it. In a Worker: export class Artifact extends documents.Artifact {}, and the same for ArtifactIndex. */
  Artifact: typeof Artifact;
  ArtifactIndex: typeof ArtifactIndex;
}

export function serveArtifacts({ path = "", frameAncestors = [], types: list, chat, chats, viewers, signIn }: ServeOptions = {}): Served {
  const types = list ? new Types(list) : builtIn;
  const toolbox = new Toolbox(types);
  const outside = signIn && signInRoutes(signIn);
  const mount = path.replace(/\/+$/, "");
  if (mount && !mount.startsWith("/")) throw new Error('path must start with "/"');
  if (chats !== undefined && !/^(\/[\w.-]+)+$/.test(chats)) throw new Error('chats must be a path such as "/chat"');
  for (const origin of frameAncestors) if (origin !== originOf(origin)) throw new Error(`frameAncestors takes origins such as https://app.example.com, not "${origin}"`);

  const served: Served = {
    Artifact: list ? artifactWith(types) : Artifact,
    ArtifactIndex,
    async fetch(request: Request, env: ArtifactsEnv): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname !== mount && !url.pathname.startsWith(`${mount}/`)) return new Response("Not found", { status: 404 });
      const [root = "", ...rest] = url.pathname.slice(mount.length + 1).split("/").map(plain);
      const base = url.origin + mount;
      try {
        if (request.method === "GET" || request.method === "HEAD") {
          if (root === "view" || (root === "" && !rest.length)) return viewPage(base, frameAncestors, types, chats, outside?.page);
          const framed = root === "frame" ? types.get(rest[0] ?? "") : null;
          if (framed && rest.length === 1) return await framePage(framed, base, FILES["bridge.js"]!, viewers === "inline");
          if (framed && rest.length === 2) return await viewerScript(framed, rest[1]!);
          if (root === "files") return picture(env, rest, url.searchParams.get("k") ?? "");
          if (Object.hasOwn(PUBLIC, root) && !rest.length) return ownFile(root);
        }
        if (root === "upload" && (request.method === "POST" || request.method === "PUT")) return await upload(request, env, rest);
        if (root === "live" && request.headers.get("upgrade") === "websocket") return await live(request, env, url);
        if (root === "mcp") return await mcp(request, env, base, toolbox);
        if (root === "v1" && rest[0] === "chat" && rest.length === 1 && request.method === "POST") {
          const no = new Allowance(env, await callerFrom(env, bearer(request))).call();
          if (no) return answer(no);
        }
        if (root === "v1" && rest[0] === "chat" && rest.length === 1) return await talk(chat, request, env, base, (r) => served.fetch(r, env));
        const own = outside && root === "v1" && await outside.answer(request, env, { base, rest, systemOf: async () => { const { system, space } = await callerFrom(env, bearer(request)); return system ? space : null; }, server: (r) => served.fetch(r, env) });
        if (own) return own;
        if (root === "v1") return await api(request, env, url, base, rest, types, toolbox, !!outside);
        return new Response("Not found", { status: 404 });
      } catch (e) {
        if (e instanceof PassError) return problem(401, e.why, e.message, { "www-authenticate": "Bearer" });
        if (e instanceof TooBig) return problem(413, "too_big", e.message);
        throw e;
      }
    },
  };
  return served;
}

// ---- Who is asking ------------------------------------------------------------------------------------------

/** Remembered for a few seconds, so that a busy agent doesn't ask the list every time. */
const cutOffs = new Map<string, { before: (number | null)[]; said: Said | null; until: number }>();
const REMEMBER_MS = 10_000;

/** anew: asks again, whatever is remembered. */
async function callerFrom(env: ArtifactsEnv, token: string | null | undefined, session = "", anew = false): Promise<Caller> {
  const pass = await openPass(env.ARTIFACTS_SECRET, token);
  const connection = await connectionId(token!, pass);
  const caller = callerOf(pass, session, connection);
  if (caller.system) return caller;
  const names = cutOffNames(caller), person = names[0]!.startsWith("user:") ? names[0]!.slice("user:".length) : null;
  // Only a person's own pass says which groups they are in. An agent's has them from then.
  const said = pass.kind === "person" && Array.isArray(pass.groups) ? { at: caller.from, groups: pass.groups as string[] } : undefined;
  const key = JSON.stringify([caller.space, names, said]);
  let known = cutOffs.get(key);
  if (!known || known.until < Date.now() || anew) {
    const index = (name: string) => env.ARTIFACT_INDEX.getByName(name);
    const [everywhere, here] = await Promise.all([index(EVERYWHERE).cutOffs(names, caller.space), index(caller.space).met(names, person, { ...(connection && { connection: connectionOf(pass, connection) }), ...(said && { said }) })]);
    known = { before: [...everywhere, ...here.before], said: here.said, until: Date.now() + REMEMBER_MS };
    if (cutOffs.size > 5000) cutOffs.clear();
    cutOffs.set(key, known);
  }
  if (known.before.some((before) => before !== null && caller.from < before)) throw new PassError("expired", "This pass has been withdrawn.");
  return withGroups(caller, known.said);
}
const bearer = (request: Request) => /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
const withCaller = (url: URL | string, request: Request, caller: Caller) => {
  const headers = new Headers({ upgrade: "websocket", "x-artifact-caller": JSON.stringify(caller).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`) });
  return new Request(url, { method: request.method, headers });
};

// ---- Live connections, for the viewer and for harnesses that can hold one -------------------------------------------

/** A browser can't put a header on a WebSocket, and an address ends up in logs. So the pass comes as a second "protocol". */
async function live(request: Request, env: ArtifactsEnv, url: URL): Promise<Response> {
  const [protocol, token] = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
  const pass = protocol === "artifacts" ? token : bearer(request), caller = await callerFrom(env, pass, sessionOf(request));
  const doc = url.searchParams.get("doc");
  const to = doc === null ? null : address(doc);
  if (doc !== null && !to) return new Response("Not found", { status: 404 });
  const named = (webSocket: WebSocket | null) => {
    const response = new Response(null, { status: 101, webSocket });
    if (protocol === "artifacts") response.headers.set("sec-websocket-protocol", "artifacts");
    return response;
  };
  const no = new Allowance(env, caller).call();
  if (no) {
    // A browser doesn't hear why a connection was refused, so it is let in and told.
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    hangUp(server, CLOSE.tooMany, no.text, no.wait);
    return named(client);
  }
  const response = await (to ? documentOf(env, caller, to.name).fetch(withCaller(`${url.origin}/?draft=${to.draft}`, request, caller)) : env.ARTIFACT_INDEX.getByName(caller.space).fetch(withCaller(url.origin, request, caller)));
  // Whoever is cut off while this connects may be too late for the hanging up. Then it is known by now.
  try { await callerFrom(env, pass, sessionOf(request), true); } catch (e) {
    response.webSocket?.accept();
    response.webSocket?.close(CLOSE.noAccess, "Your access has ended.");
    throw e;
  }
  return protocol === "artifacts" ? named(response.webSocket) : response;
}

// ---- MCP --------------------------------------------------------------------------------------------------

const SESSION = /^[\w-]{1,64}$/;
/** Which run of an agent this is. It can be anything: it only divides the identity that the pass proves. */
const sessionOf = (request: Request) => { const s = request.headers.get("mcp-session-id") ?? request.headers.get("x-agent-session") ?? ""; return SESSION.test(s) ? s : ""; };

/**
 * Tools over streamable HTTP, without a stream: notes ride on results, and artifact_wait holds its call open.
 * What an agent has read is tracked per run, so each connection gets a session of its own and sends it back.
 */
async function mcp(request: Request, env: ArtifactsEnv, base: string, toolbox: Toolbox): Promise<Response> {
  // Who it is comes first: nobody gets this server to read a long message without a pass.
  let caller = await callerFrom(env, bearer(request), sessionOf(request));
  if (request.method === "DELETE") return new Response(null, { status: 204 });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  let parsedBody: { method?: string; id?: unknown } | null;
  try { parsedBody = JSON.parse(new TextDecoder().decode(await bytes(request, MAX_BODY))); } catch (e) { if (e instanceof TooBig) throw e; parsedBody = null; }
  if (!parsedBody || typeof parsedBody !== "object") return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "This is not JSON." } }, { status: 400 });
  const may = new Allowance(env, caller), others = [parsedBody].flat().filter((m) => m?.method !== "tools/call");
  // A call of a tool is counted where it runs, so that the model gets to read a refusal. Everything else is counted here.
  const no = may.call(others.length);
  const { id } = parsedBody;
  if (no) return Response.json({ jsonrpc: "2.0", id: typeof id === "string" || typeof id === "number" ? id : null, error: { code: -32000, message: no.text } }, { status: 429, headers: later(no) });
  const starting = parsedBody.method === "initialize";
  const session = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  if (starting) caller = await callerFrom(env, bearer(request), session);
  await toolbox.server({ env, caller, base, may }).connect(transport);
  const response = await transport.handleRequest(new Request(request.url, { method: "POST", headers: request.headers }), { parsedBody });
  if (!starting) return response;
  const named = new Response(response.body, response);
  named.headers.set("mcp-session-id", session);
  return named;
}

// ---- Plain HTTP. src/client.ts wraps it. ------------------------------------------------

const STATUS: Partial<Record<ToolResult["code"], number>> = { ok: 200, replayed: 200, no_change: 200, not_allowed: 403, no_such_artifact: 404, no_such_type: 409, type_failed: 500, no_such_node: 404, exists: 409, stale: 409, not_read: 409, conflicts: 409, closed: 409, command_reused: 409, too_big: 413, too_many: 429 };
/** What a program looks for when it is refused for now. */
const later = ({ wait }: ToolResult): Record<string, string> => (wait ? { "retry-after": String(wait) } : {});
const answer = (result: ToolResult & object) => Response.json(result, { status: STATUS[result.code] ?? 400, headers: later(result) });
const creation = z.object({ name: z.string().regex(NAME, "lower case letters, digits and hyphens"), type: z.string(), title: z.string().min(1).max(200), content: z.string().optional(), access: accessChange.optional(), folder: z.string().max(1000).optional() });
const fault = (error: z.ZodError) => problem(400, "bad_input", error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
const MOVE_AT_ONCE = 100;

/** Ends what somebody has: everywhere with a pass for EVERYWHERE, which is how the client does it. A system that is only good for one space has no say in the others. */
async function cutOff(request: Request, env: ArtifactsEnv): Promise<Response> {
  const pass = await openPass(env.ARTIFACTS_SECRET, bearer(request));
  const { space, system } = pass.kind === "system" && pass.space === EVERYWHERE ? { space: EVERYWHERE, system: true } : await callerFrom(env, bearer(request));
  const { sub } = await body(request) as { sub?: unknown };
  if (!system) return problem(403, "not_allowed", 'Only a pass of the kind "system" may do that.');
  if (typeof sub !== "string" || !/^(user|agent):\S+$/.test(sub)) return problem(400, "bad_input", 'sub is "user:<id>" or "agent:<id>".');
  await env.ARTIFACT_INDEX.getByName(space).cutOff(space, sub);
  cutOffs.clear();
  return Response.json({ ok: true });
}

/** The agents that are connected. A person gets those of their own, and whoever holds the secret all of them. */
async function connections(request: Request, env: ArtifactsEnv, caller: Caller, id: string | undefined): Promise<Response> {
  if (!mayEndConnections(caller)) return problem(403, "not_allowed", "Only a person may see their agents' connections and end them, with a pass that isn't limited.");
  const index = env.ARTIFACT_INDEX.getByName(caller.space), person = caller.system ? null : caller.subjects[0]!.slice("user:".length);
  if (!id && request.method === "GET") {
    const all = await index.connections(person), names = [...new Set(all.flatMap(ownersOf))];
    const before = new Map((await env.ARTIFACT_INDEX.getByName(EVERYWHERE).cutOffs(names)).map((b, i) => [names[i], b]));
    return Response.json({ connections: all.filter((c) => !ownersOf(c).some((name) => c.made < (before.get(name) ?? 0))) }, { headers: { "cache-control": "no-store" } });
  }
  if (!id || request.method !== "DELETE") return problem(405, "bad_input", "GET /connections lists them, and DELETE /connections/<id> ends one.");
  const ended = await index.endConnection(caller.space, person, id);
  cutOffs.clear();
  return ended ? Response.json({ ok: true }) : problem(404, "no_such_connection", "There is no such connection. It may have ended already.");
}

async function api(request: Request, env: ArtifactsEnv, url: URL, base: string, [root, name, part, ...more]: string[], types: Types, toolbox: Toolbox, signsIn: boolean): Promise<Response> {
  if (root === "cut-off" && !name && request.method === "POST") return cutOff(request, env);
  const caller = await callerFrom(env, bearer(request), sessionOf(request));
  const { method } = request;
  const commandId = request.headers.get("idempotency-key")?.slice(0, 200) || undefined;
  const nothing = () => problem(404, "no_such_artifact", "There is no such document, or you have no access to it.");
  if (more.length) return nothing();

  if (root === "tools" && method === "GET" && !name) return Response.json({ tools: toolbox.list(), reads: toolbox.reads });
  if (root === "types" && method === "GET" && !name) return Response.json({ types: types.info() });
  // Those two are the same for everybody and cost no more than a refusal. The chat asks for them before each of its steps, to see whether the pass still counts.
  const may = new Allowance(env, caller), no = may.call();
  if (no) return answer(no);
  if (root === "tools" && method === "POST" && name) {
    const result = await toolbox.run({ env, caller, base, may }, name, await body(request), commandId);
    return result ? answer(result) : problem(404, "no_such_tool", `There is no tool called ${name}.`);
  }
  if (root === "connections" && !part) return connections(request, env, caller, name);
  if (root === "folders") {
    const index = env.ARTIFACT_INDEX.getByName(caller.space);
    if (!name && method === "GET") return Response.json({ folders: await index.folders(caller) });
    if (name === "move" && !part && method === "POST") return moveFolder(env, caller, await body(request));
  }
  if (root !== "documents") return problem(404, "not_found", "There is no such address.");

  if (!name) {
    if (method === "GET") {
      const q = url.searchParams;
      const number = (key: string) => (q.has(key) ? Number(q.get(key)) || undefined : undefined);
      const folder = cleaned(q.get("folder") ?? undefined);
      if (folder instanceof Response) return folder;
      return Response.json({ documents: await env.ARTIFACT_INDEX.getByName(caller.space).list(caller, { search: q.get("search") ?? undefined, type: q.get("type") ?? undefined, deleted: q.get("deleted") === "true", limit: number("limit"), before: number("before"), folder, nested: q.get("nested") === "true" }) });
    }
    if (method !== "POST") return problem(405, "bad_input", "Use GET or POST.");
    const input = creation.safeParse(await body(request));
    if (!input.success) return fault(input.error);
    const { name: wanted, type, title, content, access, folder } = input.data;
    if (!types.get(type)) return problem(400, "bad_input", `there is no type "${type}" (types: ${types.names.join(", ")})`);
    const stub = env.ARTIFACTS.getByName(objectName(caller.space, wanted));
    const made = await may.making(async () => stub.create(caller, wanted, type, title, content, commandId, access, folder));
    if (!made.ok) return answer(made);
    return Response.json({ document: await stub.info(caller) }, { status: 201 });
  }

  const to = address(name);
  if (!to) return nothing();
  const stub = documentOf(env, caller, to.name);
  const info = async () => { const found = await stub.info(caller); return found ? Response.json({ document: found }) : nothing(); };
  if (!part) {
    if (method === "GET") return info();
    if (method === "DELETE") return answer(await (url.searchParams.get("forever") === "true" ? stub.destroy(caller) : stub.remove(caller, to.draft)));
    if (method === "PATCH") {
      const input = z.union([z.object({ access: accessChange }).strict(), z.object({ folder: z.string().max(1000) }).strict()], "give access or folder, one of them").safeParse(await body(request));
      if (!input.success) return fault(input.error);
      const done = "access" in input.data ? await stub.share(caller, input.data.access) : await stub.place(caller, input.data.folder);
      return done.ok || done.code === "no_change" ? info() : answer(done);
    }
  }
  if (part === "content" && method === "GET") {
    const content = await stub.content(caller, to.draft, url.searchParams.has("at") ? Number(url.searchParams.get("at")) : undefined);
    return !content ? nothing() : "refused" in content ? answer(content.refused) : Response.json(content);
  }
  if (part === "log" && method === "GET") {
    const changes = await stub.log(caller, to.draft, Number(url.searchParams.get("after")) || 0, url.searchParams.get("drafts") === "true");
    return changes ? Response.json({ changes }) : nothing();
  }
  if (part === "restore" && method === "POST") {
    const { version } = (await body(request) ?? {}) as { version?: unknown };
    return answer(await (version === undefined ? stub.bringBack(caller, to.draft) : stub.restoreVersion(caller, to.draft, Number(version), commandId)));
  }
  if (part === "sharing" && method === "GET") {
    const found = await stub.sharing(caller, Number(url.searchParams.get("before")) || undefined) as Sharing | { refused: ToolResult };
    return "refused" in found ? answer(found.refused) : Response.json(await withPeople(env, caller, found, signsIn));
  }
  if (part === "people" && method === "GET") {
    const found = await stub.info(caller);
    if (!found) return nothing();
    // An agent reads documents, and a document could ask it to. A pass for some documents only isn't for what is beyond them.
    if (!atLeast(found.role, "manage") || caller.actor.kind === "agent" || caller.doc !== undefined || caller.grant) return problem(403, "not_allowed", "Only a person who manages this document may look for people to share it with.");
    return Response.json({ people: signsIn ? await env.ARTIFACT_INDEX.getByName(peopleOf(caller.space)).called((url.searchParams.get("called") ?? "").slice(0, 200)) : [] });
  }
  if (part === "images" && method === "POST") return answer(await stub.addImage(caller, await bytes(request)));
  return problem(404, "not_found", "There is no such address.");
}

/**
 * What the document itself can't know: the names of those who have signed in here, and whom this caller shares other documents
 * with. Only ever about IDs that the caller can see already, so this tells nobody who else there is.
 */
async function withPeople(env: ArtifactsEnv, caller: Caller, found: Sharing, signsIn: boolean): Promise<Omit<Sharing, "known"> & { known: { who: string; name: string | null }[] }> {
  const on = new Set([...found.members.map((m) => m.who), ...found.you]), here = new Set(found.known.map((k) => k.who));
  const also = (await env.ARTIFACT_INDEX.getByName(caller.space).alsoShared(caller, 200)).filter((who) => !on.has(who) && !here.has(who));
  const all = [...on, ...here, ...also, ...found.log.flatMap((entry) => entry.changes.map((c) => c.who))].filter((who) => who.startsWith("user:"));
  const people = signsIn ? await env.ARTIFACT_INDEX.getByName(peopleOf(caller.space)).known([...new Set(all.map((who) => who.slice(5)))]) : null;
  const person = (who: string) => (who.startsWith("user:") ? people?.get(who.slice(5)) : undefined);
  const named = <T extends { who: string; name: string | null }>(each: T): T => ({ ...each, name: person(each.who)?.name ?? each.name });
  return { ...found, members: found.members.map(named), log: found.log.map((entry) => ({ ...entry, changes: entry.changes.map(named) })),
    // A login that was linked to a person is nobody of its own any more, so sharing with it would reach no one.
    known: [...found.known, ...also.map((who) => ({ who, name: null }))].filter(({ who }) => `user:${person(who)?.person ?? who.slice(5)}` === who || !who.startsWith("user:")).map(named) };
}

/** A folder's path as it is stored, or why it can't be one. */
function cleaned<T extends string | undefined>(folder: T): T | Response {
  try { return (folder === undefined ? undefined : folderPath(folder)) as T; } catch (e) { if (e instanceof EditError) return problem(400, e.code, e.message); throw e; }
}

/**
 * Moving or renaming a folder is moving each document in it that this caller may change. Some at a time: the answer says
 * where to go on, and whoever is interrupted can start over, because what has moved isn't there any more.
 */
async function moveFolder(env: ArtifactsEnv, caller: Caller, input: unknown): Promise<Response> {
  const read = z.object({ from: z.string().min(1).max(1000), to: z.string().max(1000), after: z.string().max(100).default("") }).strict().safeParse(input);
  if (!read.success) return fault(read.error);
  const from = cleaned(read.data.from), to = cleaned(read.data.to);
  if (from instanceof Response) return from;
  if (to instanceof Response) return to;
  if (!from) return problem(400, "bad_input", "say which folder to move");
  if (isUnder(to, from)) return problem(400, "bad_input", to === from ? "It is there already." : "A folder can't go into itself.");
  const { documents, next } = await env.ARTIFACT_INDEX.getByName(caller.space).under(caller, from, read.data.after, MOVE_AT_ONCE);
  if (!documents.length && !read.data.after) return problem(404, "not_found", "There is no such folder, or nothing in it that you have access to.");
  const mine = documents.filter((d) => atLeast(d.role, "edit"));
  const done = await Promise.all(mine.map((d) => documentOf(env, caller, d.name).place(caller, [to, d.folder.slice(from.length + 1)].filter(Boolean).join("/"))));
  const why = done.find((r) => !r.ok && r.code !== "no_change")?.text ?? (mine.length < documents.length ? "you may only read them" : null);
  const moved = done.filter((r) => r.ok).length;
  return Response.json({ moved, stayed: documents.length - moved, why, next });
}

async function upload(request: Request, env: ArtifactsEnv, [space, name, ticket]: string[]): Promise<Response> {
  if (!space || !name || !ticket || !NAME.test(name)) return new Response("Not found\n", { status: 404 });
  const stub = env.ARTIFACTS.getByName(objectName(space, name));
  if (!(await stub.expects(ticket))) return new Response("This upload address has been used or has run out. Ask for a new one.\n", { status: 400 });
  const { ok, text } = await stub.upload(ticket, await bytes(request));
  return new Response(`${text}\n`, { status: ok ? 200 : 400 });
}

async function picture(env: ArtifactsEnv, [space, name, id]: string[], key: string): Promise<Response> {
  const found = space && name && NAME.test(name) && id && key ? await env.ARTIFACTS.getByName(objectName(space, name)).image(id, key) : null;
  if (!found) return new Response("Not found", { status: 404 });
  return new Response(found.bytes as Uint8Array<ArrayBuffer>, { headers: { "content-type": found.type, "cache-control": "private, max-age=86400, immutable", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox", "cross-origin-resource-policy": "cross-origin" } });
}

// ---- The viewer's own files ---------------------------------------------------------------------------------

const PUBLIC: Record<string, string> = { "viewer.js": "text/javascript", "viewer.css": "text/css", "embed.js": "text/javascript", "icon.svg": "image/svg+xml" };
const ownFile = (name: string) => new Response(FILES[name], { headers: { "content-type": `${PUBLIC[name]}; charset=utf-8`, "x-content-type-options": "nosniff", "cross-origin-resource-policy": "cross-origin",
  "cache-control": name === "embed.js" ? "public, max-age=300" : "public, max-age=31536000, immutable", ...(name === "embed.js" && { "access-control-allow-origin": "*" }) } });

/** The viewer, to put in a frame or to open on its own. It holds nothing until it is handed a pass. */
function viewPage(base: string, frameAncestors: string[], types: Types, chats?: string, signIn?: SignInPage): Response {
  const chat = chats && new URL(chats, base).href;
  const policy = ["default-src 'none'", `script-src ${base}/viewer.js${chat ? ` ${chat}/chat.js` : ""}`, `style-src ${base}/viewer.css 'unsafe-inline'`, `img-src ${base}/icon.svg${chat ? " blob:" : ""}`, `connect-src ${base}/v1/ ${base}/live ${base.replace(/^http/, "ws")}/live${chat ? ` ${chat}/ ${chat.replace(/^http/, "ws")}/` : ""}`,
    `frame-src ${base}/frame/`, `frame-ancestors ${["'self'", ...frameAncestors].join(" ")}`, "base-uri 'none'", "form-action 'none'"].join("; ");
  const page = FILES["view.html"]!.replaceAll("%V%", VERSION).replace("%EMBEDDERS%", frameAncestors.join(" ")).replaceAll("%BASE%", new URL(base).pathname.replace(/\/$/, ""))
    .replace("<html ", `<html ${chats ? `data-chats="${chats}" ` : ""}${signIn ? `data-sign-in="${escapeAttr(signIn.signOut ?? "")}" ` : ""}`)
    // What the viewer has to know about the types. Last, so that nothing in it is taken for one of the marks above.
    .replace("%TYPES%", () => escapeAttr(JSON.stringify(types.info().map(({ name, label, about, icon, preview, presents, compares, pictures, starter, enter }) => ({ name, label, about, icon, preview, presents, compares, pictures, starter, enter })))));
  return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-cache" } });
}

// ---- Small things -------------------------------------------------------------------------------------------

class TooBig extends Error {}
function checkSize(request: Request, max: number): void {
  if (Number(request.headers.get("content-length") ?? 0) > max) throw new TooBig(`This is more than ${max / 1_000_000} MB.`);
}
/** Reads a body, and stops when it is longer than it may be, whatever its headers said. */
async function bytes(request: Request, max = MAX_IMAGE): Promise<Uint8Array> {
  checkSize(request, max);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.length;
    if (size > max) throw new TooBig(`This is more than ${max / 1_000_000} MB.`);
    parts.push(part);
  }
  const all = new Uint8Array(size);
  parts.reduce((at, part) => { all.set(part, at); return at + part.length; }, 0);
  return all;
}
async function body(request: Request): Promise<any> {
  try { return JSON.parse(new TextDecoder().decode(await bytes(request, MAX_BODY))); } catch (e) { if (e instanceof TooBig) throw e; return {}; }
}
const problem = (status: number, code: ErrorCode | string, text: string, headers: Record<string, string> = {}) => Response.json({ ok: false, code, text }, { status, headers });
const plain = (part: string) => { try { return decodeURIComponent(part); } catch { return ""; } };
const originOf = (text: string) => { try { return new URL(text).origin; } catch { return null; } };
