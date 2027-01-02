// One artifact's storage: the current nodes of main and of every draft, and the log of all commands.
import { ownOf } from "./access";
import { callHash, ChainCheck, linkHash } from "./core/chain";
import type { Link } from "./core/chain";
import { apply, contentOf, emptyDoc } from "./core/ops";
import { sum } from "./core/patch";
import { EditError, MAIN } from "./core/types";
import type { Actor, Command, Content, Doc, Node, Op } from "./core/types";
import { headBefore, links } from "./links";
import { ARTIFACT_STEPS, isEmpty, takeSteps } from "./schema-steps";

/** A deleted node. Kept so a block that is cut in one edit and pasted in the next gets its ID back. */
export type Grave = Content & { id: string; version: number; created: number };

/** Main or a draft, as it is now. */
export interface Line {
  name: string;
  doc: Doc;
  graves: Map<string, Grave>;
  /** The command after which a draft left main. 0 for main. */
  forked: number;
  /** Who made the draft, by ID. */
  by: string;
  /** Set once a draft has been merged. It can still be read, not changed. */
  merged: number | null;
}

/** A command without what can be large: for lists. */
export type Brief = Omit<Command, "request" | "read" | "ops" | "draft" | "id" | "parents" | "hash">;
export interface Draft { name: string; forked: number; by: string; by_id: string; merged: number | null; deleted: number | null; deleted_by: string | null }
export interface StoredImage { type: string; bytes: Uint8Array }

const COLUMNS = `seq, draft, id, who, name, acting_for "for", kind, ts, tool, summary, detail`;
const SNAPSHOT_EVERY = 100;
const ROW_MAX = 1_900_000; // bytes. A row holds at most 2 MB
const IMAGE_PART = 1_000_000;

const encoder = new TextEncoder();
const bytes = (...texts: string[]) => texts.reduce((n, text) => n + encoder.encode(text).length, 0);

/** A call as it is stored. Of a long one only a checksum: what it did is in the operations, and this is for telling whether it came before. */
export const kept = (request: unknown): string => {
  const text = JSON.stringify(request);
  return text.length < 100_000 ? text : JSON.stringify({ long: `${text.length}:${sum(text)}` });
};

export class Store {
  seq = 0;
  /** Every ID this artifact has ever used, in any draft, so none is issued twice. */
  readonly issued = new Set<string>();
  private lines = new Map<string, Line>();
  private lastTs = 0;

  private readonly sql: SqlStorage;
  /** False until something is created. Then there are no tables either. */
  private ready = false;

  constructor(private readonly storage: DurableObjectStorage) {
    this.sql = storage.sql;
    if (isEmpty(this.sql)) return;
    this.open();
  }

  /** Makes the tables, or brings them up to date. */
  open(): void {
    if (this.ready) return;
    takeSteps(this.storage, ARTIFACT_STEPS);
    this.ready = true;
    this.load();
  }

  /** Drops everything held in memory. Needed after a rollback, because storage went back and memory didn't. */
  load(): void {
    this.lines.clear();
    this.issued.clear();
    if (this.ready && isEmpty(this.sql)) this.ready = false; // what made the tables was rolled back
    if (!this.ready) { this.seq = 0; return; }
    const last = this.sql.exec<{ seq: number | null; ts: number | null }>("SELECT max(seq) seq, max(ts) ts FROM commands").one();
    this.seq = Math.max(last.seq ?? 0, Number(this.get("seq") ?? 0));
    this.lastTs = last.ts ?? 0;
    for (const { id } of this.sql.exec<{ id: string }>("SELECT DISTINCT id FROM nodes")) this.issued.add(id);
  }

  get(key: string): string | null { return !this.ready ? null : this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]?.value ?? null; }
  set(key: string, value: string | null): void {
    if (value === null) this.sql.exec("DELETE FROM meta WHERE key = ?", key);
    else this.sql.exec("INSERT OR REPLACE INTO meta VALUES (?, ?)", key, value);
  }

  prefixed(prefix: string): [key: string, value: string][] {
    return this.sql.exec<{ key: string; value: string }>("SELECT key, value FROM meta WHERE substr(key, 1, ?) = ?", prefix.length, prefix).toArray().map((r) => [r.key, r.value]);
  }

  line(name: string): Line {
    const known = this.lines.get(name);
    if (known) return known;
    const row = name === MAIN ? { forked: 0, by: "", merged: null }
      : this.sql.exec<{ forked: number; by: string; merged: number | null }>("SELECT forked, by_id by, merged FROM drafts WHERE name = ? AND deleted IS NULL", name).toArray()[0];
    if (!row) throw new EditError("no_such_artifact", `there is no draft called "${name}". Drafts: ${this.drafts().map((d) => d.name).join(", ") || "none"}.`);

    const line: Line = { name, ...row, doc: emptyDoc(), graves: new Map() };
    const rows = this.sql.exec("SELECT * FROM nodes WHERE draft = ? ORDER BY ord", name).toArray() as unknown as
      (Omit<Node, "props" | "children"> & { props: string; deleted: number })[];
    for (const { id, parent, kind, props, version, created, deleted } of rows) {
      const content = { id, kind, props: JSON.parse(props), version, created };
      if (deleted) line.graves.set(id, content);
      else line.doc.nodes.set(id, { ...content, parent, children: [] });
    }
    for (const { id, parent, deleted } of rows) {
      if (deleted) continue;
      if (parent === null) line.doc.root = id;
      else line.doc.nodes.get(parent)!.children.push(id);
    }
    this.lines.set(name, line);
    return line;
  }

  drafts(): Draft[] { return this.sql.exec("SELECT * FROM drafts WHERE deleted IS NULL ORDER BY forked").toArray() as never; }
  deletedDrafts(): Draft[] { return this.sql.exec("SELECT * FROM drafts WHERE deleted IS NOT NULL ORDER BY deleted DESC").toArray() as never; }

  /** A draft starts as a copy of main's nodes. Its log starts empty, and `at` finds the base again. */
  fork(name: string, by: Actor): Line {
    this.sql.exec("INSERT INTO drafts (name, forked, by, by_id) VALUES (?, ?, ?, ?)", name, this.seq, by.name, by.id);
    this.sql.exec(`INSERT INTO nodes SELECT ?, id, parent, ord, kind, props, version, created, deleted FROM nodes WHERE draft = ?`, name, MAIN);
    this.snapshot(name, this.line(MAIN).doc, this.seq);
    return this.line(name);
  }
  /** Hides a draft, or brings it back. by: whoever deleted it. */
  markDraft(name: string, deleted: number | null, by: string | null = null): void {
    this.sql.exec("UPDATE drafts SET deleted = ?, deleted_by = ? WHERE name = ?", deleted, by, name);
    this.lines.delete(name);
  }
  /** Removes a draft and its log for good. Its IDs stay taken as long as the object is awake, and are random anyway. */
  dropDraft(name: string): void {
    this.set("seq", String(this.seq)); // so that no number is given out twice
    for (const table of ["nodes", "commands", "snapshots", "agents"]) this.sql.exec(`DELETE FROM ${table} WHERE draft = ?`, name);
    this.sql.exec("DELETE FROM drafts WHERE name = ?", name);
    this.lines.delete(name);
  }

  close(line: Line): void {
    line.merged = this.seq;
    this.sql.exec("UPDATE drafts SET merged = ? WHERE name = ?", this.seq, line.name);
  }

  /** The hash of a line's last change. For a draft without any of its own, that of the change where it left main. */
  head(draft: string): string | null { return headBefore(this.sql, draft); }

  /** merged: the draft whose changes come in with this one. */
  commit(line: Line, given: Omit<Command, "seq" | "ts" | "draft" | "parents" | "hash">, merged?: Line): Command {
    const seq = ++this.seq;
    this.lastTs = Math.max(this.lastTs, Date.now());
    // Half a character, such as from a text that was cut, would be stored as something else than what is hashed.
    const [id, who, name, person, summary] = [given.id, given.who, given.name, given.for, given.summary].map((t) => t?.toWellFormed() ?? null) as [string, string, string, string | null, string];
    const command = { ...given, id, who, name, for: person, summary, seq, ts: this.lastTs, draft: line.name };
    const [request, read, ops] = [kept(command.request), JSON.stringify(command.read), JSON.stringify(command.ops)];
    const parents = [this.head(line.name), merged && this.head(merged.name)].filter((hash) => typeof hash === "string");
    const full: Command = { ...command, parents, hash: linkHash({ ...command, parents, call: callHash(request, read, command.detail) }) };
    if (bytes(request, read, ops, command.summary, command.detail) > ROW_MAX) throw new EditError("too_big", "this is too much for one change. Do it in smaller parts.");
    this.sql.exec("INSERT INTO commands (seq, draft, id, who, name, acting_for, kind, ts, tool, request, read, ops, summary, detail, parents, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      seq, line.name, command.id, command.who, command.name, command.for, command.kind, full.ts, command.tool, request, read, ops, command.summary, command.detail, JSON.stringify(parents), full.hash);

    const before = line.doc;
    const next = apply(before, command.ops, seq);
    for (const node of next.nodes.values()) {
      if (node.version !== seq) continue;
      this.sql.exec(`INSERT INTO nodes (draft, id, parent, ord, kind, props, version, created) VALUES (?,?,?,0,?,?,?,?)
        ON CONFLICT (draft, id) DO UPDATE SET parent = excluded.parent, kind = excluded.kind, props = excluded.props,
          version = excluded.version, created = excluded.created, deleted = 0`,
        line.name, node.id, node.parent, node.kind, JSON.stringify(node.props), node.version, node.created);
      line.graves.delete(node.id);
      this.issued.add(node.id);
    }
    // Order is stored on the children, so only the ones whose position shifted are written.
    for (const node of next.nodes.values()) {
      const old = before.nodes.get(node.id)?.children;
      if (node.children === old) continue;
      node.children.forEach((id, i) => { if (old?.[i] !== id) this.sql.exec("UPDATE nodes SET ord = ? WHERE draft = ? AND id = ?", i, line.name, id); });
    }
    for (const op of command.ops) {
      if (op.op !== "delete" || next.nodes.has(op.id)) continue;
      const node = before.nodes.get(op.id);
      if (!node) continue;
      this.sql.exec("UPDATE nodes SET deleted = 1, version = ? WHERE draft = ? AND id = ?", seq, line.name, op.id);
      line.graves.set(op.id, { id: op.id, ...contentOf(node), version: seq, created: node.created });
    }
    line.doc = next;
    if (seq % SNAPSHOT_EVERY === 0) this.snapshot(line.name, next, seq);
    return full;
  }

  byId(id: string): Command | null {
    const row = this.sql.exec(`SELECT *, acting_for "for" FROM commands WHERE id = ?`, id).toArray()[0];
    return row ? { ...row, request: JSON.parse(row.request as string), read: JSON.parse(row.read as string), ops: JSON.parse(row.ops as string), parents: JSON.parse(row.parents as string) } as unknown as Command : null;
  }
  /** Commands one at a time, because each can hold a large script twice. Without the call as it was made: see requests. */
  *each(draft: string, after = 0, upTo = Number.MAX_SAFE_INTEGER): Generator<Omit<Command, "request" | "read">> {
    for (let from = after; ;) {
      const row = this.sql.exec(`SELECT ${COLUMNS}, ops FROM commands WHERE draft = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT 1`, draft, from, upTo).toArray()[0];
      if (!row) return;
      yield { ...row, ops: JSON.parse(row.ops as string) } as never;
      from = row.seq as number;
    }
  }
  *backwards(draft: string, most: number): Generator<Omit<Command, "request" | "read">> {
    for (const { seq } of this.recent(draft, most).reverse()) yield* this.each(draft, seq - 1, seq);
  }
  log(draft: string, after = 0, upTo?: number) { return [...this.each(draft, after, upTo)]; }
  /** The changes of one draft, or of main and every draft that isn't deleted, with their hashes and what those are made of. One at a time. */
  *links(after = 0, draft?: string): Generator<Link> {
    if (draft !== undefined) { yield* links(this.sql, after, draft); return; }
    const gone = new Set(this.deletedDrafts().map((d) => d.name));
    for (const link of links(this.sql, after)) if (!gone.has(link.draft)) yield link;
  }
  /** The calls of one tool, without those that were taken back. */
  requests(draft: string, tool: string): unknown[] { return this.sql.exec<{ request: string }>(`SELECT request FROM commands WHERE draft = ? AND tool = ? AND NOT EXISTS
    (SELECT 1 FROM commands later WHERE later.draft = commands.draft AND json_extract(later.detail, '$.undone') = commands.seq) ORDER BY seq`, draft, tool).toArray().map((r) => JSON.parse(r.request)); }
  /** The last changes, or the last ones before a given one. In order. */
  recent(draft: string, count: number, before = Number.MAX_SAFE_INTEGER): Brief[] {
    return this.sql.exec(`SELECT ${COLUMNS} FROM commands WHERE draft = ? AND seq < ? ORDER BY seq DESC LIMIT ?`, draft, before, count).toArray().reverse() as unknown as Brief[];
  }

  // ---- Images. Kept under a fingerprint of what is in them, so the same picture twice is stored once. ----
  // They stay as long as the document does, because an earlier version or a draft may show them.
  hasImage(id: string): boolean { return this.sql.exec("SELECT 1 FROM images WHERE id = ?", id).toArray().length > 0; }
  imageBytes(): number { return this.sql.exec<{ n: number | null }>("SELECT sum(bytes) n FROM images").one().n ?? 0; }
  putImage(id: string, { type, bytes }: StoredImage, by: string): void {
    this.sql.exec("INSERT INTO images VALUES (?, ?, ?, ?, ?)", id, type, bytes.length, by, Date.now());
    for (let n = 0; n * IMAGE_PART < bytes.length; n++) this.sql.exec("INSERT INTO image_parts VALUES (?, ?, ?)", id, n, bytes.slice(n * IMAGE_PART, (n + 1) * IMAGE_PART));
  }
  image(id: string): StoredImage | null {
    const row = this.sql.exec<{ type: string; bytes: number }>("SELECT type, bytes FROM images WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    const bytes = new Uint8Array(row.bytes);
    let at = 0;
    for (const { data } of this.sql.exec<{ data: ArrayBuffer }>("SELECT data FROM image_parts WHERE id = ? ORDER BY n", id)) { bytes.set(new Uint8Array(data), at); at += data.byteLength; }
    return { type: row.type, bytes };
  }

  /** What somebody changed on a line, the last first, and which of those changes they have taken back. Without what was changed. */
  by(who: string, draft: string): { seq: number; tool: string; undone: number | null }[] {
    return this.sql.exec(`SELECT seq, tool, json_extract(detail, '$.undone') undone FROM commands WHERE draft = ? AND ${OWN} ORDER BY seq DESC`, draft, ...ownArguments(who)).toArray() as never;
  }
  /** Everybody who has changed anything here, by ID, the one who did so last at the end. With the name they had then. */
  authors(): { who: string; name: string; for: string | null }[] { return this.sql.exec(`SELECT who, name, acting_for "for", max(seq) last FROM commands GROUP BY who ORDER BY last`).toArray() as never; }
  /** Whether anybody else has changed a draft. Bringing it up to a new version of its type doesn't count. */
  others(draft: string, who: string): boolean { return this.sql.exec(`SELECT 1 FROM commands WHERE draft = ? AND NOT ${OWN} AND tool != 'artifact_upgrade' LIMIT 1`, draft, ...ownArguments(who)).toArray().length > 0; }
  change(draft: string, seq: number): Brief | null { return this.recent(draft, 1, seq + 1).find((c) => c.seq === seq) ?? null; }

  /** A document as it was after a command, from the nearest snapshot and the log. */
  at(draft: string, seq: number): Doc {
    const near = this.sql.exec<{ seq: number; doc: string }>("SELECT seq, doc FROM snapshots WHERE draft = ? AND seq <= ? ORDER BY seq DESC LIMIT 1", draft, seq).toArray()[0];
    const forked = draft === MAIN ? 0 : this.line(draft).forked;
    const start = near ? { seq: near.seq, doc: revive(near.doc) } : { seq: forked, doc: forked ? this.at(MAIN, forked) : emptyDoc() };
    return this.replay(draft, start.doc, start.seq, seq);
  }

  /** Rebuilds a line from the log alone and compares it with what is stored, and every hash with what it stands for. */
  sound(draft: string): boolean {
    const chain = new ChainCheck();
    for (const link of this.links()) chain.add(link);
    if (chain.problem) throw new Error(chain.problem);
    const line = this.line(draft);
    const base = line.forked ? this.replay(MAIN, emptyDoc(), 0, line.forked) : emptyDoc();
    const plain = (doc: Doc) => JSON.stringify([doc.root, [...doc.nodes.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((n) => [n.id, n.parent, n.children, n.kind, Object.entries(n.props).sort(([a], [b]) => (a < b ? -1 : 1)), n.version])]);
    this.lines.delete(draft); // so that it is read back from storage
    const stored = plain(this.line(draft).doc);
    return stored === plain(this.replay(draft, base, line.forked, this.seq)) && stored === plain(this.at(draft, this.seq));
  }

  private replay(draft: string, from: Doc, after: number, upTo: number): Doc {
    let doc = from;
    for (const command of this.each(draft, after, upTo)) doc = apply(doc, command.ops, command.seq);
    return doc;
  }

  private snapshot(draft: string, doc: Doc, seq: number): void {
    const text = JSON.stringify({ root: doc.root, nodes: [...doc.nodes.values()] });
    if (bytes(text) < ROW_MAX) this.sql.exec("INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)", draft, seq, text);
  }
}

/** Whose own a change is, as in isOwn. No ID begins with a space, so that finds nothing. */
const OWN = "(who = ? OR substr(who, 1, length(?)) = ?)";
const ownArguments = (who: string): string[] => { const { id, runs } = ownOf(who); return [id, runs ?? " ", runs ?? " "]; };

function revive(text: string): Doc {
  const { root, nodes } = JSON.parse(text) as { root: string; nodes: Node[] };
  return { root, nodes: new Map(nodes.map((n) => [n.id, n])) };
}
