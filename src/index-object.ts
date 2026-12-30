// One per space: the list of its documents. It holds nothing that isn't also in the documents themselves, except
// who was cut off.
import { DurableObject } from "cloudflare:workers";
import { atLeast, cutOffNames, mayCreate, objectName, roleIn } from "./access";
import type { Access, Caller, Role } from "./access";
import type { ArtifactsEnv } from "./env";
import { CLOSE, hangUp } from "./live";
import { INDEX_STEPS, isEmpty, takeSteps } from "./schema-steps";

export interface Listed { name: string; type: string; title: string; drafts: string[]; updated: number; by: string; deleted: number | null }
export interface Found extends Listed { role: Role }
export interface Query { search?: string; type?: string; deleted?: boolean; limit?: number; before?: number }
type Row = Omit<Listed, "drafts"> & { drafts: string; access: string; rev: number };

export class ArtifactIndex extends DurableObject<ArtifactsEnv> {
  private readonly sql = this.ctx.storage.sql;
  private ready = false;
  constructor(ctx: DurableObjectState, env: ArtifactsEnv) {
    super(ctx, env);
    if (!isEmpty(this.sql)) this.open();
  }
  private open(): void { if (!this.ready) { takeSteps(this.ctx.storage, INDEX_STEPS); this.ready = true; } }

  /** A document says how it is now. rev counts its changes, so a late message can't undo a newer one. */
  touch({ name, type, title, drafts, updated, by, deleted }: Listed, access: Access, rev: number): void {
    this.open();
    const old = this.sql.exec<Row>("SELECT * FROM docs WHERE name = ?", name).toArray()[0];
    if (old && old.rev >= rev) return;
    this.sql.exec("INSERT OR REPLACE INTO docs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", name, type, title, JSON.stringify(drafts), updated, by, JSON.stringify(access), deleted, rev);
    const now: Listed = { name, type, title, drafts, updated, by, deleted };
    const before = old && old.deleted === null ? JSON.parse(old.access) as Access : null;
    this.tell((caller) => {
      const role = deleted === null ? roleIn(caller, name, access) : null;
      if (role) return { t: "doc", doc: { ...now, role } };
      return before && roleIn(caller, name, before) ? { t: "gone", name } : null;
    });
  }
  forget(name: string): void {
    if (!this.ready) return;
    const row = this.sql.exec<Row>("SELECT * FROM docs WHERE name = ?", name).toArray()[0];
    this.sql.exec("DELETE FROM docs WHERE name = ?", name);
    if (row && row.deleted === null) this.tell((caller) => (roleIn(caller, name, JSON.parse(row.access)) ? { t: "gone", name } : null));
  }

  /** What this caller may see, newest first. */
  list(caller: Caller, { search, type, deleted = false, limit = 200, before }: Query = {}): Found[] {
    if (!this.ready) return [];
    const words = (search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const found: Found[] = [];
    for (const row of this.sql.exec<Row>(`SELECT * FROM docs WHERE deleted IS ${deleted ? "NOT NULL" : "NULL"} AND updated < ? ORDER BY updated DESC`, before ?? Number.MAX_SAFE_INTEGER)) {
      const role = roleIn(caller, row.name, JSON.parse(row.access));
      if (!role || (deleted && !atLeast(role, "manage")) || (type && row.type !== type)) continue;
      const text = `${row.name} ${row.title}`.toLowerCase();
      if (!words.every((w) => text.includes(w))) continue;
      const { access: _a, rev: _r, ...doc } = row;
      found.push({ ...doc, drafts: JSON.parse(row.drafts), role });
      if (found.length >= Math.min(limit, 1000)) break;
    }
    return found;
  }

  /** Passes this user or agent got before now stop working, and what they have open closes. New ones work, so stop handing them out as well. */
  async cutOff(space: string, sub: string): Promise<void> {
    this.open();
    this.sql.exec("INSERT OR REPLACE INTO cut_off VALUES (?, ?)", sub, Date.now());
    for (const socket of this.ctx.getWebSockets()) if (cutOffNames(this.who(socket)).includes(sub)) hangUp(socket, CLOSE.noAccess, "Your access has ended.");
    this.sql.exec("INSERT OR REPLACE INTO hang_ups VALUES (?, '')", sub);
    await this.ctx.storage.put("space", space);
    await this.alarm();
  }
  /** Tells every document to hang up on them, some at a time. An error makes the alarm run again, from where it was. */
  async alarm(): Promise<void> {
    const next = this.sql.exec<{ sub: string; done_to: string }>("SELECT * FROM hang_ups LIMIT 1").toArray()[0];
    if (!next) return;
    await this.ctx.storage.setAlarm(Date.now() + 1000);
    const space = (await this.ctx.storage.get<string>("space"))!;
    const names = this.sql.exec<{ name: string }>("SELECT name FROM docs WHERE name > ? ORDER BY name LIMIT 200", next.done_to).toArray().map((r) => r.name);
    await Promise.all(names.map((name) => this.env.ARTIFACTS.getByName(objectName(space, name)).hangUp(next.sub)));
    if (names.length) this.sql.exec("UPDATE hang_ups SET done_to = ? WHERE sub = ?", names.at(-1)!, next.sub);
    else this.sql.exec("DELETE FROM hang_ups WHERE sub = ? AND done_to = ?", next.sub, next.done_to);
  }
  /** For each name, the moment before which its passes don't count. */
  cutOffs(subs: string[]): (number | null)[] {
    return subs.map((sub) => (this.ready ? this.sql.exec<{ before: number }>("SELECT before FROM cut_off WHERE sub = ?", sub).toArray()[0]?.before ?? null : null));
  }

  async fetch(request: Request): Promise<Response> {
    const caller = JSON.parse(request.headers.get("x-artifact-caller")!) as Caller;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(caller);
    server.send(JSON.stringify({ t: "list", me: caller.actor.name, left: caller.until - Date.now(), create: mayCreate(caller), docs: this.list(caller) }));
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(): void { /* there is nothing to ask */ }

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
