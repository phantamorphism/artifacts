// One per space: the list of its documents. It holds nothing that isn't also in the documents themselves, except
// who was cut off, and the connections of agents.
//
// And one for all spaces together, called EVERYWHERE. It has no documents. It holds who was cut off in every space, and
// which spaces there are, because nothing else can list them: a space is there as soon as a pass names it.
import { DurableObject } from "cloudflare:workers";
import { atLeast, isCutOff, mayCreate, mayEndConnections, objectName, ownersOf, roleIn } from "./access";
import type { Access, Caller, Role } from "./access";
import { Connections, connectionSub, FOR_GOOD } from "./connections";
import type { Said } from "./connections";
import { goneFor } from "./deleted";
import type { Gone, GoneDraft } from "./deleted";
import type { ArtifactsEnv } from "./env";
import { folderPath, isUnder } from "./folders";
import { Budget, CLOSE, hangUp } from "./live";
import { EVERYWHERE } from "./pass";
import type { Connection } from "./pass";
import { People } from "./people";
import type { KnownLogin } from "./people";
import { INDEX_STEPS, isEmpty, takeSteps } from "./schema-steps";

export interface Listed { name: string; type: string; title: string; /** "" is the top level. */ folder: string; drafts: string[]; updated: number; by: string; deleted: number | null; /** Null when it isn't deleted, or was before this was kept. */ deletedBy: string | null }
export interface Found extends Listed { role: Role }
export interface Query {
  search?: string; type?: string; deleted?: boolean; limit?: number; before?: number;
  /** Only what is in this folder, "" for the top level. With nested, what is in the folders inside it too. */
  folder?: string; nested?: boolean;
}
/** The last document that somebody has. The next ones come after it. */
type After = [updated: number, name: string];
/** How many documents a viewer gets at once. */
const PAGE = 100;
/** What the key of a space begins with, in the one for all spaces. */
const SPACES = "space:";
/** How many documents, or spaces, are told at once that somebody was cut off. */
const AT_ONCE = 200;
type Row = Omit<Listed, "drafts"> & { drafts: string; access: string; rev: number; /** GoneDraft[] */ gone: string };

export class ArtifactIndex extends DurableObject<ArtifactsEnv> {
  private readonly sql = this.ctx.storage.sql;
  private ready = false;
  constructor(ctx: DurableObjectState, env: ArtifactsEnv) {
    super(ctx, env);
    if (!isEmpty(this.sql)) this.open();
  }
  private open(): void { if (!this.ready) { takeSteps(this.ctx.storage, INDEX_STEPS); this.ready = true; } }

  /** A document says how it is now. rev counts its changes, so a late message can't undo a newer one. gone: its deleted drafts. */
  touch({ name, type, title, folder, drafts, updated, by, deleted, deletedBy = null }: Listed, access: Access, rev: number, gone: GoneDraft[] = []): void {
    this.open();
    const old = this.sql.exec<Row>("SELECT * FROM docs WHERE name = ?", name).toArray()[0];
    if (old && old.rev >= rev) return;
    this.sql.exec("INSERT OR REPLACE INTO docs (name, type, title, folder, drafts, updated, by, access, deleted, rev, deletedBy, gone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", name, type, title, folder, JSON.stringify(drafts), updated, by, JSON.stringify(access), deleted, rev, deletedBy, JSON.stringify(gone));
    const now: Listed = { name, type, title, folder, drafts, updated, by, deleted, deletedBy };
    const before = old && old.deleted === null ? JSON.parse(old.access) as Access : null;
    this.tell((caller) => {
      const role = deleted === null ? roleIn(caller, name, access) : null;
      // was: the folder they have seen it in until now, so that they can count without asking.
      const was = before && roleIn(caller, name, before) ? old!.folder : null;
      if (role) return { t: "doc", doc: { ...now, role }, was };
      return was === null ? null : { t: "gone", name, was };
    });
    this.tellDeleted(old, { ...now, access: JSON.stringify(access), gone: JSON.stringify(gone) });
  }
  /** Whoever may bring something back hears that there is more or less of it, or that it is called something else. What it is, their viewer asks for when it is on show. */
  private tellDeleted(old: Omit<Row, "drafts" | "rev"> | undefined, now?: Omit<Row, "drafts" | "rev">): void {
    if (![old, now].some((row) => row && (row.deleted !== null || row.gone !== "[]"))) return;
    const sees = (caller: Caller, row?: typeof now) => JSON.stringify(row ? goneFor(caller, row) : []);
    this.tell((caller) => (sees(caller, old) === sees(caller, now) ? null : { t: "deletions" }));
  }
  forget(name: string): void {
    if (!this.ready) return;
    const row = this.sql.exec<Row>("SELECT * FROM docs WHERE name = ?", name).toArray()[0];
    this.sql.exec("DELETE FROM docs WHERE name = ?", name);
    if (row && row.deleted === null) this.tell((caller) => (roleIn(caller, name, JSON.parse(row.access)) ? { t: "gone", name, was: row.folder } : null));
    this.tellDeleted(row);
  }

  /** What this caller may see, newest first. */
  list(caller: Caller, { search, type, deleted = false, limit = 200, before, folder, nested = false }: Query = {}): Found[] {
    return this.find(caller, { search, type, deleted, folder, nested }, Math.min(limit, 1000), before === undefined ? undefined : [before, ""]);
  }
  private find(caller: Caller, { search, type, deleted = false, folder, nested = false }: Query, limit: number, after: After = [Number.MAX_SAFE_INTEGER, ""]): Found[] {
    if (!this.ready) return [];
    const words = (search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const exactly = folder !== undefined && !nested;
    const rows = this.sql.exec<Row>(`SELECT * FROM docs WHERE deleted IS ${deleted ? "NOT NULL" : "NULL"} AND (updated < ? OR (updated = ? AND name < ?))${exactly ? " AND folder = ?" : ""} ORDER BY updated DESC, name DESC`,
      after[0], after[0], after[1], ...(exactly ? [folder] : []));
    const found: Found[] = [];
    for (const row of rows) {
      if (found.length >= limit) break;
      if ((type && row.type !== type) || (nested && !isUnder(row.folder, folder ?? ""))) continue;
      const text = `${row.name} ${row.title} ${row.folder}`.toLowerCase();
      if (!words.every((w) => text.includes(w))) continue;
      const role = roleIn(caller, row.name, JSON.parse(row.access));
      if (!role || (deleted && !atLeast(role, "manage"))) continue;
      const { access: _a, rev: _r, gone: _g, ...doc } = row;
      found.push({ ...doc, drafts: JSON.parse(row.drafts), role });
    }
    return found;
  }

  /** What this caller may bring back, documents and drafts, the last deleted first. after: the last one that somebody has, as [deleted, address]. */
  deleted(caller: Caller, search = "", limit = PAGE, after?: [deleted: number, address: string]): { items: Gone[]; more: boolean } {
    if (!this.ready) return { items: [], more: false };
    const words = search.toLowerCase().split(/\s+/).filter(Boolean), address = (g: Gone) => `${g.name}@${g.draft ?? ""}`;
    const all: Gone[] = [];
    for (const row of this.sql.exec<Row>("SELECT * FROM docs WHERE deleted IS NOT NULL OR gone <> '[]'")) {
      for (const each of goneFor(caller, row)) {
        const text = `${each.name} ${each.draft ?? ""} ${each.title} ${each.folder}`.toLowerCase();
        if (words.every((w) => text.includes(w)) && (!after || each.deleted < after[0] || (each.deleted === after[0] && address(each) > after[1]))) all.push(each);
      }
    }
    all.sort((a, b) => b.deleted - a.deleted || (address(a) < address(b) ? -1 : 1));
    return { items: all.slice(0, limit), more: all.length > limit };
  }

  /** The folders in which this caller may see a document, and how many. One that holds only other folders isn't among them: it is in their paths. */
  folders(caller: Caller): { path: string; documents: number }[] {
    if (!this.ready) return [];
    const count = new Map<string, number>();
    for (const row of this.sql.exec<Pick<Row, "name" | "folder" | "access">>("SELECT name, folder, access FROM docs WHERE deleted IS NULL ORDER BY folder")) {
      if (roleIn(caller, row.name, JSON.parse(row.access))) count.set(row.folder, (count.get(row.folder) ?? 0) + 1);
    }
    return [...count].map(([path, documents]) => ({ path, documents }));
  }

  /** What is in a folder and those inside it, some at a time and by name, so that whoever moves it all comes to an end, whatever others do meanwhile. */
  under(caller: Caller, folder: string, after: string, limit: number): { documents: { name: string; folder: string; role: Role }[]; next: string | null } {
    const documents: { name: string; folder: string; role: Role }[] = [];
    if (this.ready) for (const row of this.sql.exec<Pick<Row, "name" | "folder" | "access">>("SELECT name, folder, access FROM docs WHERE deleted IS NULL AND name > ? ORDER BY name", after)) {
      const role = isUnder(row.folder, folder) ? roleIn(caller, row.name, JSON.parse(row.access)) : null;
      if (!role) continue;
      if (documents.length === limit) return { documents, next: documents.at(-1)!.name };
      documents.push({ name: row.name, folder: row.folder, role });
    }
    return { documents, next: null };
  }

  /**
   * Passes this user or agent got before now stop working, and what they have open closes. New ones work, so stop handing
   * them out as well. In the one for all spaces that is so in each of them, also in one that is new later.
   */
  async cutOff(space: string, sub: string, before = Date.now()): Promise<void> {
    this.open();
    this.sql.exec("INSERT INTO cut_off VALUES (?, ?) ON CONFLICT (sub) DO UPDATE SET before = max(before, excluded.before)", sub, before);
    for (const socket of this.ctx.getWebSockets()) if (isCutOff(this.who(socket), sub, before)) hangUp(socket, CLOSE.noAccess, "Your access has ended.");
    this.sql.exec("INSERT OR REPLACE INTO hang_ups VALUES (?, '')", sub);
    await this.ctx.storage.put("space", space);
    await this.tellOn({ sub, done_to: "" });
  }
  /** An error makes this run again, from where it was. */
  async alarm(): Promise<void> {
    const next = this.sql.exec<{ sub: string; done_to: string }>("SELECT * FROM hang_ups LIMIT 1").toArray()[0];
    if (next) await this.tellOn(next);
  }
  /** Tells every document to hang up on somebody, or every space to do that. Some at a time, the alarm does the rest. */
  private async tellOn({ sub, done_to }: { sub: string; done_to: string }): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + 1000);
    const space = (await this.ctx.storage.get<string>("space"))!;
    const [before] = this.cutOffs([sub]) as [number];
    const names = space === EVERYWHERE ? [...this.ctx.storage.kv.list({ prefix: SPACES, startAfter: SPACES + done_to, limit: AT_ONCE })].map(([key]) => key.slice(SPACES.length))
      : this.sql.exec<{ name: string }>("SELECT name FROM docs WHERE name > ? ORDER BY name LIMIT ?", done_to, AT_ONCE).toArray().map((r) => r.name);
    await Promise.all(names.map((name) => (space === EVERYWHERE ? this.env.ARTIFACT_INDEX.getByName(name).cutOff(name, sub, before) : this.env.ARTIFACTS.getByName(objectName(space, name)).hangUp(sub, before))));
    if (this.cutOffs([sub])[0] !== before) return; // cut off once more meanwhile, so it starts over
    if (names.length === AT_ONCE) this.sql.exec("UPDATE hang_ups SET done_to = ? WHERE sub = ?", names.at(-1)!, sub);
    else this.sql.exec("DELETE FROM hang_ups WHERE sub = ?", sub);
  }
  /**
   * For each name, the moment before which its passes don't count. The one for all spaces is told which space asks, and
   * remembers it. No pass is good anywhere before this was asked, so there is no space with somebody in it that it doesn't know.
   */
  cutOffs(subs: string[], space?: string): (number | null)[] {
    const { kv } = this.ctx.storage;
    if (space !== undefined && !kv.get(SPACES + space)) kv.put(SPACES + space, true);
    return subs.map((sub) => (this.ready ? this.sql.exec<{ before: number }>("SELECT before FROM cut_off WHERE sub = ?", sub).toArray()[0]?.before ?? null : null));
  }

  // The agents that are connected, see connections.ts.
  private readonly connected = new Connections(this.ctx.storage);
  /**
   * Somebody is here with a pass that isn't known yet, or not since a moment ago. The answer is when their names were cut
   * off, as from cutOffs, and what `person` has last said of their groups. connection: an agent's. said: a person's own.
   */
  met(names: string[], person: string | null, { connection, said }: { connection?: Connection; said?: Said }): { before: (number | null)[]; said: Said | null } {
    const before = this.cutOffs(names);
    // Nothing is kept of a pass that no longer counts. Whoever still has one could otherwise write here with it.
    if (!before.some((b) => b !== null && (connection?.made ?? said?.at ?? 0) < b)) {
      if (connection && this.connected.note(connection)) this.clearConnections();
      if (said && person !== null) this.connected.say(person, said);
    }
    return { before, said: person === null ? null : this.connected.said(person) };
  }
  /** Forgets what has run out, and that it was ended. */
  private clearConnections(): void { for (const id of this.connected.clear()) if (this.ready) this.sql.exec("DELETE FROM cut_off WHERE sub = ?", connectionSub(id)); }
  /** Without those whose person or agent was cut off after they were made. For everybody with null. */
  connections(person: string | null): Connection[] {
    this.clearConnections();
    return this.connected.list(person).filter((c) => !this.cutOffs(ownersOf(c)).some((before) => before !== null && c.made < before));
  }
  /** Ends one connection, and closes what it has open. false: there is none, or it isn't this person's. */
  async endConnection(space: string, person: string | null, id: string): Promise<boolean> {
    if (!this.connected.end(person, id)) return false;
    await this.cutOff(space, connectionSub(id), FOR_GOOD);
    return true;
  }

  // Who has signed in, see people.ts. Only the object that keeps a space's people is asked these six, and it has no documents.
  private readonly people = new People(this.ctx.storage);
  signedIn(login: string, name: string | null): string { return this.people.signedIn(login, name); }
  logins(): KnownLogin[] { return this.people.logins(); }
  known(ids: string[]): Map<string, { name: string | null; person: string }> { return this.people.known(ids); }
  called(text: string): { id: string; name: string | null }[] { return this.people.called(text); }
  link(login: string, person: string): { person: string } | { problem: string } { return this.people.link(login, person); }
  unlink(login: string): { person: string } | { problem: string } { return this.people.unlink(login); }
  /** People and groups that this caller shares other documents with, as far as they manage those: then they can see that already. The latest first. */
  alsoShared(caller: Caller, limit: number): string[] {
    const found = new Set<string>();
    if (this.ready) for (const { name, access: kept } of this.sql.exec<Pick<Row, "name" | "access">>("SELECT name, access FROM docs WHERE deleted IS NULL ORDER BY updated DESC")) {
      const access = JSON.parse(kept) as Access;
      if (!atLeast(roleIn(caller, name, access), "manage")) continue;
      for (const who of Object.keys(access.members)) { if (found.size >= limit) return [...found]; found.add(who); }
    }
    return [...found];
  }
  /** The documents that are shared with this name itself, deleted ones too, some at a time. */
  sharedWith(subject: string, after: string, limit: number): { documents: { name: string; access: Access }[]; next: string | null } {
    const documents: { name: string; access: Access }[] = [];
    if (this.ready) for (const { name, access: kept } of this.sql.exec<Pick<Row, "name" | "access">>("SELECT name, access FROM docs WHERE name > ? ORDER BY name", after)) {
      const access = JSON.parse(kept) as Access;
      if (!Object.hasOwn(access.members, subject)) continue;
      if (documents.length === limit) return { documents, next: documents.at(-1)!.name };
      documents.push({ name, access });
    }
    return { documents, next: null };
  }

  async fetch(request: Request): Promise<Response> {
    const caller = JSON.parse(request.headers.get("x-artifact-caller")!) as Caller;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(caller);
    server.send(JSON.stringify({ t: "list", me: caller.actor.name, left: caller.until - Date.now(), create: mayCreate(caller), deletes: atLeast(caller.max, "edit"), connections: mayEndConnections(caller), folders: this.folders(caller), ...this.page(caller, { folder: "" }) }));
    return new Response(null, { status: 101, webSocket: client });
  }
  private page(caller: Caller, query: Query, after?: After): { docs: Found[]; more: boolean } {
    const docs = this.find(caller, query, PAGE + 1, after);
    return { docs: docs.slice(0, PAGE), more: docs.length > PAGE };
  }
  private readonly budget = new Budget();
  /** The viewer asks for what is in a folder when somebody opens it, and for what matches a search. It only ever gets what the list would give this caller. */
  webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): void {
    const caller = this.who(socket);
    if (caller.until <= Date.now()) return hangUp(socket, CLOSE.expired, "The pass has run out.");
    if (String(raw).length > 5000 || !this.budget.allow(socket, caller)) return;
    let m: { t?: unknown; folder?: unknown; search?: unknown; after?: unknown } | null;
    try { m = JSON.parse(String(raw)); } catch { return; }
    const after = Array.isArray(m?.after) && typeof m.after[0] === "number" && typeof m.after[1] === "string" ? m.after as After : undefined;
    if (m?.t === "folder" && typeof m.folder === "string") {
      let folder: string;
      try { folder = folderPath(m.folder); } catch { return; }
      socket.send(JSON.stringify({ t: "folder", folder, first: !after, ...this.page(caller, { folder }, after) }));
    } else if (m?.t === "search" && typeof m.search === "string") {
      socket.send(JSON.stringify({ t: "found", search: m.search, first: !after, ...this.page(caller, { search: m.search }, after) }));
    } else if (m?.t === "deleted" && typeof m.search === "string") {
      socket.send(JSON.stringify({ t: "deleted", search: m.search, first: !after, ...this.deleted(caller, m.search, PAGE, after) }));
    }
  }

  private who = (socket: WebSocket) => socket.deserializeAttachment() as Caller;
  private tell(message: (caller: Caller) => object | null): void {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      const caller = this.who(socket);
      if (caller.until <= Date.now()) { hangUp(socket, CLOSE.expired, "The pass has run out."); continue; }
      const m = message(caller);
      if (m) try { socket.send(JSON.stringify(m)); } catch { /* it is closing */ }
    }
  }
}
