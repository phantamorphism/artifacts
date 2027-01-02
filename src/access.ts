// Who may do what. One function decides, roleIn, and every way into a document goes through it.
import { z } from "zod";
import type { Actor } from "./core/types";
import { connectionSub } from "./connections";
import type { Said } from "./connections";
import { CHAT, PassError } from "./pass";
import type { Connection, Role } from "./pass";
export type { Role } from "./pass";

export const ROLES = ["view", "edit", "manage"] as const satisfies Role[];

/** Who a document is shared with. Kept in the document. Keys of members: "user:<id>", "agent:<id>" or "group:<id>", with the IDs that the passes hold. */
export interface Access { everyone: Role | null; members: Record<string, Role> }

/** Somebody with a genuine pass. Made in the Worker and handed to the Durable Objects, which only the Worker can reach. */
export interface Caller {
  actor: Actor;
  space: string;
  /** What to look for in a document's list. */
  subjects: string[];
  system: boolean;
  max: Role;
  merge: "none" | "agents" | "any";
  share: Role | null;
  doc?: string;
  grant?: Record<string, Role>;
  /** The ID of the connection, for an agent that has one. See connections.ts. */
  connection?: string;
  /** Milliseconds. When the pass was made: cutting somebody off ends the ones from before. */
  from: number;
  /** Milliseconds. An open connection hears nothing after this. */
  until: number;
}

export const NAME = /^[a-z0-9][a-z0-9-]{0,79}$/;
/** Not "*", which stands for all of them, see pass.ts. */
const SPACE = /^[\w.:@-]{1,100}$/;
const ID = /^[^\s/\u0000-\u001f]{1,128}$/;
const SUBJECT = /^(user|agent|group):[^\s/\u0000-\u001f]{1,128}$/;
/** Names end up in what agents read, so they are one short line. */
const label = z.string().transform((s) => s.replace(/[\s\u0000-\u001f<>]+/g, " ").trim().slice(0, 60));
const role = z.enum(ROLES);

const claims = z.object({
  space: z.string().regex(SPACE).default("main"), sub: z.string().regex(ID), name: label.optional(), kind: z.enum(["person", "agent", "system"]),
  for: z.object({ id: z.string().regex(ID), name: label.optional() }).optional(),
  groups: z.array(z.string().regex(ID)).max(100).optional(),
  doc: z.string().regex(NAME).optional(), grant: z.record(z.string().regex(NAME), role).optional(),
  max: role.optional(), merge: z.enum(["none", "agents", "any"]).optional(), share: role.optional(),
  iat: z.number(), exp: z.number(),
}).refine((p) => !p.for || p.kind === "agent", "only an agent works for somebody");

/**
 * Turns the claims of a genuine pass into a caller. `session` tells two runs of one agent apart, because what an agent
 * has read is kept per run. It comes from the caller, which is fine: it can only divide an agent's own identity.
 */
export function callerOf(pass: Record<string, unknown>, session = "", connection: string | null = null): Caller {
  const read = claims.safeParse(pass);
  if (!read.success) throw new PassError("malformed", `This pass has something wrong with "${read.error.issues[0]!.path.join(".") || read.error.issues[0]!.message}".`);
  const p = read.data;
  const agent = p.kind === "agent";
  return {
    actor: {
      // No part can hold a "/", so two different callers never get the same ID.
      id: agent ? `agent/${p.for?.id ?? ""}/${p.sub}/${session}` : `${p.kind === "system" ? "system" : "user"}/${p.sub}`,
      // Two runs of one agent are told apart, except in the chat, where each message is one.
      name: (p.name || p.sub.slice(0, 60)) + (agent && session && p.sub !== CHAT ? ` ${session.slice(0, 3)}` : ""),
      kind: agent ? "agent" : "person",
      ...(p.for && { for: p.for.name || p.for.id.slice(0, 60) }),
    },
    space: p.space, system: p.kind === "system",
    subjects: [agent && !p.for ? `agent:${p.sub}` : `user:${p.for?.id ?? p.sub}`, ...(p.groups ?? []).map((g) => `group:${g}`)],
    max: p.max ?? (agent ? "edit" : "manage"), merge: p.merge ?? "agents", share: p.share ?? null,
    ...(p.doc && { doc: p.doc }), ...(p.grant && { grant: p.grant }), ...(connection && { connection }), from: p.iat * 1000, until: p.exp * 1000,
  };
}

/**
 * What counts as somebody's own changes when they undo: theirs, by ID, and what the viewer's chat did for them, by how the
 * IDs of its runs begin. A person asks it and watches, so for them that is their work. The chat itself has all of its runs
 * for that person, so it can take back what it did for an earlier message, but not what they typed.
 */
export function ownOf(id: string): { id: string; runs: string | null } {
  const [kind, person, agent] = id.split("/");
  return { id, runs: kind === "user" ? `agent/${person}/${CHAT}/` : kind === "agent" && person && agent === CHAT ? `agent/${person}/${CHAT}/` : null };
}
export const isOwn = (me: string, who: string): boolean => { const { id, runs } = ownOf(me); return who === id || (runs !== null && who.startsWith(runs)); };
/** Whose work it is: the person's, also when an agent did it for them, and otherwise the agent's own. */
export const personOf = (who: string): string => { const [kind, person] = who.split("/"); return kind === "agent" && person ? `user/${person}` : who; };
/** Whether the viewer's chat did this, for whoever it was. */
export const byChat = (who: string): boolean => /^agent\/[^/]+\/chat\//.test(who);

const rank = (r: Role | null | undefined) => (r ? ROLES.indexOf(r) + 1 : 0);
export const atLeast = (has: Role | null, needs: Role) => rank(has) >= rank(needs);

/** Whether a caller may make a document, with this name or at all. Not when their pass is for one document, or for ones that somebody else has listed. */
export const mayCreate = (caller: Caller, name?: string): boolean => !caller.grant && (caller.doc === undefined || caller.doc === name) && atLeast(caller.max, "edit") && caller.until > Date.now();

/** What a caller may do with a document, or null when for them it doesn't exist. */
export function roleIn(caller: Caller, name: string, access: Access): Role | null {
  if (caller.doc !== undefined && caller.doc !== name) return null;
  const given = caller.system ? [ROLES[2]]
    : caller.grant ? [Object.hasOwn(caller.grant, name) ? caller.grant[name] : null]
    : [access.everyone, ...caller.subjects.map((s) => (Object.hasOwn(access.members, s) ? access.members[s] : null))];
  const best = Math.max(...given.map(rank));
  return ROLES[Math.min(best, rank(caller.max)) - 1] ?? null;
}

/** A change to who a document is shared with. null takes somebody off. */
export const accessChange = z.object({
  everyone: role.nullable().optional(),
  members: z.record(z.string().regex(SUBJECT, 'use "user:<id>", "agent:<id>" or "group:<id>"'), role.nullable()).optional(),
}).strict();
export type AccessChange = z.infer<typeof accessChange>;

export function changeAccess(access: Access, { everyone, members = {} }: AccessChange): Access {
  const all: Record<string, Role | null> = { ...access.members, ...members };
  return { everyone: everyone === undefined ? access.everyone : everyone, members: Object.fromEntries(Object.entries(all).filter(([, r]) => r)) as Record<string, Role> };
}

/** The maker manages it, or the person an agent made it for. */
export const firstAccess = (caller: Caller): Access => ({ everyone: caller.share, members: caller.system ? {} : { [caller.subjects[0]!]: "manage" } });

/** The name of a document's Durable Object. Neither part can hold a "/", so no two documents share one. */
export const objectName = (space: string, name: string) => `${space}/${name}`;

/** The names a pass can be cut off by: the person, the agent, the person an agent works for, and the agent's connection. */
export const cutOffNames = ({ subjects, actor, connection }: Caller): string[] => [subjects[0]!, ...(actor.kind === "agent" ? [`agent:${actor.id.split("/")[2]}`] : []), ...(connection ? [connectionSub(connection)] : [])];
/** Whether this caller's pass is one of those that end when `sub` is cut off at that moment. */
export const isCutOff = (caller: Caller, sub: string, before: number): boolean => !(caller.from >= before) && cutOffNames(caller).includes(sub);

/** The record of a connection, from the claims of its pass. */
export function connectionOf(pass: Record<string, unknown>, id: string, now = Date.now()): Connection {
  const p = claims.parse(pass);
  return { id, agent: p.sub, name: p.name || null, person: p.for?.id ?? null, max: p.max ?? "edit", document: p.doc ?? null, grant: p.grant ?? null, share: p.share ?? null, made: p.iat * 1000, until: p.exp * 1000, last: now };
}
/** The names that the passes of a connection can be cut off by, beside its own. */
export const ownersOf = ({ person, agent }: Connection): string[] => [...(person === null ? [] : [`user:${person}`]), `agent:${agent}`];
/**
 * Who may see connections and end them: a person, for those of their own agents, and whoever holds the secret, for all. Never
 * an agent, whatever its pass allows, and nobody with a pass that is limited in any way, such as a link for a guest.
 */
export const mayEndConnections = (caller: Caller): boolean => caller.system || (caller.actor.kind === "person" && caller.doc === undefined && !caller.grant && caller.max === "manage" && caller.until > Date.now());

/** How long an open connection of an agent with groups lasts. Then it has to come again, as a person does, and by that time its groups may be fewer. */
const GROUPS_MS = 3600_000;
/**
 * An agent's pass is good for months, and names the groups its person was in when it was made. If a later pass of that person
 * names fewer, the agent has only those. It never gets one that isn't in its own pass.
 */
export function withGroups(caller: Caller, said: Said | null, now = Date.now()): Caller {
  const [who, ...groups] = caller.subjects as [string, ...string[]];
  if (caller.actor.kind !== "agent" || !groups.length) return caller;
  const left = said && said.at > caller.from ? groups.filter((g) => said.groups.includes(g.slice("group:".length))) : groups;
  return { ...caller, subjects: [who, ...left], until: Math.min(caller.until, now + GROUPS_MS) };
}
