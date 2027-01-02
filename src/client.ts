// The client, for whoever holds the secret: says who people and agents are, and works with documents. Runs anywhere
// that has fetch and WebCrypto: Workers, Node 20 or later, Deno, Bun. No dependencies.
//
//   const artifacts = new Artifacts({ url: "https://example.com/artifacts", secret: process.env.ARTIFACTS_SECRET });
//   await artifacts.create({ name: "launch-plan", type: "html", title: "Launch plan", access: { members: { "user:42": "manage" } } });
//   const pass = await artifacts.passFor({ id: "42", name: "Mia" });          // for her browser
//   const claude = artifacts.as({ agent: "claude", for: { id: "42", name: "Mia" } });
//   await claude.call("artifact_read", { artifact: "launch-plan" });      // as her agent
import { ChainCheck } from "./core/chain";
import type { Link } from "./core/chain";
import { EVERYWHERE, signPass } from "./pass";
import type { Connection, Pass, Role } from "./pass";

export type { Connection, Role } from "./pass";
/** The built-in ones, or one of yours. */
export type Type = "html" | "slides" | "sheet" | "diagram" | "app" | (string & {});
/** A document type as the server knows it. */
export interface TypeInfo {
  name: Type; label: string; about: string; icon?: string; version: number;
  /** The outermost element of its markup. */
  root: string;
  /** Whether a new one can be made from markup, and an existing one changed as markup. */
  markup: { create: boolean; edit: boolean };
  presents: boolean; pictures: boolean; starter?: { label: string; about: string }; enter?: Record<string, string>;
  /** `tool` is the name to call it by. */
  commands: { name: string; tool: string; description: string; input: Record<string, unknown>; inView: boolean }[];
  /** What can be asked of a document of this type without changing it. */
  queries: { name: string; tool: string; description: string; input: Record<string, unknown> }[];
}
/** Keys are "user:<id>", "agent:<id>" or "group:<id>", with your own IDs. null takes somebody off. */
export interface AccessChange { everyone?: Role | null; members?: Record<string, Role | null> }

export interface Options {
  /** Where the artifacts are served, with the path they are mounted at. */
  url: string;
  /** The same ARTIFACTS_SECRET that the artifacts server has. Never send it to a browser. */
  secret: string;
  /** Documents in different spaces never meet: two spaces can hold the same name, and no pass reaches both. A user has the same ID in all of them. "main" if left out. */
  space?: string;
  /** Leave out, unless the artifacts are in this very Worker or behind a service binding: (request) => env.ARTIFACTS_SERVICE.fetch(request). */
  fetch?: (request: Request) => Promise<Response>;
}

export interface User {
  id: string;
  /** Shown to others. */
  name?: string;
  /** Groups this user is in, for documents shared with "group:<id>". All of them, and [] when there are none: what a person's pass says counts for their agents' older passes too. Left out, it says nothing. */
  groups?: string[];
}
export interface Agent {
  /** Your ID for this agent. */
  agent: string;
  name?: string;
  /** Who it works for. It gets this user's access, never more. Without it, it has only what was given to "agent:<id>". */
  for?: User;
  /** Tells two runs of one agent apart that work at the same time. Any string of letters, digits and hyphens. */
  session?: string;
  /** What it may merge. "agents": anything, unless a person's change is in a conflict. That is the default. */
  merge?: "none" | "agents" | "any";
}
export interface Limits {
  /** Only this document. */
  document?: string;
  /** Never more than this. For agents it is "edit" unless you say otherwise, for people "manage". */
  max?: Role;
  /** You decide yourself: exactly these documents, with these roles. Who a document is shared with isn't looked at. */
  grant?: Record<string, Role>;
  /** What everybody in the space may do with documents made with this pass. Left out: only the maker has access. */
  share?: Role;
  /** How long the pass is good for. An hour for people and 90 days for agents, unless you say otherwise. */
  seconds?: number;
}

export interface Document {
  name: string; type: Type; title: string;
  /** Where it stands in the list, such as "Clients/Acme". "" is the top level. */
  folder: string;
  /** Names of open drafts. */
  drafts: string[];
  /** Milliseconds. */
  updated: number; by: string; deleted: number | null;
  /** Who deleted it. Null when it isn't deleted, or was before this was kept. */
  deletedBy: string | null;
  /** What this caller may do. */
  role: Role;
}
export interface DocumentInfo extends Document {
  /** The number of the last change. */
  seq: number;
  /** The hash of the last change to the main document. It stands for the whole history up to there: keep it somewhere else, and `verify` can tell later whether that history is still the same. */
  head: string;
  /** Who it is shared with. Only for those who manage it. */
  access: { everyone: Role | null; members: Record<string, Role> } | null;
}
export interface Sharing {
  everyone: Role | null;
  /** who: "user:<id>", "agent:<id>" or "group:<id>". name: what they are called, if anybody here knows. */
  members: { who: string; role: Role; name: string | null }[];
  /** What the list has to hold for whoever asks to be on it. */
  you: string[];
  /** Others that it could be shared with: who has been in this document, or has another one that this caller manages. */
  known: { who: string; name: string | null }[];
  log: SharingChange[];
  /** Whether there are earlier ones. */
  more: boolean;
}
export interface SharingChange {
  n: number; ts: number;
  /** "found": it was like that when this log began, or something that writes no log changed it. */
  how: "create" | "share" | "found";
  /** The ID as in the history. "" for what was found. */
  by: string; name: string; for: string | null;
  /** who: as in the members, or "everyone". null: no access. */
  changes: { who: string; name: string | null; from: Role | null; to: Role | null }[];
}
export interface Content {
  type: Type; title: string; seq: number;
  /** What agents read and write. */
  markup: string;
  /** What a browser shows, with css. Only put it in a sandboxed frame: it may hold scripts. */
  html: string; css: string;
  /** The records of an app. */
  data: Record<string, Record<string, string | number | boolean | null>[]> | null;
}
/** One change. The hash is made of everything in it, see src/core/chain.ts. */
export interface Change {
  seq: number; draft: string; id: string; who: string; name: string; for: string | null; kind: string; ts: number; tool: string; summary: string; ops: unknown[];
  /** The change before it, by hash. A merge has two: the one before it, and the last one of the draft. */
  parents: string[];
  hash: string;
  /** Stands for what is stored with a change and isn't shown: the call as it was made, and what its author had read. */
  call: string;
}
/** Somebody who has signed in here with a plugin from artifacts/identity. */
export interface KnownLogin {
  /** "<issuer>:<their ID there>", such as "access:7335d417". */
  login: string;
  /** Who that is in documents: the login itself, or the person it was linked to. */
  person: string;
  name: string | null;
  /** Milliseconds: the first and the last time. null when it was linked before it was ever used. */
  first: number | null; last: number | null;
}
export interface Result { ok: boolean; code: string; text: string; note: string | null; /** With the code "too_many": in how many seconds to come back. */ wait?: number }

/** Refused, or gone wrong. `code` is stable, `message` is for people and agents. */
export class ArtifactsError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, /** With the code "too_many": in how many seconds to come back. */ readonly wait?: number) { super(message); this.name = "ArtifactsError"; }
}

const HOUR = 3600;

/** Works with documents in somebody's name. */
export class Session {
  private kept: { pass: string; until: number } | null = null;
  constructor(protected readonly options: Options, private readonly makePass: (seconds: number) => Promise<string>, private readonly session?: string) {}

  /** folder: only what is in it, "" for the top level. With nested, what is in the folders inside it too. */
  list = async (query: { search?: string; type?: Type; folder?: string; nested?: boolean; deleted?: boolean; limit?: number; before?: number } = {}): Promise<Document[]> =>
    (await this.request("GET", `documents?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`)).documents;
  /** The name is permanent. Your own ID for it will do, in lower case with hyphens. */
  create = async (document: { name: string; type: Type; title: string; content?: string; access?: AccessChange; folder?: string }): Promise<DocumentInfo> => (await this.request("POST", "documents", document)).document;
  /** null when it doesn't exist, or not for this caller. */
  get = (name: string): Promise<DocumentInfo | null> => orNull(this.request("GET", path(name)).then((r) => r.document));
  /** "name@draft" reads a draft, `at` an earlier version. */
  content = (name: string, at?: number): Promise<Content | null> => orNull(this.request("GET", `${path(name)}/content${at === undefined ? "" : `?at=${at}`}`));
  share = async (name: string, access: AccessChange): Promise<DocumentInfo> => (await this.request("PATCH", path(name), { access })).document;
  /** Who a document is shared with, and who changed that, the newest first. Only for those who manage it. before: the number of a change, for the ones before it. */
  sharing = async (name: string, before?: number): Promise<Sharing> => this.request("GET", `${path(name)}/sharing${before === undefined ? "" : `?before=${before}`}`);
  /** Puts a document into a folder, "" for the top level. The folder need not exist. The name stays, so nothing that points to the document breaks. */
  place = async (name: string, folder: string): Promise<DocumentInfo> => (await this.request("PATCH", path(name), { folder })).document;
  /** The folders that hold a document this caller may see, and how many each. One that holds only folders isn't listed by itself. */
  folders = async (): Promise<{ path: string; documents: number }[]> => (await this.request("GET", "folders")).folders;
  /** Moves or renames a folder with all that is in it. Documents that this caller may only read stay, and `why` says what kept them. */
  moveFolder = async (from: string, to: string): Promise<{ moved: number; stayed: number; why: string | null }> => {
    const all = { moved: 0, stayed: 0, why: null as string | null };
    for (let after: string | null = ""; after !== null;) {
      const part: { moved: number; stayed: number; why: string | null; next: string | null } = await this.request("POST", "folders/move", { from, to, after });
      all.moved += part.moved; all.stayed += part.stayed; all.why ??= part.why;
      after = part.next;
    }
    return all;
  };
  /** It can be brought back for 30 days. With forever, it can't. */
  delete = async (name: string, { forever = false } = {}): Promise<void> => { await this.request("DELETE", `${path(name)}${forever ? "?forever=true" : ""}`); };
  /** Brings back something deleted, or with a version puts the document back to how it was then. */
  restore = async (name: string, version?: number): Promise<void> => { await this.request("POST", `${path(name)}/restore`, { version }); };
  /** Every change after a number, with its operations, its hash and those of the changes it follows. */
  changes = async (name: string, after = 0): Promise<Change[]> => (await this.request("GET", `${path(name)}/log?after=${after}`)).changes;
  /**
   * Works out every hash again, here, from what the server sends of the document and its drafts. By itself that finds
   * damage, and changes made past the server. Whoever controls the storage could have made all the hashes anew, and
   * only a `head` that was kept somewhere else shows that.
   */
  verify = async (name: string, head?: string): Promise<{ ok: boolean; /** What is wrong. */ problem: string | null; head: string | null; changes: number }> => {
    const chain = new ChainCheck();
    for (let after = 0; ;) {
      const { changes } = await this.request("GET", `${path(name)}/log?drafts=true&after=${after}`) as { changes: Link[] };
      changes.forEach((change) => chain.add(change));
      if (!changes.length || chain.problem) break;
      after = changes.at(-1)!.seq;
    }
    const problem = chain.problem ?? (head !== undefined && !chain.has(head) ? "the history doesn't hold the change that was kept" : null);
    return { ok: problem === null, problem, head: chain.head("main"), changes: chain.changes };
  };
  /** Stores a picture. The answer is what to put in src, such as "image:0a1b...". */
  addImage = async (name: string, bytes: ArrayBuffer | Uint8Array | Blob): Promise<string> => /image:[0-9a-f]+/.exec((await this.request("POST", `${path(name)}/images`, bytes)).text)![0];

  /** The agents that are connected with a pass that lasts longer than an hour, as `mcp` makes: a person's own, or for the system everybody's. Not for agents. */
  connections = async (): Promise<Connection[]> => (await this.request("GET", "connections")).connections;
  /** Ends one of them for good. What it has open closes, and the person's other agents go on. */
  endConnection = async (id: string): Promise<void> => { await this.request("DELETE", `connections/${encodeURIComponent(id)}`); };

  /** What kinds of document there are, and what can be done to each. */
  types = async (): Promise<TypeInfo[]> => (await this.request("GET", "types")).types;

  /** The tools as most model APIs take them: name, description and input_schema. */
  tools = async (): Promise<{ name: string; description: string; input_schema: Record<string, unknown> }[]> => (await this.request("GET", "tools")).tools;
  /**
   * Runs a tool. A refusal is an answer, not an error: give `text` and `note` to the model as they are.
   * callId: the model's own ID for the call, so that sending it twice changes things once.
   */
  call = async (tool: string, input: unknown, callId?: string): Promise<Result> => {
    const result = await this.request("POST", `tools/${encodeURIComponent(tool)}`, input, callId, true);
    return { ok: result.ok, code: result.code, text: result.text, note: result.note ?? null, ...(result.wait && { wait: result.wait }) };
  };

  protected async request(method: string, to: string, body?: unknown, callId?: string, answers = false): Promise<any> {
    if (!this.kept || this.kept.until < Date.now()) this.kept = { pass: await this.makePass(300), until: Date.now() + 240_000 };
    const raw = body instanceof ArrayBuffer || body instanceof Uint8Array || body instanceof Blob;
    const response = await (this.options.fetch ?? fetch)(new Request(`${this.options.url.replace(/\/+$/, "")}/v1/${to}`, {
      method, headers: { authorization: `Bearer ${this.kept.pass}`, ...(this.session && { "x-agent-session": this.session }), ...(callId && { "idempotency-key": callId }), ...(body !== undefined && !raw && { "content-type": "application/json" }) },
      ...(body !== undefined && { body: raw ? body as BodyInit : JSON.stringify(body) }),
    }));
    const text = await response.text();
    let answer: any;
    try { answer = JSON.parse(text); } catch { throw new ArtifactsError(response.status, "not_artifacts", `${this.options.url} did not answer like an artifacts server (${response.status}): ${text.slice(0, 200)}`); }
    // A pass that doesn't count is a mistake in the set-up, not something a model can do anything about.
    if (!response.ok && (!answers || response.status === 401)) throw new ArtifactsError(response.status, answer.code ?? "error", answer.text ?? text.slice(0, 200), answer.wait);
    return answer;
  }
}

/** Where passes are made. Used directly, it works as the system itself, which may do everything in its space. */
export class Artifacts extends Session {
  constructor(options: Options) {
    super(options, (seconds) => signPass(options.secret, { ...(options.space && { space: options.space }), sub: "system", name: "System", kind: "system" }, seconds));
  }

  /** The same server, another space. */
  space(space: string): Artifacts { return new Artifacts({ ...this.options, space }); }

  /** Works as one of your users, or as an agent. */
  as(who: User | Agent, limits: Limits = {}): Session {
    if ("agent" in who && who.session !== undefined && !/^[\w-]{1,64}$/.test(who.session)) throw new Error("session may hold letters, digits, hyphens and underscores, 64 at most");
    return new Session(this.options, (seconds) => this.passFor(who, { ...limits, seconds }), "agent" in who ? who.session : undefined);
  }

  /** A pass for a user's browser, or for an agent that connects over MCP. Whoever holds it is that user or agent, until it runs out. */
  passFor(who: User | Agent, { document, max, grant, share, seconds }: Limits = {}): Promise<string> {
    const agent = "agent" in who, lasts = seconds ?? (agent ? 90 * 24 * HOUR : HOUR), groups = agent ? who.for?.groups : who.groups;
    const claims: Omit<Pass, "aud" | "iat" | "exp"> = {
      ...(this.options.space && { space: this.options.space }), sub: agent ? who.agent : who.id, kind: agent ? "agent" : "person", ...(who.name && { name: who.name }),
      ...(agent && who.for && { for: { id: who.for.id, ...(who.for.name && { name: who.for.name }) } }), ...(agent && who.merge && { merge: who.merge }),
      ...(groups && { groups }), ...(agent && lasts > HOUR && { jti: crypto.randomUUID() }),
      ...(document && { doc: document.split("@")[0] }), ...(max && { max }), ...(grant && { grant }), ...(share && { share }),
    };
    return signPass(this.options.secret, claims, lasts);
  }

  /**
   * An address that opens by itself: a document for a web view in a native app or for a guest, or without `document`
   * the list of everything this user has. Whoever has the address can use it until the pass in it runs out. In a web
   * page, use embedArtifact instead: that can get a new pass.
   */
  async link(who: User, { document, bar = true, theme, ...limits }: Limits & { bar?: boolean; theme?: "light" | "dark" } = {}): Promise<string> {
    return `${this.options.url.replace(/\/+$/, "")}/view#${new URLSearchParams({ ...(document && { doc: document }), ...(!bar && { bar: "0" }), ...(theme && { theme }), pass: await this.passFor(who, { ...limits, document }) })}`;
  }

  /** What to put in the settings of Claude Code, Codex or any other client that speaks MCP. */
  async mcp(who: Agent, limits: Limits = {}): Promise<{ url: string; headers: { Authorization: string } }> {
    return { url: `${this.options.url.replace(/\/+$/, "")}/mcp`, headers: { Authorization: `Bearer ${await this.passFor(who, limits)}` } };
  }

  /**
   * Ends every pass this user has had until now, and their agents' passes, in every space, whichever this one is for. What
   * they have open closes. Passes made afterwards work, so stop making them first.
   */
  cutOff = async (who: { user: string } | { agent: string }): Promise<void> => { await this.space(EVERYWHERE).request("POST", "cut-off", { sub: "user" in who ? `user:${who.user}` : `agent:${who.agent}` }); };

  /** Who has signed in. Only on a server with a sign-in of its own, as the other two. */
  logins = async (): Promise<KnownLogin[]> => (await this.request("GET", "logins")).logins;
  /**
   * From now on this login is that person, by their ID: another login's, or any that documents are shared with. What the
   * login had until then goes over to them. The history keeps the old ID, because its hashes are made of it. Make sure first
   * that it is the same person: an equal email address or name proves nothing. Deleted documents stay as they are, and `left` names them.
   */
  linkLogin = async (login: string, person: string): Promise<{ person: string; carried: number; left: string[] }> => {
    const all = { person, carried: 0, left: [] as string[] };
    for (let after: string | null = ""; after !== null;) {
      const part: { person: string; carried: number; left: string[]; next: string | null } = await this.request("POST", "logins", { login, person, after });
      all.person = part.person; all.carried += part.carried; all.left.push(...part.left);
      after = part.next;
    }
    return all;
  };
  /** This login is somebody of its own again. Documents stay with the person it was linked to. */
  unlinkLogin = async (login: string): Promise<void> => { await this.request("DELETE", "logins", { login }); };
}

const path = (name: string) => `documents/${encodeURIComponent(name)}`;
const orNull = <T>(answer: Promise<T>): Promise<T | null> => answer.catch((e) => { if (e instanceof ArtifactsError && e.status === 404) return null; throw e; });
