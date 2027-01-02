// Who is here and what they hear about: WebSockets for the viewer and for harnesses, and waiting agents.
import { isCutOff } from "./access";
import { countedAs, Counter } from "./limits";
import type { Caller, Role } from "./access";
import type { Actor } from "./core/types";
import type { Answers } from "./core/merge";

/** What the viewer may send. Everything arrives from a browser, so nothing in it is trusted. */
export interface ClientMessage {
  t: "edit" | "command" | "problem" | "fork" | "merge" | "sync" | "version" | "history" | "restore" | "undo" | "delete" | "picture" | "compare" | "title" | "begin" | "split" | "drop";
  image?: string;
  /** Made up by the client, so that a message sent twice counts once. */
  command: string;
  id?: string; value?: string; base?: string;
  /** What was behind the cursor when somebody pressed Enter, and the ID of the part that it goes into. */
  rest?: string; next?: string;
  /** One of the type's commands. */
  name?: string; input?: unknown;
  text?: string;
  draft?: string;
  /** A version, by the number of its last change. */
  at?: number;
  commit?: boolean; answers?: Answers;
  /** Whether to go on hearing what merging this draft would do. */
  on?: boolean;
}

interface Attachment { caller: Caller; draft: string; role: Role; compares?: boolean }
export interface Present { id: string; name: string; for?: string; kind: string; draft: string; tool: string | null; at: number; changed?: number; done?: boolean }

const ACTIVE_MS = 60_000;
/** Tools that change nothing. By their whole name, because a type's own tools have names that anybody may choose. */
const LOOKING = /^artifact_(read|grep|wait|list|guide|history)$/;
/** Codes a viewer understands when its connection is closed. */
export const CLOSE = { expired: 4401, noAccess: 4403, gone: 4404, tooMany: 4429 } as const;

export class Live {
  /** Agents have no connection, only calls. The last one says when they were here. In memory: after a restart nobody is active. */
  private agents = new Map<string, Present>();
  private waiting = new Set<() => void>();
  private problems = new Map<string, { seq: number; text: string }>();

  /** mark: what the viewers get in place of an ID. */
  constructor(private readonly ctx: DurableObjectState, private readonly mark: (id: string) => string) {}

  connect(caller: Caller, draft: string, role: Role): { client: WebSocket; server: WebSocket } {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [`draft:${draft}`]);
    server.serializeAttachment({ caller, draft, role } satisfies Attachment);
    return { client, server };
  }
  who(socket: WebSocket): Attachment { return socket.deserializeAttachment() as Attachment; }

  /** Open connections, without the ones whose pass has run out. Those are closed here, so nothing is ever sent to them. */
  sockets(draft: string | null, except?: WebSocket): WebSocket[] {
    const now = Date.now();
    return (draft === null ? this.ctx.getWebSockets() : this.ctx.getWebSockets(`draft:${draft}`)).filter((socket) => {
      if (socket === except || socket.readyState !== WebSocket.OPEN) return false;
      if (this.who(socket).caller.until > now) return true;
      hangUp(socket, CLOSE.expired, "The pass has run out.");
      return false;
    });
  }

  watched(draft: string): boolean { return this.sockets(draft).length > 0; }

  /** Sends to everyone looking at a draft, or to everyone. The message is only made if there is someone to read it. */
  tell(draft: string | null, message: object | (() => object), except?: WebSocket): void { this.send(this.sockets(draft, except), message); }
  /** To those who manage the document, and to nobody else. */
  tellManagers(message: object): void { this.send(this.sockets(null).filter((socket) => this.who(socket).role === "manage"), message); }
  private send(sockets: WebSocket[], message: object | (() => object)): void {
    if (!sockets.length) return;
    const text = JSON.stringify(typeof message === "function" ? message() : message);
    for (const socket of sockets) try { socket.send(text); } catch { /* it is closing */ }
  }

  /** Somebody looking at a draft wants to see what merging it would do, or no longer. Kept with the connection, so it outlasts a sleep. */
  compare(socket: WebSocket, compares: boolean): void { socket.serializeAttachment({ ...this.who(socket), compares } satisfies Attachment); }
  private comparing(draft: string | null): WebSocket[] { return this.sockets(draft).filter((socket) => this.who(socket).compares); }
  /** The drafts that somebody is comparing. */
  compared(): string[] { return [...new Set(this.comparing(null).map((socket) => this.who(socket).draft))]; }
  tellComparing(draft: string, message: object): void { this.send(this.comparing(draft), message); }

  /** After a change of access: closes the connections that may no longer be here, and tells the others what they may do now. */
  recheck(roleOf: (caller: Caller) => Role | null): void {
    for (const socket of this.sockets(null)) {
      const had = this.who(socket), { caller, role } = had;
      const now = roleOf(caller);
      if (now === null) { hangUp(socket, CLOSE.noAccess, "You no longer have access to this document."); continue; }
      if (now === role) continue;
      socket.serializeAttachment({ ...had, role: now } satisfies Attachment);
      socket.send(JSON.stringify({ t: "role", role: now }));
    }
  }
  /** In memory: whoever waits here doesn't outlast it either. */
  private ended = new Map<string, number>();
  /** Ends the connections of somebody whose access to everything has ended, and their waiting, if their pass is from before that. */
  hangUp(sub: string, before: number): void {
    this.ended.set(sub, before);
    for (const socket of this.sockets(null)) if (isCutOff(this.who(socket).caller, sub, before)) hangUp(socket, CLOSE.noAccess, "Your access has ended.");
    this.wake();
  }
  hasEnded(caller: Caller): boolean { return [...this.ended].some(([sub, before]) => isCutOff(caller, sub, before)); }
  /** Closes the connections of one draft, or all. */
  close(draft: string | null, reason: string): void { for (const socket of this.sockets(draft)) hangUp(socket, CLOSE.gone, reason); }

  active(who: Actor, draft: string, tool: string, done = false): void {
    const key = `${who.id}@${draft}`;
    const before = this.agents.get(key);
    const looking = LOOKING.test(tool);
    this.agents.set(key, { id: who.id, name: who.name, ...(who.for && { for: who.for }), kind: who.kind, draft, tool, at: Date.now(), changed: looking ? before?.changed : Date.now(), done: done || (looking && before?.done) });
    if (done && !before?.done) this.wake(); // others may be waiting only for this. Once, or two waiting agents would wake each other forever.
    this.presence();
  }

  /** Whether every other agent that is here has said it is finished. False when there is no other. */
  allDone(draft: string, me: string): boolean {
    const others = this.present().filter((p) => p.kind === "agent" && p.draft === draft && p.id !== me);
    return others.length > 0 && others.every((p) => p.done);
  }

  present(except?: WebSocket): Present[] {
    const people = new Map<string, Present>();
    for (const socket of this.sockets(null, except)) {
      const { caller: { actor }, draft } = this.who(socket);
      people.set(`${actor.id}@${draft}`, { id: actor.id, name: actor.name, ...(actor.for && { for: actor.for }), kind: actor.kind, draft, tool: null, at: Date.now() });
    }
    return [...people.values(), ...[...this.agents.values()].filter((a) => a.at > Date.now() - ACTIVE_MS)];
  }
  /** Tells the viewers who is here. The IDs in their passes stay out. */
  presence(leaving?: WebSocket): void {
    this.tell(null, () => ({ t: "presence", now: Date.now(), present: this.present(leaving).map(({ id, ...p }) => ({ ...p, by: this.mark(id) })) }), leaving);
  }

  /** One line for an agent about who else is around. */
  others(draft: string, me: string): string | null {
    const others = this.present().filter((p) => p.draft === draft && p.id !== me);
    const ago = (at: number) => Math.round((Date.now() - at) / 1000);
    return others.length ? `Also here: ${others.map((p) => (p.kind === "person" ? `${p.name} (a person, watching)`
      : `${p.name} (${[p.done && "says its part is done", p.tool === "artifact_wait" ? !p.done && "waiting for changes by others" : `last call ${ago(p.at)} s ago`, p.changed ? `last change ${ago(p.changed)} s ago` : "no changes yet"].filter(Boolean).join(", ")})`)).join(", ")}.` : "Nobody else has been active here in the last minute.";
  }

  /** Resolves at the next change to this artifact, or after a while. */
  changed(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.waiting.delete(done); resolve(); };
      const timer = setTimeout(done, Math.max(0, ms));
      this.waiting.add(done);
    });
  }
  wake(): void { [...this.waiting].forEach((done) => done()); }

  /** What an app's own script last reported, so that agents, who can't see it run, hear about it. */
  problem(draft: string): { seq: number; text: string } | null { return this.problems.get(draft) ?? null; }
  /** An empty text means that a browser has just loaded it. */
  setProblem(draft: string, seq: number, text: string): void { this.problems.set(draft, { seq, text: text.slice(0, 300) }); }

  private readonly budget = new Budget();
  private readonly drafted = new Counter();
  /** Whether somebody may make one more draft over a connection. Through a tool it counts with the documents, see limits.ts. */
  mayDraft(caller: Caller): boolean { const who = countedAs(caller); return who === null || this.drafted.take(who, { most: 60, ms: 3600_000 }) === 0; }
  allow = (socket: WebSocket): boolean => this.budget.allow(socket, this.who(socket).caller);
}

/**
 * At most 20 messages a second over one connection, with room for a short burst, and as much as five connections from one
 * person in one place, however many they open. Several can go by one ID, such as all who have a guest's link.
 */
export class Budget {
  private known = new WeakMap<WebSocket, { left: number; at: number }>();
  private each = new Counter();
  allow(socket: WebSocket, caller: Caller): boolean {
    const now = Date.now();
    const { left, at } = this.known.get(socket) ?? { left: 40, at: now };
    const room = Math.min(40, left + ((now - at) / 1000) * 20);
    this.known.set(socket, { left: Math.max(0, room - 1), at: now });
    if (room < 1) return false;
    const who = countedAs(caller);
    return who === null || this.each.take(who, { most: 200, ms: 2000 }) === 0;
  }
}

/** Says why, then closes. Both, because the event for a closed connection can reach a browser seconds later. */
export function hangUp(socket: WebSocket, code: number, reason: string, wait?: number): void {
  // A close holds 123 bytes at most. The message before it holds all.
  try { socket.send(JSON.stringify({ t: "bye", code, reason, wait })); socket.close(code, reason.length > 120 ? "" : reason); } catch { /* it is closing already */ }
}
