// A pass says who somebody is. Whoever holds the secret signs it, this side only checks it. There are no accounts,
// passwords or sign-in pages here: who somebody is, and how that is known, is settled before a pass is made.
//
// It is an ordinary JWT (HS256), so it can be made in any language with the usual library. No dependencies in this
// file, because the client uses it too.

/** view: read and watch. edit: change it, make drafts, merge. manage: also share it and delete it. */
export type Role = "view" | "edit" | "manage";

export interface Pass {
  aud: "artifacts";
  /** Documents in different spaces never meet. "main" if left out. A user or an agent has the same ID in all of them. */
  space?: string;
  /** An ID for this user or agent. Permanent, never shown. */
  sub: string;
  /** Shown to others. */
  name?: string;
  /** "system" is whoever holds the secret, as itself. It may do everything in the space. */
  kind: "person" | "agent" | "system";
  /** The person an agent works for. It then has that person's access, never more. Without it, an agent has only what was given to itself. */
  for?: { id: string; name?: string };
  /**
   * Groups this user is in, so a document can be shared with "group:<id>". What a group is, is up to you. [] says that they are
   * in none, and leaving it out says nothing. What a person's own pass says here also counts for agents whose pass is older.
   */
  groups?: string[];
  /** Good for this one document only. */
  doc?: string;
  /** Exactly these documents, with these roles. Who a document is shared with is not asked. */
  grant?: Record<string, Role>;
  /** Never more than this, whatever the document says. Agents: "edit" if left out. */
  max?: Role;
  /** What an agent may merge. "agents" (if left out): anything, unless a person's change is in a conflict. */
  merge?: "none" | "agents" | "any";
  /** What everybody in the space may do with documents made with this pass. Left out: nothing, only the maker sees them. */
  share?: Role;
  /** Makes two passes different that say the same, so that each agent's connection can be ended by itself. Anything will do. */
  jti?: string;
  iat: number;
  exp: number;
}

/** An agent that has been here with a pass that lasts longer than an hour. What the server keeps of it, see connections.ts. */
export interface Connection {
  /** Made of what the pass says. It names the pass and is no help in making one. */
  id: string;
  /** The ID that the host gave this agent, such as "claude-code", and its name. */
  agent: string; name: string | null;
  /** Who it works for. null: nobody, it has only what was given to itself. */
  person: string | null;
  /** What the pass allows at most. It never gets more than its person has. */
  max: Role;
  /** Good for this one document only. */
  document: string | null;
  /** Good for exactly these documents. */
  grant: Record<string, Role> | null;
  /** What everybody in the space may do with documents that it makes. */
  share: Role | null;
  /** Milliseconds. When the pass was made, when it runs out, and when it was last used, give or take a minute. */
  made: number; until: number; last: number;
}

export type Refusal = "missing" | "malformed" | "signature" | "expired";
export class PassError extends Error {
  constructor(readonly why: Refusal, message: string) { super(message); }
}

/** The agent behind the viewer's chat, whatever model that is. People ask it for changes and watch, so what it changes for somebody counts as theirs when they undo. */
export const CHAT = "chat";
/**
 * In the place of a space: all of them. Only for a pass of the kind "system", and good for nothing but cutting somebody off. No
 * space can have this name, so every other way in refuses such a pass.
 */
export const EVERYWHERE = "*";
const MIN_SECRET = 32;
const MAX_TOKEN = 4000;
const SKEW = 30; // seconds that two servers' clocks may differ
const text = new TextEncoder();
const HEADER = base64url(text.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));

/** Two secrets with a space between them: the first signs, both are accepted. That is how you change it without cutting anybody off. */
export function secretsOf(secret: string | undefined): string[] {
  const all = (secret ?? "").split(/\s+/).filter(Boolean);
  if (!all.length || all.some((s) => s.length < MIN_SECRET)) throw new Error(`ARTIFACTS_SECRET must be at least ${MIN_SECRET} characters. Make one with: openssl rand -hex 32`);
  return all;
}

/**
 * The key between a server and the helper that runs programs for its chat. It is made from the secret, so there is no second
 * one to keep. What is signed with it is no pass here, so whoever overhears it, or takes the helper's place, has nothing.
 */
export const helperKey = (secret: string | undefined): string => secretsOf(secret).map((s) => `${s}:helper`).join(" ");

export async function signPass(secret: string, pass: Omit<Pass, "aud" | "iat" | "exp">, seconds: number, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000);
  const body = `${HEADER}.${base64url(text.encode(JSON.stringify({ aud: "artifacts", ...pass, iat, exp: iat + Math.floor(seconds) })))}`;
  const token = `${body}.${base64url(new Uint8Array(await crypto.subtle.sign("HMAC", await key(secretsOf(secret)[0]!, "sign"), text.encode(body))))}`;
  if (token.length > MAX_TOKEN) throw new Error("This pass is too large. Put fewer groups or documents in it.");
  return token;
}

/** The claims of a genuine pass that hasn't run out. Whether they make sense is checked in access.ts. */
export async function openPass(secret: string | undefined, token: string | null | undefined, now = Date.now()): Promise<Record<string, unknown> & { iat: number; exp: number }> {
  const secrets = secretsOf(secret);
  if (!token) throw new PassError("missing", "This needs a pass.");
  const [head, claims, signature, more] = token.split(".");
  if (token.length > MAX_TOKEN || !head || !claims || !signature || more !== undefined) throw new PassError("malformed", "This is not a pass.");
  // The algorithm is ours to choose, never the token's.
  if (json(head)?.alg !== "HS256") throw new PassError("malformed", "This is not a pass.");
  const signed = bytes(signature);
  let genuine = false;
  for (const secret of secrets) genuine ||= !!signed && await crypto.subtle.verify("HMAC", await key(secret, "verify"), signed, text.encode(`${head}.${claims}`));
  if (!genuine) throw new PassError("signature", "This pass was not signed with this server's secret.");
  const pass = json(claims);
  if (!pass || pass.aud !== "artifacts" || typeof pass.iat !== "number" || typeof pass.exp !== "number" || pass.iat > now / 1000 + SKEW) throw new PassError("malformed", "This is not a pass for artifacts.");
  if (pass.exp <= now / 1000) throw new PassError("expired", "This pass has run out. Get a new one.");
  return pass as Record<string, unknown> & { iat: number; exp: number };
}

/** An agent's pass that is good for longer than this is a connection: it is kept somewhere, so it has a record and can be ended by itself. */
const CONNECTION_SECONDS = 3600;
/**
 * The ID of the connection that a genuine pass stands for, or null when it stands for none. It is made of the claims alone.
 * Those are signed, so nobody can change them, while a signature can be written in more than one way.
 */
export async function connectionId(token: string, { kind, iat, exp }: { kind?: unknown; iat: number; exp: number }): Promise<string | null> {
  if (kind !== "agent" || exp - iat <= CONNECTION_SECONDS) return null;
  const print = new Uint8Array(await crypto.subtle.digest("SHA-256", text.encode(token.split(".")[1]!)));
  return [...print.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const key = (secret: string, use: "sign" | "verify") => crypto.subtle.importKey("raw", text.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [use]);

function base64url(data: Uint8Array): string {
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function bytes(encoded: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[\w-]+$/.test(encoded)) return null;
  try { return Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)); } catch { return null; }
}
function json(encoded: string): Record<string, unknown> | null {
  const data = bytes(encoded);
  try { const value: unknown = data && JSON.parse(new TextDecoder().decode(data)); return value && typeof value === "object" ? value as Record<string, unknown> : null; } catch { return null; }
}
