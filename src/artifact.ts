// One artifact: a Durable Object that holds the document, its drafts and its log, and puts every change in order.
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { atLeast, byChat, changeAccess, cutOffNames, firstAccess, isCutOff, isOwn, mayCreate, NAME, personOf, roleIn } from "./access";
import type { Access, AccessChange, Caller, Role } from "./access";
import { finder } from "./core/find";
import { merge } from "./core/merge";
import type { Answers, Conflict, Merge } from "./core/merge";
import { diff, Edit, emptyDoc } from "./core/ops";
import { diffLines, jsonLines, sum } from "./core/patch";
import { element, nodeProblem } from "./core/schema";
import { cutText, isWithin, line as lineText, parse, parseText, render, subtree, validText } from "./core/text";
import { build, translate } from "./core/translate";
import { EditError, MAIN } from "./core/types";
import type { Actor, Command, Doc, Node, Op, Place, ToolResult } from "./core/types";
import { blend } from "./core/words";
import { DAY, KEEP_DAYS } from "./deleted";
import { sha256 } from "./core/chain";
import type { Link } from "./core/chain";
import type { ArtifactsEnv } from "./env";
import { folderPath } from "./folders";
import { IMAGE_REF, imageType, MAX_IMAGE, MAX_IMAGES } from "./images";
import type { Listed } from "./index-object";
import { CLOSE, hangUp, Live } from "./live";
import type { ClientMessage } from "./live";
import { kept, Store } from "./store";
import type { Brief, Line, StoredImage } from "./store";
import { versionOf } from "./contract";
import type { Command as TypeCommand, Data, DocType, OnShow } from "./contract";
import { readInput } from "./core/input";
import { builtIn, upgraded } from "./registry";
import type { Types } from "./registry";
import { said, saidGone } from "./said";
import { NOBODY, SharingLog } from "./sharing";
import type { Shared, Shift } from "./sharing";

/**
 * What one agent has read, kept here so that no harness has to track or send versions.
 *
 * Only a read, a grep or the agent's own edit counts. Notes and refusals show current text too, but
 * agents write several calls in one turn, so the next call may have been written before its author
 * saw them. For those nodes the proof is in the edit itself: see checkRead.
 */
interface View {
  /** Last command this agent has been told about. */
  cursor: number;
  /** The log position at its last whole read. 0 means never. */
  whole: number;
  /** Nodes read since then: ID to version. */
  seen: Record<string, number>;
}

export const answersInput = z.record(z.string(), z.union([z.enum(["main", "draft"]), z.object({ value: z.string() })]));
export interface Replacement { old_string: string; new_string: string; replace_all?: boolean }
/** head: the hash of main's last change. */
export interface Info extends Listed { role: Role; seq: number; head: string; access: Access | null }
/** Who a document is shared with and how that came about, for whoever manages it. name: what people call them, if this document knows. */
export interface Sharing {
  everyone: Role | null; members: { who: string; role: Role; name: string | null }[];
  /** What the list has to hold for whoever asks to be on it: themselves first, then their groups. */
  you: string[];
  /** Others who have been here. */
  known: { who: string; name: string }[];
  /** The newest first. mark: whose it is, as the viewer is told in the history. */
  log: (Omit<Shared, "changes"> & { mark: string; changes: (Shift & { name: string | null })[] })[];
  more: boolean;
}
/** What a viewer shows. The data of an app comes as text with a line per record, so that both can travel as line patches. */
interface Shown { view: string; data: string | null }
/** What a type's own viewer gets of main as it is, and as it would be with a draft merged into it. */
interface Compared { before: string; data: string }

const SHOW_MAX = 4000;
const HOW = "If you still want the change, read it again first, or use the whole current text as old_string.";
const NOWHERE = "there is no artifact with this name, or you have no access to it. artifact_list shows what there is.";
const MAX_NODES = 20_000, MAX_TEXT = 1_400_000, MAX_REQUEST = 1_500_000, MAX_TITLE = 200;
/** Where a cursor is in a text, for as long as it takes to put changes together. No font has this letter, and none is stored. */
const CURSOR = "\uE000";
const KEPT = "Someone changed the same words while you were typing. Yours were kept, theirs are in the history.";
const HISTORY = 200;
/** How much of the log of sharing comes at once, and how many people are offered who have been here. */
const SHARED_AT_ONCE = 50, KNOWN_MAX = 200;
/** How much of the log goes into one answer when all of it is asked for. */
const LOG_PART = 5_000_000;
/** How many changes of theirs that are no longer there somebody can step over with one undo. */
const UNDO_REACH = 20;
const EARLIER = "An earlier change of yours can still be taken back: pick it in the history.";
/** What the log calls the change that brings a document up to a new version of its type. */
const UPGRADE = "artifact_upgrade";

export class Artifact extends DurableObject<ArtifactsEnv> {
  private store: Store;
  private readonly live: Live;
  /** What the viewers of each draft were last sent. Lost when the object sleeps, and then a viewer finds out by the checksum. */
  private shown = new Map<string, Shown>();
  /** The same for the viewers that compare a draft with main: see comparison. */
  private compared = new Map<string, Compared>();

  constructor(ctx: DurableObjectState, env: ArtifactsEnv) {
    super(ctx, env);
    this.store = new Store(ctx.storage);
    this.live = new Live(ctx, (id) => this.mark(id));
    if (this.store.get("type")) this.upgrade();
    if (this.store.get("unlisted")) ctx.waitUntil(this.report());
  }

  // ---- Access. Every method below starts with enter, or with call and change, which do. ---------------

  private get access(): Access { return JSON.parse(this.store.get("access") ?? '{"everyone":null,"members":{}}'); }

  /** What this caller may do here. Null when there is nothing here for them. */
  private role(caller: Caller): Role | null {
    const name = this.store.get("name");
    // The Worker finds this object by the caller's space, so the second test can't fail. It would be the worst mistake to make, so it stays.
    if (!this.store.get("type") || name === null || this.store.get("wiping") || this.store.get("space") !== caller.space || caller.until <= Date.now() || this.live.hasEnded(caller)) return null;
    return roleIn(caller, name, this.access);
  }

  private enter(caller: Caller, needs: Role): Role {
    const role = this.role(caller);
    if (role === null) throw new EditError("no_such_artifact", NOWHERE);
    const deleted = this.store.get("deleted");
    if (deleted) throw new EditError("no_such_artifact", `this artifact was deleted by ${this.store.get("deleted_by")} on ${day(Number(deleted))}. ${atLeast(role, "manage") ? "artifact_restore" : "Somebody who manages it"} can bring it back until ${day(Number(deleted) + KEEP_DAYS * DAY)}.`);
    if (!atLeast(role, needs)) throw new EditError("not_allowed", needs === "manage" ? "only somebody who manages this document may do that" : "you may read this document, but not change it");
    return role;
  }

  // ---- The type, which is code, and the document, which may be older than the code -------------------

  /** The types this server knows. artifactWith makes a class that knows others. */
  protected get types(): Types { return builtIn; }

  private get type(): DocType {
    const name = this.store.get("type");
    if (!name) throw new EditError("no_such_artifact", NOWHERE);
    const type = this.types.get(name);
    if (!type) throw new EditError("no_such_type", `this document has the type "${name}", which this server doesn't know at the moment. Nothing is lost: it opens again as soon as the type is back.`);
    return type;
  }

  /** Main and drafts that couldn't be brought up to the present version of the type, and why. Nothing in them has changed. */
  private stuck = new Map<string, string>();
  private line(draft: string): Line {
    const why = this.stuck.get(draft);
    if (why) throw new EditError("type_failed", why);
    return this.store.line(draft);
  }

  /** Which version of the type a draft was in from which change on, and the last change that belongs to the step itself. In order. */
  private versions(draft: string): [seq: number, version: number, done?: number][] { return JSON.parse(this.store.get(`versions:${draft}`) ?? "[[0,1]]"); }
  private versionAt(draft: string, seq: number): number { return this.versions(draft).findLast(([from]) => from <= seq)?.[1] ?? 1; }

  /**
   * Brings the document and its drafts up to the present version of their type. A type changes only with the server's
   * code, and then every object starts anew, so it is enough to look when this one starts.
   */
  private upgrade(): void {
    const type = this.types.get(this.store.get("type")!);
    if (!type) return;
    for (const draft of [MAIN, ...this.store.drafts().map((d) => d.name)]) this.upgradeLine(type, draft);
  }
  private upgradeLine(type: DocType, draft: string): void {
    const [from, to] = [this.versions(draft).at(-1)![1], versionOf(type)];
    this.stuck.delete(draft);
    if (from === to) return;
    if (from > to) { this.stuck.set(draft, `this document was last opened with version ${from} of the type "${type.name}", and this server has version ${to}. It opens again with the newer one.`); return; }
    const done = this.guarded(() => {
      const line = this.store.line(draft);
      const edit = upgraded(type, line.doc, from);
      const problem = this.problem(type, edit.doc, [], edit.doc.nodes.keys());
      if (problem) throw new EditError("schema", problem);
      // Usually one change. A large document takes several, because each has to fit into a row.
      const first = this.store.seq + 1;
      for (const ops of portions(edit.ops)) this.store.commit(line, { id: crypto.randomUUID(), who: "server", name: "Server", for: null, kind: "app", tool: UPGRADE, request: { from, to }, read: {}, ops,
        summary: `Brought up to version ${to} of the type "${type.name}".`, ...detail(UPGRADE, ops, { version: to }) });
      this.store.set(`versions:${draft}`, JSON.stringify([...this.versions(draft), [Math.min(first, this.store.seq), to, this.store.seq]]));
      if (draft === MAIN) this.unlisted();
      return "";
    });
    if (!done.ok) this.stuck.set(draft, `this document could not be brought from version ${from} to version ${to} of the type "${type.name}": ${done.text} Nothing in it was changed.`);
  }
  /** A document as it once was, in the present version of its type. */
  private at(draft: string, seq: number): Doc {
    // Halfway through a step it was neither one thing nor the other, so that shows as it was after the step.
    const during = this.versions(draft).find(([from, _version, done = from]) => from <= seq && seq < done);
    return this.present(this.store.at(draft, during?.[2] ?? seq), this.versionAt(draft, seq));
  }
  private present(doc: Doc, version: number): Doc { return version === versionOf(this.type) ? doc : upgraded(this.type, doc, version).doc; }

  // ---- Tools for agents ---------------------------------------------------------------------------

  async create(caller: Caller, name: string, typeName: string, title: string, content?: string, commandId: string = crypto.randomUUID(), share?: AccessChange, folder?: string): Promise<ToolResult> {
    const who = caller.actor;
    const request = { type: typeName, title, content, share, folder };
    const result = this.guarded(() => {
      if (this.role(caller)) {
        const again = this.repeated(commandId, who, request);
        if (again) return again;
        if (this.store.get("deleted")) try { this.enter(caller, "view"); } catch (e) { throw e instanceof EditError ? new EditError("exists", `this name is taken: ${e.message}`) : e; }
      }
      if (this.store.get("type")) throw new EditError("exists", "this name is taken. Pick another one.");
      if (!mayCreate(caller, name)) throw new EditError("not_allowed", "your pass doesn't let you make new documents");
      const type = this.types.get(typeName);
      if (!type) throw new EditError("no_such_type", `there is no type "${typeName}" in the document's own class (types: ${this.types.names.join(", ")}). If the server was given that type, its Worker has to export a class made from the Artifact that serveArtifacts returned: export class Artifact extends documents.Artifact {}`);
      if ((content?.length ?? 0) > MAX_REQUEST) throw new EditError("too_big", "this is too much for one call. Create it with a part, then add the rest.");
      this.store.open();
      const edit = new Edit(emptyDoc(), () => this.newId());
      if (type.build) {
        if (content) throw new EditError("bad_input", `a ${typeName} starts empty. Create it without content, then fill it${this.own(type) && ` with ${this.own(type)}`}.`);
        type.build(edit, title);
      } else {
        for (const op of build(parse(type.schema, content ?? type.start!(title)), () => this.newId())) edit.run(op);
        const root = edit.node(edit.doc.root)!;
        // Where the title is an attribute of the outermost element, content may leave it out.
        if (!type.title(edit.doc) && element(type.schema, root.kind)?.attribute?.("title", title) === null) edit.set(root.id, "title", title);
      }
      if (!type.build) type.follow?.(emptyDoc(), edit);
      this.validate(type, edit);
      for (const [key, value] of Object.entries({ type: typeName, name, space: caller.space, access: JSON.stringify(firstAccess(caller)) })) this.store.set(key, value);
      if (versionOf(type) > 1) this.store.set(`versions:${MAIN}`, JSON.stringify([[0, versionOf(type)]]));
      if (share) this.setAccess(caller, share);
      this.sharingLog.note("create", who, NOBODY, this.access);
      if (folder) this.store.set("folder", folderPath(folder) || null);
      const line = this.store.line(MAIN);
      const command = this.store.commit(line, { id: commandId, ...signature(who), tool: "artifact_create", request, read: {}, ops: edit.ops, summary: "Created.", ...detail("artifact_create", edit.ops) });
      if (who.kind === "agent") {
        this.saveView(who.id, MAIN, { cursor: command.seq, whole: command.seq, seen: {} });
        this.live.active(who, MAIN, "artifact_create");
      }
      this.live.wake();
      this.unlisted();
      return `Created. This is what it holds now:\n${this.text(type, line.doc, line.doc.root)}`;
    });
    if (result.ok) await this.report();
    return result;
  }

  read(caller: Caller, draft: string, node?: string): ToolResult {
    return this.call(caller, draft, "artifact_read", "view", (type, line, view) => {
      const { doc } = line;
      const id = node === undefined ? doc.root : this.find(line, node).id;
      if (id === doc.root) { view.whole = this.store.seq; view.seen = {}; }
      else for (const each of subtree(doc, id)) view.seen[each] = doc.nodes.get(each)!.version;
      const aside = [
        line.merged && `This draft was merged and can't be changed any more.`,
        !atLeast(this.role(caller), "edit") && "You may read this document, but not change it.",
        id === doc.root && this.health(type, line),
        id === doc.root && this.live.others(draft, caller.actor.id),
      ].filter(Boolean).join("\n");
      return { ok: true, code: "ok", text: this.text(type, doc, id), note: aside || null };
    });
  }

  /** How it does in a browser, as far as anybody has seen: whether an app runs, whether a slide's text fits. */
  private health(type: DocType, { name, doc }: Line): string | null {
    const seen = this.live.problem(name);
    if (!type.data) return seen?.text && seen.seq >= Math.max(...[...doc.nodes.values()].map((n) => n.version)) ? `In somebody's browser: ${JSON.stringify(seen.text)}` : null;
    const code = Math.max(0, ...[...doc.nodes.values()].filter((n) => element(type.schema, n.kind)?.text === "raw").map((n) => n.version));
    if (!seen || seen.seq < code) return "Nobody has had it open in a browser since its code last changed, so nobody knows whether it runs.";
    return seen.text ? `In a browser, its script reported: ${JSON.stringify(seen.text)}` : "It has been open in a browser since its code last changed, and its scripts reported no errors.";
  }

  grep(caller: Caller, draft: string, pattern: string, node?: string): ToolResult {
    return this.call(caller, draft, "artifact_grep", "view", (type, line, view) => {
      const { doc } = line;
      const matches = finder(pattern);
      const found: string[] = [];
      for (const id of subtree(doc, node === undefined ? doc.root : this.find(line, node).id)) {
        const each = doc.nodes.get(id)!;
        if (element(type.schema, each.kind)?.text === "raw") {
          // Code: only the matching lines, which doesn't count as having read it.
          each.props["#text"]!.split("\n").forEach((l, i) => { if (matches(l)) found.push(`${each.kind} ${id}, line ${i + 1}: ${l.trim()}`); });
          continue;
        }
        const text = !type.read ? lineText(type.schema, each) : (type.searched?.includes(each.kind) ?? !element(type.schema, each.kind)?.children) ? type.read(doc, id) : "";
        if (!text || !matches(text)) continue;
        found.push(text);
        view.seen[id] = each.version;
      }
      return found.join("\n") || "No matches.";
    });
  }

  edit(caller: Caller, draft: string, edits: Replacement[], commandId?: string): ToolResult {
    return this.change(caller, draft, "artifact_edit", { edits }, commandId, (type, line, view, edit) => {
      if (type.read) throw new EditError("wrong_tool", `a ${type.name} is changed with ${this.own(type)}, not as text`);
      const { doc } = line;
      const text = edits.reduce((t, each, i) => this.replace(t, each, i, edits.length, type, line, view, caller.actor), render(type.schema, doc));
      const { ops, remarks, expected } = translate(doc, (id) => line.graves.has(id), parse(type.schema, text), () => this.newId());
      ops.forEach((op) => edit.run(op));
      if (render(type.schema, edit.doc) !== render(type.schema, expected)) throw new Error("translation bug: the operations don't produce the requested document");
      const quoted = (node: Node) => edits.some((e) => e.old_string.includes(node.props["#text"] || lineText(type.schema, node)));
      return { remarks, quoted };
    });
  }

  move(caller: Caller, draft: string, id: string, to: { after?: string; before?: string; into?: string }, commandId?: string): ToolResult {
    return this.change(caller, draft, "artifact_move", { id, ...to }, commandId, (_type, line, _view, edit) => {
      const node = this.find(line, id).id;
      const { doc } = line;
      const targets = [to.after, to.before, to.into].filter((t) => t !== undefined);
      if (targets.length !== 1) throw new EditError("bad_input", "say where with exactly one of after, before or into");
      const target = this.find(line, targets[0]!).id;
      if (isWithin(doc, target, node)) throw new EditError("bad_input", `${target} is inside ${node}, so ${node} can't go there`);
      let place: Place;
      if (to.into !== undefined) place = { parent: target, after: doc.nodes.get(target)!.children.filter((c) => c !== node).at(-1) ?? null };
      else {
        const parent = doc.nodes.get(target)!.parent;
        if (parent === null) throw new EditError("bad_input", "nothing can go next to the outermost element. Use into.");
        const siblings = doc.nodes.get(parent)!.children.filter((c) => c !== node);
        place = { parent, after: to.after !== undefined ? target : siblings[siblings.indexOf(target) - 1] ?? null };
      }
      edit.move(node, place);
      return {};
    });
  }

  /** One of the commands of this artifact's type, by the name of its tool. */
  typeTool(caller: Caller, draft: string, tool: string, input: unknown, commandId?: string): ToolResult {
    return this.change(caller, draft, tool, input, commandId, (type, _line, _view, edit) => {
      const found = this.types.command(tool);
      if (!found || found.type.name !== type.name) throw new EditError("wrong_tool", `this is a ${type.name}. Change it with ${[!type.read && "artifact_edit", this.own(type)].filter(Boolean).join(" or ")}.`);
      return this.obey(found.command, caller, edit, input);
    });
  }
  /** One of the questions that this artifact's type answers, by the name of its tool. */
  ask(caller: Caller, draft: string, tool: string, input: unknown): ToolResult {
    return this.call(caller, draft, tool, "view", (type, line, view) => {
      const found = this.types.query(tool);
      if (!found || found.type.name !== type.name) throw new EditError("wrong_tool", `this is a ${type.name}, and ${tool} is for another type. Read it with artifact_read.`);
      const answer = found.query.run(line.doc, readInput(found.query.input, input ?? {}));
      if (typeof answer === "string") return answer;
      for (const id of answer.read ?? []) { const node = line.doc.nodes.get(id); if (node) view.seen[id] = node.version; }
      return answer.text;
    });
  }
  private obey(command: TypeCommand, caller: Caller, edit: Edit, input: unknown): { remarks: string[] } {
    return { remarks: command.run(edit, readInput(command.input, input ?? {}), this.contextOf(caller)) ?? [] };
  }
  private contextOf = (caller: Caller) => ({ by: caller.actor, issued: (id: string) => this.store.issued.has(id) });
  /** The tools that only this type has, in words. */
  private own = (type: DocType): string => this.types.commands.filter((c) => c.type.name === type.name).map((c) => c.tool).join(" or ");

  /** Returns as soon as somebody else changes the document, or when the time is up. */
  async wait(caller: Caller, draft: string, seconds: number, finished = false): Promise<ToolResult> {
    const who = caller.actor;
    const end = Math.min(Date.now() + seconds * 1000, caller.until);
    const from = this.store.seq; // for an agent that has never been here, only what happens from now on is news
    for (;;) {
      if (this.live.hasEnded(caller)) return { ok: false, code: "not_allowed", text: "Your access has ended.", note: null };
      if (this.role(caller) && !this.store.get("deleted")) this.live.active(who, draft, "artifact_wait", finished);
      const done = this.guarded(() => {
        if (!this.role(caller) && Date.now() < end) return ""; // somebody may be about to create it, or to give access
        this.enter(caller, "view");
        const line = this.line(draft);
        const view = this.view(who.id, draft, from);
        const news = this.store.log(draft, view.cursor).filter((c) => c.who !== who.id);
        const allDone = finished && this.live.allDone(draft, who.id);
        const over = allDone || Date.now() >= end;
        if (!news.length && !over) return "";
        view.cursor = this.store.seq;
        this.saveView(who.id, draft, view);
        const said = news.map((c) => `- ${signed(c)}: ${brief(line.doc, c.ops)}`);
        return [news.length ? `Changes by others:\n${said.join("\n")}\nRead the parts you depend on before you act on them.` : allDone ? "Everybody else here has finished their part too." : `Nobody else changed it in ${seconds} seconds.`,
          line.merged && "This draft has been merged.", this.live.others(draft, who.id)].filter(Boolean).join("\n");
      });
      if (done.text || !done.ok) return done;
      await this.live.changed(end - Date.now());
    }
  }

  /** The last changes, with the numbers that restore takes. */
  history(caller: Caller, draft: string, before?: number): ToolResult {
    return this.call(caller, draft, "artifact_history", "view", (_type, line) => {
      const list = this.store.recent(line.name, 50, before);
      const more = list.length > 0 && this.store.recent(line.name, 1, list[0]!.seq).length > 0;
      return [...list.reverse().map((c) => `${c.seq}  ${new Date(c.ts).toISOString().slice(0, 16).replace("T", " ")}  ${signed(c)}${c.kind === "agent" || c.tool === UPGRADE ? "" : c.kind === "app" ? " (through the app)" : " (a person)"}: ${deed(c)}`),
        more && `There are earlier ones. Ask with before: ${list.at(-1)!.seq}.`].filter(Boolean).join("\n") || "Nothing has changed since this draft was made.";
    });
  }

  fork(caller: Caller, draft: string, commandId: string = crypto.randomUUID()): ToolResult {
    const who = caller.actor;
    const result = this.guarded(() => {
      this.enter(caller, "edit");
      if (!NAME.test(draft) || draft === MAIN) throw new EditError("bad_input", "use lower case letters, digits and hyphens for the draft's name");
      if ([...this.store.drafts(), ...this.store.deletedDrafts()].some((d) => d.name === draft)) {
        if (this.store.get(`fork:${commandId}`) === draft) return "Already done.";
        throw new EditError("exists", `there is already a draft called "${draft}", or there was one lately`);
      }
      this.line(MAIN);
      this.store.fork(draft, { ...who, id: caller.subjects[0]! });
      const version = this.versions(MAIN).at(-1)![1];
      if (version > 1) this.store.set(`versions:${draft}`, JSON.stringify([[this.store.seq, version]]));
      this.store.set(`fork:${commandId}`, draft);
      if (who.kind === "agent") this.saveView(who.id, draft, this.view(who.id, MAIN)); // what it has read of main, it has read of the copy
      this.unlisted();
      return `Made the draft "${draft}". Work on it as ${this.store.get("name")}@${draft}. Nobody sees it in the main document until it is merged.`;
    });
    if (result.ok) this.draftsChanged();
    return result;
  }

  merge(caller: Caller, draft: string, commit: boolean, answers: Answers = {}, commandId: string = crypto.randomUUID()): ToolResult & { merge?: MergeReport } {
    const who = caller.actor;
    let report: MergeReport | undefined;
    const result = this.guarded(() => {
      this.enter(caller, commit ? "edit" : "view");
      const again = this.repeated(commandId, who, { draft, answers });
      if (again) return again;
      const type = this.type;
      if (draft === MAIN) throw new EditError("bad_input", "name the draft to merge, such as plan@shorter");
      const [main, line] = [this.line(MAIN), this.line(draft)];
      if (line.merged) throw new EditError("closed", "this draft has already been merged");
      const base = this.present(this.store.at(MAIN, line.forked), this.versionAt(draft, line.forked));
      const merged = merge(type, base, main.doc, line.doc, answers);
      const problem = merged.conflicts.length ? null : this.problem(type, merged.doc, merged.ops);
      const people = who.kind === "agent" && caller.merge === "agents" ? this.peoplesConflicts(line, Object.keys(answers).length ? merge(type, base, main.doc, line.doc).conflicts : merged.conflicts) : [];
      report = { ...summarise(merged), problem, recheck: this.recheck(type, line, merged.doc), people };
      const since = this.store.log(MAIN, line.forked).flatMap((c) => c.ops);
      const text = `${mergeText(report)}\nIn main since the draft was made: ${since.length ? brief(main.doc, since) : "no changes"}.`;
      if (!commit) return text;
      if (who.kind === "agent" && caller.merge === "none") throw new EditError("not_allowed", `nothing was merged: agents may not merge here. Say that the draft "${draft}" is ready, so that a person can.\n${text}`);
      if (people.length) throw new EditError("not_allowed", `nothing was merged: a person's change is part of ${people.length === 1 ? "a conflict" : `${people.length} conflicts`} (${people.join(", ")}), so a person has to decide. They can do that in the viewer, with Merge on the draft "${draft}". Tell them what the choice is.\n${text}`);
      if (merged.conflicts.length) throw new EditError("conflicts", `nothing was merged.\n${text}`);
      if (problem) throw new EditError("schema", `nothing was merged, because the result would not be valid: ${problem}`);
      // Also when nothing in main changes, such as when every answer was "main": the draft's own changes are part of the history from here on.
      if (merged.ops.length || this.store.recent(draft, 1).length) {
        const before = main.doc;
        const command = this.store.commit(main, { id: commandId, ...signature(who), tool: "artifact_merge", request: { draft, answers }, read: {}, ops: merged.ops, summary: `Merged the draft "${draft}".`, ...detail("artifact_merge", merged.ops, { draft, said: said(type, before, merged.doc, merged.ops) }) }, line);
        this.announce(main, before, command);
      }
      this.store.close(line);
      this.unlisted();
      return `Merged "${draft}" into the main document.\n${text}`;
    });
    if (result.ok && commit) this.draftsChanged();
    return { ...result, ...(report && { merge: report }) };
  }

  /** The conflicts in which a person's change is involved, on either side. An agent must not settle those. */
  private peoplesConflicts(line: Line, conflicts: Conflict[]): string[] {
    if (!conflicts.length) return [];
    const touched = new Set<string>();
    const look = (draft: string, after: number) => {
      for (const c of this.store.log(draft, after)) {
        if (c.tool === UPGRADE) {
          // The server's change is nobody's. But where it replaced something that a person had touched, what it put in holds their words.
          if (c.ops.some((op) => op.op === "delete" && touched.has(op.id))) for (const op of c.ops) if (op.op === "insert") touched.add(op.id);
          continue;
        }
        if (c.kind !== "agent") for (const op of c.ops) touched.add(op.id);
        else if (c.tool === "artifact_merge") look(JSON.parse(c.detail).draft, 0); // an agent may have merged what a person wrote
      }
    };
    look(MAIN, line.forked);
    look(line.name, 0);
    const docs = [this.line(MAIN).doc, line.doc, this.store.at(MAIN, line.forked)];
    return conflicts.filter(({ node }) => docs.some((doc) => doc.nodes.has(node) && subtree(doc, node).some((id) => touched.has(id)))).map((c) => c.key);
  }

  /** Back to how it was after an earlier change. That is a change of its own, so nothing is lost and it can be undone the same way. */
  restoreVersion(caller: Caller, draft: string, at: number, commandId?: string): ToolResult {
    return this.change(caller, draft, "artifact_restore", { version: at }, commandId, (type, line, _view, edit) => {
      const earliest = line.forked || 1;
      if (!Number.isInteger(at) || at < earliest || at > this.store.seq) throw new EditError("bad_input", `there is no version ${at}. artifact_history lists them.`);
      for (const op of diff(line.doc, this.at(draft, at))) edit.run(op);
      type.follow?.(line.doc, edit, true);
      return {};
    });
  }

  /**
   * Takes back the caller's own last change, or an earlier one of theirs. Nothing leaves the history: this is a change
   * too. It merges the document as it was before that change into the present one, so whatever others have done since stays.
   */
  undo(caller: Caller, draft: string, change?: number, commandId?: string): ToolResult {
    const me = caller.actor.id;
    return this.change(caller, draft, "artifact_undo", { change }, commandId, (type, line, _view, edit) => {
      const { seq, merged } = change === undefined ? this.lastOf(type, line, me) : this.ownChange(type, line, me, change);
      const others = merged.conflicts.length ? this.changedSince(line, seq, merged.conflicts.map((c) => c.node), me) : "";
      const parts = caller.actor.kind === "agent" ? ` (${[...new Set(merged.conflicts.map((c) => c.node))].join(", ")})` : ""; // to a person an ID says nothing
      if (!merged.ops.length) throw merged.conflicts.length ? new EditError("conflicts", `nothing was taken back: ${others} changed the same thing since${parts}.${change === undefined ? ` ${EARLIER}` : ""}`)
        : new EditError("no_change", "Nothing to take back: that change is no longer there.");
      const problem = this.problem(type, merged.doc, merged.ops);
      if (problem) throw new EditError("schema", `nothing was taken back, because the document would not be valid without it: ${problem}`);
      for (const op of merged.ops) edit.run(op);
      return { settled: true, detail: { undone: seq }, remarks: [merged.conflicts.length ? `Taken back, except for what ${others} changed since${parts}.` : `Taken back: change ${seq}.`] };
    });
  }
  /** Steps over what is no longer there, such as after somebody went back to an earlier version. Never over something that stands in the way. */
  private lastOf(type: DocType, line: Line, me: string): { seq: number; merged: Merge } {
    const undone = new Set<number>();
    let left = UNDO_REACH;
    for (const { seq, tool, undone: other } of this.store.by(me, line.name)) {
      if (other !== null) { undone.add(other); continue; }
      if (undone.has(seq)) continue;
      if (tool === "artifact_create" || left-- === 0) break;
      const merged = this.without(type, line, me, seq);
      if (merged.ops.length || merged.conflicts.length) return { seq, merged };
    }
    throw new EditError("no_change", left < 0 ? `Nothing to take back: your last ${UNDO_REACH} changes are no longer there. ${EARLIER}` : "You have nothing left to take back here.");
  }
  private ownChange(type: DocType, line: Line, me: string, seq: number): { seq: number; merged: Merge } {
    const change = Number.isInteger(seq) ? this.store.change(line.name, seq) : null;
    if (!change) throw new EditError("bad_input", `there is no change ${seq} here. artifact_history lists them.`);
    if (!isOwn(me, change.who)) throw new EditError("not_allowed", `change ${seq} is ${signed(change)}'s. Undo takes back only your own.`);
    if (entry(change).undone !== undefined) throw new EditError("bad_input", `change ${seq} took something back itself, and that can't be undone. artifact_restore goes back to the version before it.`);
    if (this.store.by(me, line.name).some((c) => c.undone === seq)) throw new EditError("no_change", `Change ${seq} has already been taken back.`);
    return { seq, merged: this.without(type, line, me, seq) };
  }
  /** The present document without one change. */
  private without(type: DocType, line: Line, me: string, seq: number): Merge {
    const { tool, detail } = this.store.change(line.name, seq)!;
    if (tool === "artifact_create") throw new EditError("bad_input", "making a document can't be taken back. artifact_delete deletes it.");
    if (tool === "artifact_merge") {
      // What was merged counts as the merger's own only if nobody else had a part in it.
      const { draft } = JSON.parse(detail) as { draft: string };
      if (this.store.others(draft, me)) throw new EditError("not_allowed", `change ${seq} merged the draft "${draft}", which has changes by others in it, and undo takes back only your own. To go back to before the merge, restore version ${seq - 1}. ${EARLIER}`);
    }
    return merge(type, this.at(line.name, seq), line.doc, this.at(line.name, seq - 1));
  }
  /** Who changed any of these parts after a change, or something inside them. */
  private changedSince(line: Line, seq: number, nodes: string[], me: string): string {
    const docs = [line.doc, this.store.at(line.name, seq), this.store.at(line.name, seq - 1)];
    const parts = new Set(nodes.flatMap((id) => [id, ...docs.flatMap((doc) => (doc.nodes.has(id) ? subtree(doc, id) : []))]));
    const mine = this.store.by(me, line.name), settled = new Set(mine.flatMap((c) => (c.undone === null ? [] : [c.seq, c.undone])));
    const names = new Set<string>();
    for (const c of this.store.each(line.name, seq)) if (!settled.has(c.seq) && c.ops.some((op) => parts.has(op.id) || ("parent" in op && parts.has(op.parent ?? "")))) names.add(isOwn(me, c.who) ? "you" : signed(c));
    const all = [...names];
    return `${all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0] ?? "somebody"} ${all.length > 1 || all[0] === "you" ? "have" : "has"}`;
  }

  // ---- Keeping house --------------------------------------------------------------------------------

  /** Deletes the document, or one draft of it. It stays where it is for 30 days, and nobody but its managers hears of it. */
  async remove(caller: Caller, draft: string): Promise<ToolResult> {
    const result = this.guarded(() => {
      if (draft === MAIN) {
        this.enter(caller, "manage");
        this.store.set("deleted", String(Date.now()));
        this.store.set("deleted_by", signed(caller.actor));
      } else {
        const role = this.enter(caller, "edit");
        const line = this.store.line(draft);
        if (line.merged) throw new EditError("closed", "this draft has been merged, so it is part of the document's history");
        if (line.by !== caller.subjects[0] && !atLeast(role, "manage")) throw new EditError("not_allowed", "only the one who made this draft, or somebody who manages the document, may delete it");
        this.store.markDraft(draft, Date.now(), signed(caller.actor));
      }
      this.unlisted();
      return `Deleted. artifact_restore brings it back until ${day(Date.now() + KEEP_DAYS * DAY)}.`;
    });
    if (!result.ok) return result;
    this.shown.delete(draft);
    this.live.close(draft === MAIN ? null : draft, draft === MAIN ? "This document was deleted." : "This draft was deleted.");
    this.live.wake();
    if (draft !== MAIN) this.draftsChanged();
    await Promise.all([this.report(), this.plan()]);
    return result;
  }

  /** Brings back what was deleted. */
  async bringBack(caller: Caller, draft: string): Promise<ToolResult> {
    const result = this.guarded(() => {
      const role = this.role(caller);
      if (role === null) throw new EditError("no_such_artifact", NOWHERE);
      if (draft === MAIN) {
        if (!this.store.get("deleted")) throw new EditError("no_change", "It isn't deleted. To go back to an earlier version, give its number. artifact_history lists them.");
        if (!atLeast(role, "manage")) throw new EditError("not_allowed", "only somebody who manages this document may do that");
        this.store.set("deleted", null);
        this.store.set("deleted_by", null);
      } else {
        this.enter(caller, "edit");
        const gone = this.store.deletedDrafts().find((d) => d.name === draft);
        if (!gone) throw new EditError(this.store.drafts().some((d) => d.name === draft) ? "no_change" : "no_such_artifact", `there is no deleted draft called "${draft}"`);
        if (gone.by_id !== caller.subjects[0] && !atLeast(role, "manage")) throw new EditError("not_allowed", "only the one who made this draft, or somebody who manages the document, may bring it back");
        this.store.markDraft(draft, null);
        const type = this.types.get(this.store.get("type")!);
        if (type) this.upgradeLine(type, draft); // it wasn't there when the others took their steps
      }
      this.unlisted();
      return "It is back.";
    });
    if (result.ok) { if (draft !== MAIN) this.draftsChanged(); await Promise.all([this.report(), this.plan()]); }
    return result;
  }

  /** Removes everything: the document, its history and its images. There is no way back. Never for agents. */
  async destroy(caller: Caller): Promise<ToolResult> {
    const result = this.guarded(() => {
      const role = this.role(caller);
      if (role === null) throw new EditError("no_such_artifact", NOWHERE);
      if (!atLeast(role, "manage") || caller.actor.kind === "agent") throw new EditError("not_allowed", "only a person who manages this document may do that");
      return "Gone for good.";
    });
    if (result.ok) await this.wipe();
    return result;
  }
  /** From the first line on, nobody gets in any more. If it is interrupted, the alarm takes it up again. */
  private async wipe(): Promise<void> {
    this.store.set("wiping", "1");
    await this.ctx.storage.setAlarm(Date.now() + 30_000);
    this.live.close(null, "This document was deleted.");
    this.live.wake();
    await this.reporting; // or an older report would put it back in the list
    await this.env.ARTIFACT_INDEX.getByName(this.store.get("space")!).forget(this.store.get("name")!);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.store = new Store(this.ctx.storage);
    this.shown.clear();
    this.compared.clear();
    this.stuck.clear();
  }

  /** Who may open this document. Only for people who manage it, and for agents whose pass says "manage". */
  async share(caller: Caller, change: AccessChange): Promise<ToolResult & { access?: Access }> {
    let access: Access | undefined, less = false, changed = false;
    const result = this.guarded(() => {
      const had = this.access, now = access = this.setAccess(caller, change);
      changed = this.sharingLog.note("share", caller.actor, had, now);
      // Who is in a group, only the passes say. So whenever somebody is taken off, the addresses of pictures end for all. One for sending a picture asks for itself.
      less = !!had.everyone && !now.everyone || Object.keys(had.members).some((name) => !Object.hasOwn(now.members, name));
      if (less) this.dropKeys();
      this.unlisted();
      return "Shared.";
    });
    if (!result.ok) return result;
    this.live.recheck((each) => this.role(each));
    if (changed) this.live.tellManagers({ t: "sharing" });
    if (less) this.showAgain();
    this.live.wake();
    await this.report();
    return { ...result, access };
  }

  private setAccess(caller: Caller, change: AccessChange): Access {
    this.enter(caller, "manage");
    const access = changeAccess(this.access, change);
    if (Object.keys(access.members).length > 1000) throw new EditError("too_big", "a document can be shared with at most 1000 names. Use a group.");
    if (!caller.system && access.everyone !== "manage" && !Object.values(access.members).includes("manage")) throw new EditError("bad_input", "somebody has to manage this document. Nothing was changed.");
    this.store.set("access", JSON.stringify(access));
    return access;
  }

  private readonly sharingLog = new SharingLog(this.ctx.storage.kv);
  /**
   * Who it is shared with, and the log of that, some at a time. It holds names and IDs of people who may not know of each
   * other, so it is only for those who manage the document: they decide who is on the list. Everybody else doesn't even
   * hear that there is more to know.
   */
  sharing(caller: Caller, before?: number): Sharing | { refused: ToolResult } {
    let found: Sharing | undefined;
    const refused = this.guarded(() => {
      this.enter(caller, "manage");
      const { everyone, members } = this.access, names = this.namesHere(), nameOf = (who: string) => names.get(who) ?? null;
      const log = this.sharingLog.last(SHARED_AT_ONCE + 1, before);
      found = {
        everyone, members: Object.entries(members).map(([who, role]) => ({ who, role, name: nameOf(who) })),
        you: caller.system ? [] : caller.subjects,
        known: [...names].filter(([who]) => !Object.hasOwn(members, who) && !caller.subjects.includes(who)).slice(0, KNOWN_MAX).map(([who, name]) => ({ who, name })),
        log: log.slice(0, SHARED_AT_ONCE).map((entry) => ({ ...entry, mark: entry.by && this.mark(entry.by), changes: entry.changes.map((shift) => ({ ...shift, name: nameOf(shift.who) })) })),
        more: log.length > SHARED_AT_ONCE,
      };
      return "";
    });
    return found ?? { refused };
  }
  /** What people who have changed this document, shared it or have it open are called, by their name on a list of access. The latest name counts. */
  private namesHere(): Map<string, string> {
    const names = new Map<string, string>();
    const add = (id: string, name: string, person: string | null | undefined) => {
      const [kind, who] = id.split("/");
      if (kind === "user" && who && name) names.set(`user:${who}`, name); else if (kind === "agent" && who && person && !names.has(`user:${who}`)) names.set(`user:${who}`, person);
    };
    for (const { who, name, for: person } of this.store.authors()) add(who, name, person);
    for (const { by, name, for: person } of this.sharingLog.last(KNOWN_MAX).reverse()) add(by, name, person);
    for (const { id, name, for: person } of this.live.present()) add(id, name, person);
    return names;
  }

  /** Puts the document into a folder, "" for the top level. That is the same place for everybody, so it takes "edit". Nothing in the document changes. */
  async place(caller: Caller, folder: string): Promise<ToolResult> {
    const result = this.guarded(() => {
      this.enter(caller, "edit");
      const path = folderPath(folder);
      if (path === this.folder) throw new EditError("no_change", path ? `It is already in ${JSON.stringify(path)}.` : "It is already at the top level.");
      this.store.set("folder", path || null);
      this.unlisted();
      return path ? `It is in ${JSON.stringify(path)} now. Its name is still ${this.store.get("name")}.` : `It is at the top level now. Its name is still ${this.store.get("name")}.`;
    });
    if (!result.ok) return result;
    this.live.tell(null, () => ({ t: "place", folder: this.folder }));
    await this.report();
    return result;
  }
  private get folder(): string { return this.store.get("folder") ?? ""; }

  /** Somebody's access to everything has ended. What they have open closes, and the addresses they got here stop working, for which nobody needs a pass. */
  hangUp(sub: string, before = Date.now()): void {
    this.live.hangUp(sub, before);
    if (!this.store.get("type")) return;
    for (const [ticket, kept] of this.store.prefixed("ticket:")) if (isCutOff(JSON.parse(kept).caller, sub, before)) this.store.set(ticket, null);
    const keys = this.store.prefixed("key:"), holders = this.store.prefixed("had:");
    // A key from before it was kept who has it, may be anybody's.
    if (!holders.some(([, names]) => JSON.parse(names).includes(sub)) && keys.length === holders.length) return;
    this.dropKeys();
    this.showAgain();
  }
  /** The addresses of pictures, as everybody has them, stop working. */
  private dropKeys(): void { for (const [name] of [...this.store.prefixed("key:"), ...this.store.prefixed("had:")]) this.store.set(name, null); }
  /** Whoever is still here gets new ones, in all that they have on show. */
  private showAgain(): void {
    if (this.store.imageBytes()) for (const socket of this.live.sockets(null)) {
      const { caller, draft, role } = this.live.who(socket);
      try { socket.send(JSON.stringify(this.hello(caller, draft, role))); } catch (e) { if (!(e instanceof EditError)) throw e; hangUp(socket, CLOSE.gone, e.message); }
    }
  }

  info(caller: Caller): Info | null {
    const role = this.role(caller);
    if (role === null || (this.store.get("deleted") && !atLeast(role, "manage"))) return null;
    return { ...this.entry(), role, seq: this.store.seq, head: this.store.head(MAIN)!, access: atLeast(role, "manage") ? this.access : null };
  }

  // ---- Images ---------------------------------------------------------------------------------------

  async addImage(caller: Caller, bytes: Uint8Array): Promise<ToolResult> {
    const type = imageType(bytes);
    const print = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
    const id = [...print.subarray(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return this.guarded(() => {
      this.enter(caller, "edit");
      if (!type) throw new EditError("bad_input", "only PNG, JPEG, GIF, WebP and AVIF pictures can be stored");
      if (bytes.length > MAX_IMAGE) throw new EditError("too_big", `a picture may be ${MAX_IMAGE / 1_000_000} MB at most`);
      if (!this.store.hasImage(id)) {
        if (this.store.imageBytes() + bytes.length > MAX_IMAGES) throw new EditError("too_big", `this document's pictures would come to more than ${MAX_IMAGES / 1_000_000} MB`);
        this.store.putImage(id, { type, bytes }, caller.actor.id);
      }
      return `Stored as image:${id}. Use that as the address, such as <img src="image:${id}" alt="...">.`;
    });
  }

  /** An address that takes one picture without a pass, for agents that have a shell. Good for ten minutes. */
  uploadTicket(caller: Caller): ToolResult & { ticket?: string } {
    const ticket = random(18);
    const result = this.guarded(() => {
      this.enter(caller, "edit");
      for (const [key, value] of this.store.prefixed("ticket:")) if (JSON.parse(value).until < Date.now()) this.store.set(key, null);
      this.store.set(`ticket:${ticket}`, JSON.stringify({ caller, until: Math.min(Date.now() + 600_000, caller.until) }));
      return "ok";
    });
    return result.ok ? { ...result, ticket } : result;
  }
  expects(ticket: string): boolean { return this.store.get(`ticket:${ticket}`) !== null; }
  async upload(ticket: string, bytes: Uint8Array): Promise<ToolResult> {
    const kept = this.store.get(`ticket:${ticket}`);
    const { caller, until } = kept ? JSON.parse(kept) as { caller: Caller; until: number } : { caller: null, until: 0 };
    if (!caller || until < Date.now()) return { ok: false, code: "not_allowed", text: "This upload address has been used or has run out. Ask for a new one.", note: null };
    const result = await this.addImage(caller, bytes);
    if (result.ok) this.store.set(`ticket:${ticket}`, null);
    return result;
  }

  /** A picture, for whoever has its address. */
  image(id: string, key: string): StoredImage | null {
    const today = Math.floor(Date.now() / DAY);
    if (!key || this.store.get("deleted") || ![today, today - 1].some((d) => this.store.get(`key:${d}`) === key)) return null;
    return this.store.image(id);
  }
  /**
   * The browser loads pictures by itself, from inside a frame that has no pass. So the address of a picture carries a
   * key of its own, which only somebody who can open the document gets to see, and which works until the end of tomorrow.
   * Who got it is kept beside it, so that it ends when one of them is cut off. `caller` is somebody who connects. Whoever
   * is connected already hears of a new day's key with the next change.
   */
  private imageKey(caller?: Caller): string {
    const today = Math.floor(Date.now() / DAY);
    let key = this.store.get(`key:${today}`);
    const had = this.store.get(`had:${today}`), names = new Set<string>(JSON.parse(had ?? "[]")), get = (c: Caller) => cutOffNames(c).forEach((name) => names.add(name));
    if (!key) {
      for (const [name] of [...this.store.prefixed("key:"), ...this.store.prefixed("had:")]) if (Number(name.slice(4)) < today - 1) this.store.set(name, null);
      this.store.set(`key:${today}`, key = random(16));
      this.live.sockets(null).forEach((socket) => get(this.live.who(socket).caller));
    } else if (had === null) return key; // from before this was kept
    if (caller) get(caller);
    const now = JSON.stringify([...names]);
    if (now !== had) this.store.set(`had:${today}`, now);
    return key;
  }

  // ---- People, in the viewer ----------------------------------------------------------------------

  /** A viewer connects. The Worker has checked the pass and says who it is. */
  async fetch(request: Request): Promise<Response> {
    const caller = JSON.parse(request.headers.get("x-artifact-caller")!) as Caller;
    const draft = new URL(request.url).searchParams.get("draft") || MAIN;
    const role = this.role(caller);
    const open = role !== null && !this.store.get("deleted") && (draft === MAIN || this.store.drafts().some((d) => d.name === draft));
    let hello: string | null = null, why = "There is no such document, or you have no access to it.";
    if (open) try { hello = JSON.stringify(this.hello(caller, draft, role)); } catch (e) { if (!(e instanceof EditError)) throw e; why = e.message[0]!.toUpperCase() + e.message.slice(1); }
    if (role === null || hello === null) {
      // A refused handshake tells a browser nothing, so accept it and hang up with a reason.
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      hangUp(server, CLOSE.gone, why);
      return new Response(null, { status: 101, webSocket: client });
    }
    const { client, server } = this.live.connect(caller, draft, role);
    server.send(hello);
    this.live.presence();
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): void {
    const { caller, draft } = this.live.who(socket);
    const role = this.role(caller);
    if (role === null || this.store.get("deleted")) { hangUp(socket, caller.until <= Date.now() ? CLOSE.expired : CLOSE.noAccess, "You no longer have access to this document."); return; }
    let message: ClientMessage;
    try { message = JSON.parse(String(raw)); } catch { return; }
    if (!message || typeof message !== "object") return;
    const send = (m: object) => socket.send(JSON.stringify(m));
    const answer = (result: ToolResult & { merge?: MergeReport }) => send({ t: "done", command: message.command, ok: result.ok, text: result.text, note: result.note, merge: result.merge });
    const bad = (text: string) => answer({ ok: false, code: "bad_input", text, note: null });
    if (typeof message.command !== "string" || message.command.length > 100 || String(raw).length > 200_000) return bad("not a message I understand");
    if (!this.live.allow(socket)) return bad("too many changes at once");
    const { command } = message;
    const agent = caller.actor.kind === "agent";
    if (agent && ["edit", "split", "drop", "picture", "title", "begin"].includes(message.t)) return bad("agents change documents with the artifact_ tools. Here you can only listen");
    if (message.t === "edit" && typeof message.id === "string" && typeof message.value === "string") {
      answer(this.typed(caller, draft, message.id, message.value, typeof message.base === "string" ? message.base : null, command));
    } else if (message.t === "split" && [message.id, message.value, message.rest, message.next].every((each) => typeof each === "string")) {
      answer(this.split(caller, draft, message as { id: string; value: string; rest: string; next: string; base?: unknown }, command));
    } else if (message.t === "drop" && typeof message.id === "string") {
      answer(this.drop(caller, draft, message.id, typeof message.base === "string" ? message.base : null, command));
    } else if (message.t === "title" && typeof message.text === "string") {
      answer(this.retitle(caller, draft, message.text, command));
    } else if (message.t === "begin") {
      answer(this.begin(caller, draft, command));
    } else if (message.t === "command" && typeof message.name === "string") {
      answer(this.fromView(caller, draft, message.name, message.input, command));
    } else if (message.t === "problem" && typeof message.text === "string") {
      // Agents get to read this, so it isn't taken from people who may only look.
      if (atLeast(role, "edit")) this.live.setProblem(draft, this.store.seq, message.text);
    } else if (message.t === "picture" && typeof message.image === "string") {
      answer(this.addPicture(caller, draft, message.image, typeof message.id === "string" ? message.id : null, typeof message.text === "string" ? message.text.slice(0, 200) : "", command));
    } else if (message.t === "sync") {
      try { send(this.hello(caller, draft, role)); } catch (e) { if (!(e instanceof EditError)) throw e; hangUp(socket, CLOSE.gone, e.message); }
    } else if (message.t === "history" && Number.isInteger(message.at)) {
      send({ t: "history", ...this.entries(draft, message.at) });
    } else if (message.t === "version" && Number.isInteger(message.at)) {
      try {
        const old = this.version(draft, message.at!);
        if (old) send({ t: "version", at: message.at, ...old }); else bad("there is no such version");
      } catch (e) { if (!(e instanceof EditError)) throw e; bad(e.message); }
    } else if (message.t === "compare" && typeof message.on === "boolean") {
      const first = message.on ? this.comparison(draft, true) : null;
      if (message.on && !first) return bad("there is nothing to compare here");
      this.live.compare(socket, message.on);
      if (first) send(first);
    } else if (message.t === "restore" && Number.isInteger(message.at)) {
      answer(this.restoreVersion(caller, draft, message.at!, command));
    } else if (message.t === "undo" && (message.at === undefined || Number.isInteger(message.at))) {
      answer(this.undo(caller, draft, message.at, command));
    } else if (message.t === "fork" && typeof message.draft === "string") {
      if (!this.live.mayDraft(caller)) return bad("You have made very many drafts of this in a short time. Try again in a minute.");
      answer(this.fork(caller, message.draft, command));
    } else if (message.t === "merge") {
      const answers = answersInput.optional().safeParse(message.answers);
      if (!answers.success) return bad("not answers I understand");
      answer(this.merge(caller, draft, message.commit === true, answers.data ?? {}, command));
    } else if (message.t === "delete") {
      this.ctx.waitUntil(this.remove(caller, draft).then((result) => { if (!result.ok) answer(result); })); // when it worked, everybody here is disconnected
    } else bad("not a message I understand");
  }

  webSocketClose(socket: WebSocket): void { this.live.presence(socket); }
  webSocketError(socket: WebSocket): void { this.live.presence(socket); }

  /**
   * A command from inside the frame: somebody clicked on it, or the document's own script asked. The frame is hostile
   * ground, so this goes only as far as the type allows for any reader's click, and never past the reader's own access.
   */
  private fromView(caller: Caller, draft: string, name: string, input: unknown, commandId: string): ToolResult {
    const known = this.types.get(this.store.get("type") ?? "");
    const scripted = known?.data !== undefined;
    // What a script did in somebody's name is not what they did. The log keeps the two apart.
    const by = scripted && caller.actor.kind !== "agent" ? { ...caller, actor: { ...caller.actor, kind: "app" as const } } : caller;
    return this.change(by, draft, scripted ? "app" : `artifact_${known?.name}_${name}`, input ?? {}, commandId, (type, _line, _view, edit) => {
      const command = Object.hasOwn(type.commands ?? {}, name) ? type.commands![name]! : null;
      if (!command?.inView) throw new EditError("wrong_tool", "this can't be done from inside the document");
      return this.obey(command, by, edit, input);
    });
  }

  /** A person typed into one element. No read check: they can see the screen. Their words blend with changes made since they began. */
  private typed(caller: Caller, draft: string, id: string, value: string, base: string | null, commandId: string): ToolResult {
    return this.change(caller, draft, "typed", { id, value, base }, commandId, (type, line, _view, edit) => {
      if (type.data) throw new EditError("wrong_tool", "an app changes only its records from in here");
      if (type.edit) { const said = type.edit(edit, id, value, { ...this.contextOf(caller), base }); return Array.isArray(said) ? { remarks: said } : {}; }
      const node = this.find(line, id);
      const next = parseText(type.schema, node, value);
      const now = node.props["#text"] ?? "";
      let before = now;
      if (base !== null) try { before = parseText(type.schema, node, base); } catch { /* then there is nothing to compare with */ }
      const mixed = validText(type.schema, node, blend(before, now, next));
      edit.set(node.id, "#text", mixed ?? next);
      return { remarks: mixed === null ? [KEPT] : [] };
    });
  }

  /**
   * A person pressed Enter in a text: it ends at the cursor, and what was behind that begins the next part. The page has made that part
   * already, so that nobody waits for it before they type on, and says by which ID. Words from others blend in first, as when typing.
   */
  private split(caller: Caller, draft: string, { id, value, rest, next, base }: { id: string; value: string; rest: string; next: string; base?: unknown }, commandId: string): ToolResult {
    return this.change(caller, draft, "split", { id, value, rest, next, base }, commandId, (type, line, _view, edit) => {
      const node = this.find(line, id), kind = type.enter && Object.hasOwn(type.enter, node.kind) ? type.enter[node.kind]! : null;
      if (kind === null || node.parent === null) throw new EditError("wrong_tool", "Enter begins nothing new here");
      if (!/^[a-z2-9]{10}$/.test(next) || this.store.issued.has(next)) throw new EditError("bad_input", "not an ID for something new");
      const now = node.props["#text"] ?? "", text = (raw: string) => parseText(type.schema, node, raw);
      let before = now;
      if (typeof base === "string") try { before = text(base); } catch { /* then there is nothing to compare with */ }
      const mix = (mine: string) => validText(type.schema, node, blend(before, now, text(mine)));
      const [head, tail] = [value, rest].map((half) => text(half.replaceAll(CURSOR, ""))) as [string, string];
      const halves = ((): [string, string] | null => {
        // Between words the cursor goes along as a letter of its own.
        const marked = head && tail && mix(value.replaceAll(CURSOR, "") + CURSOR + rest.replaceAll(CURSOR, ""));
        if (marked) return cutText(marked.replace(CURSOR, ""), marked.indexOf(CURSOR));
        // It is at an end, or somebody changed what is right beside it. Then it is next to the half that is still as it was.
        const all = mix(value.replaceAll(CURSOR, "") + rest.replaceAll(CURSOR, ""));
        return all === null ? null : !tail ? [all, ""] : !head ? ["", all] : all.startsWith(head) ? cutText(all, head.length) : all.endsWith(tail) ? cutText(all, all.length - tail.length) : null;
      })();
      edit.set(id, "#text", text((halves ?? [head, tail])[0]));
      edit.insert({ parent: node.parent, after: id }, kind, { "#text": text((halves ?? [head, tail])[1]) }, next);
      return { remarks: halves ? [] : [KEPT] };
    });
  }
  /** A person takes out a part that Enter begins, with Backspace, when nothing is in it. */
  private drop(caller: Caller, draft: string, id: string, base: string | null, commandId: string): ToolResult {
    return this.change(caller, draft, "drop", { id, base }, commandId, (type, line, _view, edit) => {
      const node = this.find(line, id), now = node.props["#text"];
      if (!Object.values(type.enter ?? {}).includes(node.kind)) throw new EditError("wrong_tool", "this can't be taken out that way");
      // What they have emptied may still be on its way.
      if (now && now !== validText(type.schema, node, base)) throw new EditError("stale", "Somebody has just written something there, so it stays.");
      edit.remove(id);
      return {};
    });
  }

  /** A person gives it another title. */
  private retitle(caller: Caller, draft: string, text: string, commandId: string): ToolResult {
    return this.change(caller, draft, "title", { text }, commandId, (type, _line, _view, edit) => {
      const title = text.replace(/\s+/g, " ").trim();
      if (!title) throw new EditError("bad_input", "a title needs at least one letter");
      if (!retitled(type, edit, title)) throw new EditError("wrong_tool", "the title of this document comes from what is in it. Change it there.");
      return {};
    });
  }
  /** A person begins an empty document with what its type brings for that. */
  private begin(caller: Caller, draft: string, commandId: string): ToolResult {
    return this.change(caller, draft, "begin", {}, commandId, (type, { doc }, _view, edit) => {
      if (!type.starter) throw new EditError("wrong_tool", "documents of this type are begun by typing");
      if (!isBlank(doc)) throw new EditError("no_change", "Somebody has begun it already.");
      type.starter.fill(edit);
      return {};
    });
  }

  /** A person adds a stored picture: after the block they were last in, or at the end. */
  private addPicture(caller: Caller, draft: string, image: string, id: string | null, alt: string, commandId: string): ToolResult {
    return this.change(caller, draft, "picture", { image, id, alt }, commandId, (type, { doc }, _view, edit) => {
      const takes = (node: string | null) => node !== null && element(type.schema, doc.nodes.get(node)!.kind)?.children?.includes("img");
      let after = id !== null && doc.nodes.has(id) ? id : null;
      while (after !== null && !takes(doc.nodes.get(after)!.parent)) after = doc.nodes.get(after)!.parent;
      const last = [doc.root, ...doc.nodes.get(doc.root)!.children].filter(takes).at(-1);
      if (!after && !last) throw new EditError("wrong_tool", "pictures can't be added here this way");
      edit.insert(after ? { parent: doc.nodes.get(after)!.parent, after } : edit.last(takes(doc.root) ? doc.root : last!), "img", { src: image, alt });
      return {};
    });
  }

  // ---- For the HTTP interface ----------------------------------------------------------------------

  /** The document as it is stored: its markup, what a browser shows, or an app's records. Null when there is none for this caller, and why when it can't be shown. */
  content(caller: Caller, draft: string, at?: number): { type: string; title: string; seq: number; markup: string; html: string; css: string; data: Data | null } | { refused: ToolResult } | null {
    try {
      this.enter(caller, "view");
      const { type } = this;
      const doc = at === undefined ? this.line(draft).doc : this.versionDoc(draft, at);
      return doc && { type: type.name, title: type.title(doc), seq: at ?? this.store.seq, markup: render(type.schema, doc), html: type.view(doc), css: type.css ?? "", data: type.data?.(doc) ?? null };
    } catch (e) {
      if (!(e instanceof EditError)) throw e;
      return e.code === "no_such_type" || e.code === "type_failed" ? { refused: { ok: false, code: e.code, text: e.message, note: null } } : null;
    }
  }
  /**
   * Every change with its operations and hashes. Enough to follow a document from outside, to rebuild it, or to check
   * that nobody has rewritten it. Null when there is none for this caller. all: with those of every draft, as many as
   * fit in one answer. Ask again after the last one, until there are none.
   */
  log(caller: Caller, draft: string, after = 0, all = false): Link[] | null {
    try {
      this.enter(caller, "view");
      const { name } = this.store.line(draft);
      const changes: Link[] = [];
      let size = 0;
      for (const link of this.store.links(after, all ? undefined : name)) {
        changes.push(link);
        if (all && (size += JSON.stringify(link.ops).length) > LOG_PART) break;
      }
      return changes;
    } catch (e) {
      if (e instanceof EditError) return null;
      throw e;
    }
  }
  sound(draft: string): boolean { return this.store.sound(draft); }

  // ---- Inside a call --------------------------------------------------------------------------------

  /** Runs something that may be refused, all or nothing. */
  private guarded(run: () => string | ToolResult): ToolResult {
    try {
      return this.ctx.storage.transactionSync(() => {
        const result = run();
        return typeof result === "string" ? { ok: true, code: "ok", text: result, note: null } : result;
      });
    } catch (e) {
      this.store.load(); // storage rolled back, so memory has to as well
      if (e instanceof EditError) return { ok: false, code: e.code, text: e.message, note: null };
      throw e;
    }
  }

  /** Runs a tool, adds the note about others' changes, and stores what the agent now knows. */
  private call(caller: Caller, draft: string, tool: string, needs: Role, run: (type: DocType, line: Line, view: View) => string | ToolResult): ToolResult {
    const who = caller.actor;
    const isAgent = who.kind === "agent";
    let noted: { view: View; note: string | null } | null = null;
    const result = this.guarded(() => {
      this.enter(caller, needs);
      const { type } = this;
      const line = this.line(draft);
      const view = this.view(who.id, draft);
      const news = isAgent ? this.newsFor(who.id, line, view) : new Map();
      noted = { view: structuredClone(view), note: this.writeNote(news, line, false) };
      const done = run(type, line, view);
      // A read that shows the changes itself only has to say who made them.
      if (tool === "artifact_read" || tool === "artifact_grep") noted.note = this.writeNote(news, line, [...news.keys()].every((id) => this.knows(line, view, id)));
      if (isAgent) this.saveView(who.id, draft, { ...view, cursor: this.store.seq });
      return typeof done === "string" ? { ok: true, code: "ok" as const, text: done, note: null } : done;
    });
    const { view, note } = (noted ?? { view: null, note: null }) as { view: View | null; note: string | null };
    result.note = [note, result.note].filter(Boolean).join("\n") || null;
    // A refused call rolls back, but the agent has still been told about the others' changes.
    if (!result.ok && isAgent && view) this.saveView(who.id, draft, { ...view, cursor: this.store.seq });
    if (isAgent && noted) this.live.active(who, draft, tool);
    return result;
  }

  /** The only way a document changes: collect operations, check them, store them as one command. */
  private change(caller: Caller, draft: string, tool: string, request: unknown, commandId: string = crypto.randomUUID(),
    run: (type: DocType, line: Line, view: View, edit: Edit) => { remarks?: string[]; quoted?: (node: Node) => boolean;
      /** Others' work is safe already, so an agent doesn't have to have read what this touches. */ settled?: boolean; detail?: { undone: number } }): ToolResult {
    const who = caller.actor;
    return this.call(caller, draft, tool, "edit", (type, line, view) => {
      const again = this.repeated(commandId, who, request);
      if (again) return again;
      if (line.merged) throw new EditError("closed", "this draft has been merged, so it can't be changed any more");
      if (JSON.stringify(request).length > MAX_REQUEST) throw new EditError("too_big", "this is too much for one change. Do it in smaller parts.");
      const edit = new Edit(line.doc, () => this.newId());
      const { remarks = [], quoted, settled = false, detail: more } = run(type, line, view, edit);
      if (edit.ops.length === 0) throw new EditError("no_change", "Nothing to do: the document is already like that.");
      const read = who.kind === "agent" && !settled ? this.checkRead(type, line, view, edit, quoted) : {};
      const aside = type.follow?.(line.doc, edit) ?? [];
      this.validate(type, edit);
      const known = edit.ops.filter((op) => edit.mustRead(op.id) && (!settled || this.knows(line, view, op.id)));
      const summary = [describe(type, edit.doc, edit.ops), ...aside, ...remarks].join("\n");
      const before = line.doc;
      const command = this.store.commit(line, { id: commandId, ...signature(who), tool, request, read, ops: edit.ops, summary,
        ...detail(tool, edit.ops, { ...(more ?? (tool === "artifact_restore" ? request as { version: number } : {})), said: said(type, before, edit.doc, edit.ops) }) });
      for (const op of known) view.seen[op.id] = command.seq;
      this.announce(line, before, command);
      return summary;
    });
  }

  /** A command ID that was used before means the client sent the call twice. The first answer still holds. */
  private repeated(commandId: string, who: Actor, request: unknown): ToolResult | null {
    const earlier = this.store.byId(commandId);
    if (!earlier) return null;
    if (earlier.who !== who.id || JSON.stringify(earlier.request) !== kept(request)) {
      throw new EditError("command_reused", `command ${commandId} was already used for a different change`);
    }
    return { ok: true, code: "replayed", text: earlier.summary, note: null };
  }

  private validate(type: DocType, edit: Edit): void {
    const problem = this.problem(type, edit.doc, edit.ops);
    if (problem) throw new EditError("schema", problem);
  }

  /** also: nodes to look at besides the ones that changed. */
  private problem(type: DocType, doc: Doc, ops: Op[], also: Iterable<string> = []): string | null {
    const check = new Set([...ops.map((op) => op.id), ...also]);
    for (const op of ops) if (op.op === "set" && op.prop === "#kind") doc.nodes.get(op.id)?.children.forEach((c) => check.add(c));
    for (const id of check) {
      const node = doc.nodes.get(id);
      const problem = node && nodeProblem(type.schema, doc, node);
      if (problem) return problem;
    }
    // What was there before is in order, so only what changed can be too big or name a picture that isn't here.
    if (doc.nodes.size > MAX_NODES) return `a document can hold at most ${MAX_NODES} parts`;
    let size = 0;
    for (const { props } of doc.nodes.values()) for (const key in props) size += props[key]!.length;
    if (size > MAX_TEXT) return `a document can hold at most ${MAX_TEXT / 1_000_000} MB of text`;
    if (type.title(doc).length > MAX_TITLE) return `the title is longer than ${MAX_TITLE} characters`;
    for (const id of check) {
      const node = doc.nodes.get(id);
      const text = node?.props["#text"];
      if (text !== undefined && element(type.schema, node!.kind)?.text === "inline") try { parseText(type.schema, node!, text); } catch (e) { return (e as Error).message; }
    }
    for (const id of check) for (const value of Object.values(doc.nodes.get(id)?.props ?? {})) for (const [ref, image] of value.matchAll(IMAGE_REF)) {
      if (!this.store.hasImage(image!)) return `there is no picture ${ref} in this document. Store it with artifact_image first.`;
    }
    try { return type.check?.(doc) ?? null; } catch (e) {
      if (e instanceof EditError && e.code !== "type_failed") return e.message;
      throw e;
    }
  }

  private replace(text: string, edit: Replacement, index: number, total: number, type: DocType, line: Line, view: View, who: Actor): string {
    const { old_string, new_string, replace_all } = edit;
    const where = total > 1 ? ` (edit ${index + 1} of ${total}, none were applied)` : "";
    const count = old_string === "" ? 0 : text.split(old_string).length - 1;
    if (count === 0) throw this.explainMiss(old_string, where, type, line, view, who);
    if (count > 1 && !replace_all) {
      throw new EditError("ambiguous", `old_string occurs ${count} times${where}. Include the element's id to pick one, or set replace_all.`);
    }
    return text.split(old_string).join(new_string);
  }

  /** old_string isn't in the document. Works out whether someone else changed it, or it was never right. */
  private explainMiss(old: string, where: string, type: DocType, line: Line, view: View, who: Actor): EditError {
    const { doc, graves } = line;
    const ids = [...new Set([...old.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!))];
    const known = ids.filter((id) => doc.nodes.has(id) || graves.has(id));
    const changed = known.filter((id) => !this.knows(line, view, id));
    // Without an ID to go by, look for the text in what others have replaced.
    if (!changed.length) for (const command of this.store.backwards(line.name, 300)) {
      if (changed.length) break;
      if (command.who === who.id) continue;
      for (const op of command.ops) if (op.op === "set" && op.prop === "#text" && op.was?.includes(old)) changed.push(op.id);
    }
    if (changed.length) return this.stale(changed, where, type, line);

    const parents = new Set(known.map((id) => doc.nodes.get(id)?.parent));
    const between = known.length > 1 && this.store.log(line.name, view.whole).some((c) => c.who !== who.id && c.ops.some((op) => op.op !== "set" && parents.has("was" in op ? op.was.parent : op.parent)));
    if (between) {
      return new EditError("stale", `nothing was applied${where}: someone else added, moved or removed something between the elements you name. Read ${[...parents].filter((id) => id && doc.nodes.has(id)).join(", ")} again. To move an element, artifact_move needs only its id.`);
    }
    const lines = known.filter((id) => doc.nodes.has(id)).map((id) => lineText(type.schema, doc.nodes.get(id)!)).join("\n");
    return new EditError("not_found", `old_string is not in the document${where}. It must match exactly, including id attributes and line breaks.`
      + (lines && lines.length < SHOW_MAX ? ` The elements you name are now:\n${lines}` : ""));
  }

  /**
   * Every existing node a command touches must be one whose current version the agent has read, or
   * one whose whole current text is in an old_string. Nobody can quote text they haven't seen.
   */
  private checkRead(type: DocType, line: Line, view: View, edit: Edit, quoted?: (node: Node) => boolean): Record<string, number> {
    const read: Record<string, number> = {};
    for (const { id } of edit.ops) if (edit.mustRead(id) && (line.doc.nodes.has(id) || line.graves.has(id))) read[id] = this.versionOf(line, id);
    const unknown = Object.keys(read).filter((id) => {
      const node = line.doc.nodes.get(id);
      return !this.knows(line, view, id) && !(node && quoted?.(node));
    });
    if (unknown.length === 0) return read;
    const createdOf = (id: string) => (line.doc.nodes.get(id) ?? line.graves.get(id))!.created;
    if (unknown.every((id) => view.seen[id] === undefined && createdOf(id) > view.whole)) {
      throw new EditError("not_read", `nothing was applied: you haven't read this yet:\n${this.show(unknown, type, line)}\n${type.read ? "Read it, then decide." : HOW}`, unknown);
    }
    throw this.stale(unknown, "", type, line);
  }

  private stale(ids: string[], where: string, type: DocType, line: Line): EditError {
    return new EditError("stale", `nothing was applied${where}: someone else changed this since you read it. It is now:\n${this.show(ids, type, line)}\n${type.read ? "If you still want the change, read it again first." : HOW}`, ids);
  }

  private show(ids: string[], type: DocType, { doc, graves }: Line): string {
    const text = ids.map((id) => {
      const node = doc.nodes.get(id);
      if (node) return type.read ? type.read(doc, id) : lineText(type.schema, node);
      return `${id} was deleted (it was ${cut(lineText(type.schema, graves.get(id)!), 200)})`;
    }).join("\n");
    return text.length > SHOW_MAX ? `${ids.join(", ")} (too long to show here, read it again)` : text;
  }

  private knows(line: Line, view: View, id: string): boolean {
    const version = this.versionOf(line, id);
    return version <= view.whole || view.seen[id] === version;
  }
  private versionOf = ({ doc, graves }: Line, id: string) => (doc.nodes.get(id) ?? graves.get(id))?.version ?? 0;

  /** A node by ID. Case is forgiven for sheets, where people and agents write b5 as well as B5. */
  private find({ doc, graves }: Line, id: string): Node {
    const node = doc.nodes.get(id) ?? doc.nodes.get(id.toUpperCase());
    if (!node) throw new EditError("no_such_node", graves.has(id) ? `${id} was deleted` : `there is nothing with the id ${id}`);
    return node;
  }

  private text = (type: DocType, doc: Doc, id: string) => (type.read ? type.read(doc, id) : render(type.schema, doc, id));

  // ---- Notes ----------------------------------------------------------------------------------------

  /** Others' changes since this agent's last call, limited to what it has read. One entry per node. */
  private newsFor(agent: string, line: Line, view: View): Map<string, { who: string; ops: Op[] }> {
    const news = new Map<string, { who: string; ops: Op[] }>();
    const hasSeen = (id: string) => view.seen[id] !== undefined || ((line.doc.nodes.get(id) ?? line.graves.get(id))?.created ?? Infinity) <= view.whole;
    for (const command of this.store.log(line.name, view.cursor)) {
      if (command.who === agent) continue;
      for (const op of command.ops) {
        const relevant = op.op === "insert" ? op.parent !== null && (hasSeen(op.parent) || news.has(op.parent)) : hasSeen(op.id) || news.has(op.id);
        if (relevant) news.set(op.id, { who: signed(command), ops: [...(news.get(op.id)?.ops ?? []), op] });
      }
    }
    return news;
  }

  /** IDs only. In the first version notes carried the text too, and agents read again anyway. */
  private writeNote(news: ReturnType<Artifact["newsFor"]>, line: Line, shown: boolean): string | null {
    if (!news.size) return null;
    const byWho = new Map<string, Op[]>();
    for (const { who, ops } of news.values()) byWho.set(who, [...(byWho.get(who) ?? []), ...ops]);
    return `Since your last call, others changed what you have read:\n${[...byWho].map(([who, ops]) => `- ${who}: ${brief(line.doc, ops)}`).join("\n")}\n${shown ? "The text above includes it." : "Read those again before you rely on them."}`;
  }

  private view(agent: string, draft: string, from = this.store.seq): View {
    const row = this.ctx.storage.sql.exec<{ view: string }>("SELECT view FROM agents WHERE name = ? AND draft = ?", agent, draft).toArray()[0];
    return row ? JSON.parse(row.view) : { cursor: from, whole: 0, seen: {} };
  }
  private saveView(agent: string, draft: string, view: View): void {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO agents (name, draft, view, used) VALUES (?, ?, ?, ?)", agent, draft, JSON.stringify(view), Date.now());
  }

  // ---- Telling viewers ------------------------------------------------------------------------------

  /** What a browser gets to see. Pictures are named in the document, and here they get an address. live: for the page that people look at now. */
  private look(type: DocType, doc: Doc, live?: OnShow): Shown {
    const data = type.data?.(doc);
    return { view: this.withPictures(live && type.page ? type.page(doc, live) : type.view(doc)), data: data ? asLines(data) : type.viewer ? forViewer(type, doc) : null };
  }
  private withPictures(html: string): string {
    if (!html.includes("image:")) return html;
    const { base, key } = this.pictures();
    return html.replace(IMAGE_REF, (_all, id) => `${base}${id}?k=${key}`);
  }
  /** Seen from the frame, whose own address is .../frame/<type>. */
  private pictures(caller?: Caller) { return { base: `../files/${encodeURIComponent(this.store.get("space")!)}/${this.store.get("name")}/`, key: this.imageKey(caller) }; }

  private hello(caller: Caller, draft: string, role: Role) {
    const { type } = this;
    const { doc, merged } = this.line(draft);
    const pictures = this.pictures(caller);
    const shown = this.look(type, doc, this.onShow());
    this.shown.set(draft, shown);
    return { t: "hello", name: this.store.get("name"), type: type.name, title: type.title(doc), folder: this.folder, draft, merged, seq: this.store.seq, role, viewer: this.drawnBy(type), me: caller.actor.name, mine: this.mark(caller.actor.id), left: caller.until - Date.now(),
      ...shown, blank: isBlank(doc), retitles: canRetitle(type, doc), pictures, drafts: this.draftList(), ...this.entries(draft) };
  }
  /** For a view that is on show. without: what a change has just put in, for how it was before that. */
  private onShow(without?: ReadonlySet<string>): OnShow { return { issued: (id) => this.store.issued.has(id) && !without?.has(id) }; }
  /** Tells one script of the type's own viewer from the next, so that after an update of the server no browser goes on with the old one. Null when there is none. */
  private script: string | null = null;
  private drawnBy({ viewer }: DocType): string | null { return viewer ? (this.script ??= sum(viewer.script).toString(36)) : null; }
  private listed = (c: Brief) => ({ ...entry(c), by: this.mark(c.who) });
  /**
   * Tells a viewer whose something is, without the IDs in the passes: the same for a person and for the agents that work
   * for them, and different in every document. A name can't tell that. Two people may share one, and it may change.
   */
  private mark(id: string): string {
    const person = personOf(id);
    let mark = this.marks.get(person);
    if (mark) return mark;
    let salt = this.store.get("salt");
    if (!salt) this.store.set("salt", salt = random(16));
    this.marks.set(person, mark = sha256(`${salt} ${person}`).slice(0, 16));
    return mark;
  }
  private marks = new Map<string, string>();
  private entries(draft: string, before?: number): { history: object[]; more: boolean } {
    const list = this.store.recent(draft, HISTORY + 1, before);
    return { history: list.slice(-HISTORY).map((c) => this.listed(c)), more: list.length > HISTORY };
  }
  private draftList = () => this.store.drafts().map(({ name, by, merged }) => ({ name, by, merged }));

  private versionDoc(draft: string, at: number): Doc | null {
    const line = this.line(draft);
    return at >= (line.forked || 1) && at <= this.store.seq ? this.at(draft, at) : null;
  }
  private version(draft: string, at: number): (Shown & { title: string; was?: ReturnType<typeof difference> }) | null {
    const doc = this.versionDoc(draft, at);
    if (!doc) return null;
    const { type } = this, shown = this.look(type, doc);
    // What it was before, for a view that can mark what the change did. The first version has none.
    const before = type.compares ? this.versionDoc(draft, at - 1) : null;
    return { ...shown, title: type.title(doc), ...(before && { was: difference(shown.view, this.withPictures(type.view(before))) }) };
  }

  private announce(line: Line, before: Doc, command: Command): void {
    const { type } = this;
    const { doc } = line;
    this.live.wake();
    if (this.live.watched(line.name)) {
      const had = this.shown.get(line.name) ?? this.look(type, before, this.onShow(new Set(command.ops.filter((op) => op.op === "insert").map((op) => op.id))));
      const now = this.look(type, doc, this.onShow());
      this.shown.set(line.name, now);
      this.live.tell(line.name, { t: "change", entry: this.listed(command), title: type.title(doc), blank: isBlank(doc), seq: command.seq, key: this.imageKey(),
        view: difference(had.view, now.view), data: now.data === null ? null : difference(had.data!, now.data),
        // New code means that a running page has to start again. New data doesn't.
        restart: type.data !== undefined && type.view(before) !== type.view(doc) });
    } else this.shown.delete(line.name);
    this.compareAgain(line.name, command);
    if (line.name === MAIN) { this.unlisted(); this.ctx.waitUntil(this.report()); }
  }

  /**
   * What merging a draft would do, for a viewer that shows two versions at once: main as it is now, and main with the
   * draft merged into it. Not the draft as it stands: it lacks what main has got since the draft was made, and that would
   * look as if the draft took it away. Where a merge would ask, the result has what is in main.
   *
   * Whoever can open a draft can open main, because access belongs to the document. If a draft ever gets access of its
   * own, whoever asks for this has to be allowed to see main as well.
   *
   * first: for somebody who has only seen the draft, so the two come as what is different from that. After that, each
   * comes as what is different from before. Null where there is nothing to compare.
   */
  private comparison(draft: string, first: boolean): object | null {
    let main, line, type;
    try { ({ type } = this); [main, line] = [this.line(MAIN), this.line(draft)]; } catch (e) { return this.incomparable(draft, e); }
    if (draft === MAIN || line.merged || !(type.viewer ?? type).compares) return null;
    // What is compared is what the type's own viewer gets, or the view where there is none.
    const part = (doc: Doc) => (type.viewer ? forViewer(type, doc) : this.withPictures(type.view(doc)));
    try {
      const merged = merge(type, this.at(draft, line.forked), main.doc, line.doc);
      const now: Compared = { before: part(main.doc), data: part(merged.doc) };
      const known = first ? undefined : this.compared.get(draft);
      const own = known ? "" : (this.shown.get(draft) ?? this.look(type, line.doc, this.onShow()))[type.viewer ? "data" : "view"]!;
      const had = known ?? { before: own, data: own };
      this.compared.set(draft, now);
      return { t: "compared", first: !known, before: difference(had.before, now.before), data: difference(had.data, now.data), changes: count(merged.ops), ...(!type.viewer && { ids: changedIn(merged.ops), gone: saidGone(type, main.doc, merged.doc, merged.ops.map((op) => op.id)) }), conflicts: merged.conflicts.length,
        problem: merged.conflicts.length ? null : this.problem(type, merged.doc, merged.ops) };
    } catch (e) { return this.incomparable(draft, e); }
  }
  /** Says why it can't be compared at the moment. An error here never stops the change that somebody is making. */
  private incomparable(draft: string, e: unknown): object {
    this.compared.delete(draft);
    if (!(e instanceof EditError)) console.error("Comparing a draft failed:", e);
    return { t: "compared", why: e instanceof EditError ? e.message : "something went wrong on the server" };
  }
  /** After a change to main or to a draft, for whoever is comparing. When nobody is, nothing is worked out. */
  private compareAgain(changed: string, command: Command): void {
    const { who, for: person, by, ids, draft: merged } = this.listed(command);
    const all = this.live.compared();
    for (const draft of this.compared.keys()) if (!all.includes(draft)) this.compared.delete(draft);
    for (const draft of all) {
      if (draft === merged) continue; // it is in main now, and closed in a moment
      const news = changed === MAIN || changed === draft ? this.comparison(draft, false) : null;
      if (news) this.live.tellComparing(draft, { ...news, entry: { who, for: person, by, ids } });
    }
  }

  private draftsChanged(): void {
    this.live.tell(null, () => ({ t: "drafts", drafts: this.draftList() }));
    this.ctx.waitUntil(this.report());
  }

  // ---- The list of all documents, and what happens later ------------------------------------------------

  private entry(): Listed {
    const last = this.store.recent(MAIN, 1)[0]!;
    const deleted = this.store.get("deleted");
    return { name: this.store.get("name")!, type: this.store.get("type")!, title: this.title(), folder: this.folder, drafts: this.store.drafts().filter((d) => d.merged === null).map((d) => d.name),
      updated: last.ts, by: signed(last), deleted: deleted ? Number(deleted) : null, deletedBy: deleted ? this.store.get("deleted_by") : null };
  }

  /** Kept as well, so that a document whose type is missing or fails still has its name in the list. */
  private title(): string {
    const { doc } = this.store.line(MAIN);
    let title = this.store.get("title") ?? doc.nodes.get(doc.root)?.props.title ?? this.store.get("name")!;
    try {
      title = this.type.title(this.line(MAIN).doc).replace(/\s+/g, " ").trim();
      if (this.store.get("title") !== title) this.store.set("title", title);
    } catch (e) { if (!(e instanceof EditError)) throw e; }
    return title;
  }

  /** Notes that the list is behind. In the same transaction as the change, so that it can't be forgotten. */
  private unlisted(): void {
    this.store.set("rev", String(Number(this.store.get("rev") ?? 0) + 1));
    this.store.set("unlisted", "1");
  }
  private reporting: Promise<void> = Promise.resolve();
  /** Brings the list up to date, one report after the other. If that fails, the alarm tries again. */
  private report(): Promise<void> {
    return this.reporting = this.reporting.then(async () => {
      if (!this.store.get("unlisted") || this.store.get("wiping")) return;
      const rev = this.store.get("rev")!;
      try {
        await this.env.ARTIFACT_INDEX.getByName(this.store.get("space")!).touch(this.entry(), this.access, Number(rev),
          this.store.deletedDrafts().map((d) => ({ name: d.name, maker: d.by_id, deleted: d.deleted!, by: d.deleted_by })));
        if (this.store.get("rev") === rev) this.store.set("unlisted", null);
      } catch { await this.plan(); }
    });
  }

  /** Sets the alarm to whatever comes first: trying the list again, or the end of something deleted. */
  private async plan(): Promise<void> {
    if (this.store.get("wiping")) return;
    const times = [this.store.get("unlisted") ? Date.now() + 30_000 : null, ...[Number(this.store.get("deleted")) || null, ...this.store.deletedDrafts().map((d) => d.deleted)].map((t) => t && t + KEEP_DAYS * DAY)].filter((t) => t !== null);
    if (times.length) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, Math.min(...times)));
    else await this.ctx.storage.deleteAlarm();
  }
  async alarm(): Promise<void> {
    if (!this.store.get("type")) return;
    const old = Date.now() - KEEP_DAYS * DAY;
    if (this.store.get("wiping")) return this.wipe();
    if (this.store.get("deleted") && Number(this.store.get("deleted")) <= old) return this.wipe();
    for (const d of this.store.deletedDrafts()) if (d.deleted! <= old) this.ctx.storage.transactionSync(() => { this.store.dropDraft(d.name); this.unlisted(); });
    this.ctx.storage.sql.exec("DELETE FROM agents WHERE used < ?", old);
    await this.report();
    await this.plan();
  }

  /** A draft that replaced something everywhere can't know about the places main has added since. */
  private recheck(type: DocType, line: Line, merged: Doc): string[] {
    if (type.read) return [];
    const text = render(type.schema, merged);
    const bulk = this.store.requests(line.name, "artifact_edit").flatMap((r) => ((r as { edits?: Replacement[] }).edits ?? []).filter((e) => e.replace_all));
    // Whatever the case: "Clients" at the start of a sentence escapes a replacement of "clients".
    return bulk.map((e) => [e, text.toLowerCase().split(e.old_string.toLowerCase()).length - 1] as const).filter(([e]) => !e.new_string.toLowerCase().includes(e.old_string.toLowerCase())).filter(([, left]) => left > 0)
      .map(([e, left]) => `The draft replaced every ${JSON.stringify(cut(e.old_string, 60))} with ${JSON.stringify(cut(e.new_string, 60))}. After the merge ${left} would be left, for example in what main has added since.`);
  }

  /** Random, so an agent can't guess the next one and two drafts can't issue the same one. */
  private newId(): string {
    for (;;) {
      const id = [...crypto.getRandomValues(new Uint8Array(5))].map((b) => "abcdefghjkmnpqrstuvwxyz234567892"[b % 32]).join("");
      if (!this.store.issued.has(id)) { this.store.issued.add(id); return id; }
    }
  }
}

/** The class for a server that knows these types. Export it from the Worker as Artifact. */
export const artifactWith = (types: Types): typeof Artifact => class extends Artifact { protected override get types() { return types; } };

/** people: the conflicts that only a person may settle, by key. */
export interface MergeReport extends ReturnType<typeof summarise> { problem: string | null; recheck: string[]; people: string[] }

const summarise = ({ ops, blended, conflicts }: Merge) => ({ changes: count(ops), blended, conflicts });

function mergeText({ changes, blended, conflicts, problem, recheck, people }: MergeReport): string {
  const say = (v: string | null) => (v === null ? "(nothing)" : cut(v, 600));
  return [
    `Changes that merge cleanly: ${phrase(changes) || "none"}.`,
    ...blended.map((b) => `Both sides changed ${b.node}, in different words. It becomes: ${cut(b.text, 600)}`),
    ...conflicts.map((c) => `Conflict ${c.key}\n  before: ${say(c.base)}\n  main:   ${say(c.main)}\n  draft:  ${say(c.draft)}`),
    ...recheck,
    problem && `The result would not be valid: ${problem}`,
    people.length ? `A person's change is part of ${people.join(", ")}. Only a person can settle that, in the viewer.` : null,
    conflicts.length && !people.length ? `To merge, call artifact_merge again with commit and an answer for each conflict: "main", "draft", or {"value": "..."}, which replaces the whole text.` : null,
  ].filter(Boolean).join("\n");
}

type Counts = Record<Op["op"], number>;
function count(ops: Op[]): Counts {
  const ids = (kind: Op["op"]) => new Set(ops.filter((o) => o.op === kind).map((o) => o.id)).size;
  return { set: ids("set"), insert: ids("insert"), move: ids("move"), delete: ids("delete") };
}
const phrase = (c: Counts) => [c.set && `${c.set} edited`, c.insert && `${c.insert} added`, c.move && `${c.move} moved`, c.delete && `${c.delete} deleted`].filter(Boolean).join(", ");

/** Nobody has put anything into it yet. */
const isBlank = (doc: Doc) => doc.nodes.size === 1;
/** Sets the title, as the type says. Whether that is its title then. */
function retitled(type: DocType, edit: Edit, title: string): boolean {
  if (type.retitle) type.retitle(edit, title); else edit.set(edit.doc.root, "title", title);
  return type.title(edit.doc).replace(/\s+/g, " ").trim() === title;
}
/** Whether people can be offered that. It is tried, on a copy, because only the type knows where its title comes from. */
function canRetitle(type: DocType, doc: Doc): boolean {
  try {
    const edit = new Edit(doc, () => "new");
    return retitled(type, edit, "Another title") && edit.ops.every(({ id }) => { const node = edit.doc.nodes.get(id); return !node || !nodeProblem(type.schema, edit.doc, node); });
  } catch { return false; }
}

/** What is there after these that they did something to. */
const changedIn = (ops: Op[]) => [...new Set(ops.filter((o) => o.op !== "delete").map((o) => o.id))].slice(0, 500);
/** What the history says about a command, worked out once and stored with it, because its operations can be large. */
const detail = (tool: string, ops: Op[], more: { draft?: string; version?: number; undone?: number; said?: string } = {}) => ({ detail: JSON.stringify({ what: phrase(count(ops)), ids: changedIn(ops), ...more }) });
/** One command, as the viewer lists it. */
const entry = ({ seq, who, name, for: person, kind, ts, tool, detail }: Brief) => ({ seq, who: name, ...(person && { for: person }), ...(byChat(who) && { chat: true }), kind, ts, tool, ...(JSON.parse(detail) as { what: string; ids: string[]; draft?: string; version?: number; undone?: number; /** In words, see said.ts. Changes from before there was this have none. */ said?: string }) });

const deed = (c: Brief): string => { const { what, draft, version, undone } = entry(c); return c.tool === "artifact_create" ? "created it" : c.tool === "artifact_merge" ? `merged the draft "${draft}"` : c.tool === "artifact_restore" ? `went back to version ${version}` : undone !== undefined ? `took back change ${undone}: ${what}` : c.tool === UPGRADE ? `brought it up to version ${version} of its type` : what; };

/** An agent is named together with the person it works for. */
const signed = ({ name, for: person }: { name: string; for?: string | null }) => (person ? `${name} (for ${person})` : name);
const signature = ({ id, name, kind, for: person }: Actor) => ({ who: id, name, kind, for: person ?? null });

const asLines = (data: Data) => `{${Object.entries(data).map(([name, records]) => `${JSON.stringify(name)}:[\n${records.map((r) => JSON.stringify(r)).join(",\n")}\n]`).join(",")}}`;
/** Whatever the type returned that isn't JSON is the type's mistake, and refused as one. */
function forViewer(type: DocType, doc: Doc): string {
  try { return jsonLines(type.viewer!.data(doc)); } catch (e) {
    if (e instanceof EditError) throw e;
    throw new EditError("type_failed", `the document type "${type.name}" gave its viewer something that isn't JSON: ${String((e as Error).message).slice(0, 300)}`);
  }
}
/** Only the lines that changed, or everything when that is shorter. Null when nothing did. */
function difference(had: string, now: string): { sum: number; patch: ReturnType<typeof diffLines> } | { full: string } | null {
  if (had === now) return null;
  const patch = diffLines(had, now);
  return patch.reduce((n, [, , add]) => n + 12 + add.reduce((m, l) => m + l.length + 3, 0), 0) < now.length ? { sum: sum(had), patch } : { full: now };
}
const day = (ts: number) => new Date(ts).toISOString().slice(0, 10);
const random = (bytes: number) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Operations in their order, in parts that each fit into one row of the log. */
function portions(ops: Op[]): Op[][] {
  const parts: Op[][] = [];
  let size = Infinity;
  for (const op of ops) {
    const own = JSON.stringify(op).length * 3; // a letter can take three bytes
    if (size + own > 1_500_000) { parts.push([]); size = 0; }
    parts.at(-1)!.push(op);
    size += own;
  }
  return parts;
}

/** What others did, in a line: "edited a1b2c, added d3e4f <p> "New text" (in x9y8z), changed at of k1k1k" */
function brief(doc: Doc, ops: Op[]): string {
  if (!ops.length) return "merged a draft without a change to this";
  const ids = (kind: Op["op"]) => [...new Set(ops.filter((o) => o.op === kind).map((o) => o.id))];
  const added = ids("insert").filter((id) => doc.nodes.has(id));
  if (added.includes(doc.root)) return "created it";
  const snippet = (kind: string, text?: string) => `<${kind}>${text ? ` ${JSON.stringify(cut(text.replace(/<[^>]+>/g, ""), 40))}` : ""}`;
  const outer = added.filter((id) => !added.includes(doc.nodes.get(id)!.parent ?? ""));
  const gone = ops.filter((o) => o.op === "delete" && !doc.nodes.has(o.id)) as Extract<Op, { op: "delete" }>[];
  const list = (label: string, all: string[]) => all.length && `${label} ${all.slice(0, 12).join(", ")}${all.length > 12 ? ` and ${all.length - 12} more` : ""}`;
  // Changes to the text are "edited". Anything else is named, so that a new layout doesn't look like new wording.
  const props = new Map<string, Set<string>>();
  for (const op of ops) if (op.op === "set" && doc.nodes.has(op.id) && !added.includes(op.id)) props.set(op.id, (props.get(op.id) ?? new Set()).add(op.prop));
  const other = new Map<string, string[]>();
  for (const [id, names] of props) if (!["#text", "#kind", "input"].some((n) => names.has(n))) { const key = [...names].join(" and "); other.set(key, [...(other.get(key) ?? []), id]); }
  return [
    list("edited", [...props.keys()].filter((id) => ![...other.values()].flat().includes(id))),
    ...[...other].map(([names, all]) => list(`changed ${names} of`, all)),
    list("added", outer.map((id) => { const n = doc.nodes.get(id)!; return `${id} ${snippet(n.kind, subtree(doc, id).map((each) => doc.nodes.get(each)!.props["#text"]).find(Boolean))} (in ${n.parent})`; })),
    list("moved", ids("move").filter((id) => doc.nodes.has(id))),
    list("deleted", gone.map((o) => `${o.id} ${snippet(o.was.kind, o.was.props["#text"])}`)),
  ].filter(Boolean).join(", ") || "changes that were undone again";
}

/** What an agent hears about its own change: every ID it needs to go on. */
function describe(type: DocType, doc: Doc, ops: Op[]): string {
  if (type.read) return `Applied. ${phrase(count(ops))}.`;
  const ids = (kind: Op["op"]) => [...new Set(ops.filter((o) => o.op === kind).map((o) => o.id))].filter((id) => doc.nodes.has(id));
  const added = new Set(ids("insert"));
  const edited = ids("set").filter((id) => !added.has(id));
  const deleted = ops.filter((o) => o.op === "delete" && !doc.nodes.has(o.id));
  const parts = ["Applied."];
  if (edited.length) parts.push(`Edited ${edited.join(", ")}.`);
  parts.push(...ids("move").map((id) => `Moved ${id}${where(doc, id)}.`));
  if (deleted.length) parts.push(`Deleted ${deleted.map((o) => o.id).join(", ")}.`);
  const outermost = [...added].filter((id) => !added.has(doc.nodes.get(id)!.parent ?? ""));
  const shown = outermost.map((id) => `Added${where(doc, id)}:\n${render(type.schema, doc, id).split("\n").map((l) => cut(l, 90)).slice(0, 80).join("\n")}`);
  return [parts.join(" "), ...shown].join("\n");
}

/** " in <section> abc12, after def34" */
function where(doc: Doc, id: string): string {
  const parent = doc.nodes.get(doc.nodes.get(id)!.parent ?? "");
  if (!parent) return "";
  const previous = parent.children[parent.children.indexOf(id) - 1];
  return ` in <${parent.kind}> ${parent.id}, ${previous ? `after ${previous}` : "first"}`;
}

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length)}…` : text);
