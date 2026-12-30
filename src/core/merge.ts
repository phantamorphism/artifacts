// Merging a draft: a three-way comparison of base, main and draft, per node and per property.
//
// It works on net changes, not on the draft's commands, so it doesn't matter how many edits it took
// to get there. Whatever only one side changed is taken. Whatever both changed is a conflict, unless
// it is text and they changed different words.
import { apply, contentOf, diff, Edit, get, placeOf } from "./ops";
import { element } from "./schema";
import { isWithin, line, parseText, render, subtree, validText } from "./text";
import { EditError } from "./types";
import type { Doc, Op, Place } from "./types";
import { blend } from "./words";
import type { DocType } from "../types/type";

export interface Conflict {
  /** Names the node, the property and both versions, so an answer can't be applied to something newer. */
  key: string;
  node: string;
  property: string;
  base: string | null;
  main: string | null;
  draft: string | null;
}

export interface Merge {
  ops: Op[];
  /** The merged document, without the parts that are still in conflict. */
  doc: Doc;
  /** Texts where both sides' words were combined. Worth reading before they are accepted. */
  blended: { node: string; text: string }[];
  conflicts: Conflict[];
}

/** An answer is "main", "draft", or for a single property the value to use instead. */
export type Answers = Record<string, string | { value: string }>;

export function merge(type: DocType, base: Doc, main: Doc, draft: Doc, answers: Answers = {}): Merge {
  const edit = new Edit(main, () => { throw new Error("a merge issues no ids"); });
  const mainOps = diff(base, main);
  const draftOps = diff(base, draft);
  const conflicts: Conflict[] = [];
  const blended: Merge["blended"] = [];
  const used = new Set<string>();

  const ask = (node: string, property: string, values: Omit<Conflict, "key" | "node" | "property">): "main" | "draft" | { value: string } | null => {
    const key = `${node}.${property}@${stateOf(main, node)}.${stateOf(draft, node)}`;
    const answer = Object.hasOwn(answers, key) ? answers[key]! : null;
    used.add(key);
    if (answer === "main" || answer === "draft") return answer;
    if (answer !== null && typeof answer === "object") return answer;
    conflicts.push({ key, node, property, ...values });
    return null;
  };

  // 1. Something one side deleted and the other side changed, moved into, or added to. Settled first, per deleted subtree.
  const settled = new Set<string>(); // nodes whose fate is decided here, so step 2 leaves them alone
  const removals: string[] = []; // done last, so whatever the draft moved out of them is safe
  const text = (doc: Doc, id: string) => render(type.schema, doc, id);
  for (const top of deletedTops(base, draftOps)) {
    const gone = subtree(base, top).filter((id) => !draft.nodes.has(id));
    gone.forEach((id) => settled.add(id));
    if (!main.nodes.has(top)) continue;
    if (touches(mainOps, main, gone)) {
      const answer = ask(top, "deleted", { base: text(base, top), main: text(main, top), draft: null });
      if (answer === "draft") removals.push(top);
    } else removals.push(top);
  }
  for (const top of deletedTops(base, mainOps)) {
    const gone = subtree(base, top).filter((id) => !main.nodes.has(id));
    if (!draft.nodes.has(top) || !touches(draftOps, draft, gone)) continue;
    const inside = subtree(draft, top);
    inside.forEach((id) => settled.add(id));
    const answer = ask(top, "deleted", { base: text(base, top), main: null, draft: text(draft, top) });
    if (answer !== "draft") continue;
    for (const id of inside) if (!edit.node(id)) edit.insert(near(edit.doc, draft, id), draft.nodes.get(id)!.kind, draft.nodes.get(id)!.props, id);
  }

  // 2. Everything else the draft did.
  const mainMoved = new Set(mainOps.filter((o) => o.op === "move").map((o) => o.id));
  const setProp = (id: string, prop: string, was: string | null, value: string | null) => {
    const now = valueOf(edit.doc, id, prop);
    if (now === value) return;
    let next = value;
    if (now !== was) {
      const mixed = prop === "#text" && was !== null && now !== null && value !== null && element(type.schema, main.nodes.get(id)?.kind ?? "")?.text ? validText(type.schema, main.nodes.get(id)!, blend(was, now, value)) : null;
      if (mixed !== null) {
        blended.push({ node: id, text: mixed });
        next = mixed;
      } else {
        const answer = ask(id, prop, { base: was, main: now, draft: value });
        if (answer === null || answer === "main") return;
        if (answer !== "draft") next = prop === "#text" ? parseText(type.schema, edit.node(id)!, answer.value) : answer.value;
      }
    }
    edit.set(id, prop, next);
  };
  for (const op of draftOps) {
    if (op.op === "delete" || settled.has(op.id)) continue;
    if (op.op === "insert") {
      if (edit.node(op.id)) {
        // Both sides created the same thing, such as a value in the same empty cell.
        for (const prop of Object.keys(op.props)) setProp(op.id, prop, null, op.props[prop]!);
      } else if (edit.node(op.parent!)) edit.insert(near(edit.doc, draft, op.id), op.kind, op.props, op.id);
      continue;
    }
    if (!edit.node(op.id)) continue; // main deleted it, and the conflict above covers it
    if (op.op === "set") { setProp(op.id, op.prop, op.was, op.value); continue; }
    const target = near(edit.doc, draft, op.id);
    const here = placeOf(edit.doc, op.id);
    if (!edit.node(target.parent!) || (here.parent === target.parent && here.after === target.after)) continue;
    const loops = isWithin(edit.doc, target.parent, op.id);
    if (loops || mainMoved.has(op.id)) {
      const answer = ask(op.id, "place", { base: describe(type, base, op.id), main: describe(type, main, op.id), draft: describe(type, draft, op.id) });
      if (answer !== "draft") continue;
      if (loops) throw new EditError("conflicts", `${op.id} can't go where the draft has it, because main moved that place inside ${op.id}. Answer "main".`);
    }
    edit.move(op.id, target);
  }

  removals.forEach((id) => edit.remove(id));

  const stale = Object.keys(answers).filter((key) => !used.has(key));
  if (stale.length) throw new EditError("conflicts", `these answers don't match a current conflict, so nothing was merged: ${stale.join(", ")}. Preview the merge again.`);
  type.follow?.(main, edit, true);
  return { ops: edit.ops, doc: apply(main, edit.ops, 0), blended, conflicts };
}

const valueOf = (doc: Doc, id: string, prop: string) => {
  const node = doc.nodes.get(id);
  return !node ? null : prop === "#kind" ? node.kind : get(node.props, prop);
};

/** Changes whenever the node or anything inside it does. */
const stateOf = (doc: Doc, id: string) =>
  doc.nodes.has(id) ? subtree(doc, id).reduce((sum, each) => (sum * 31 + doc.nodes.get(each)!.version) % 1_000_003, 7) : "gone";

/** The outermost nodes that a list of ops deletes. */
function deletedTops(base: Doc, ops: Op[]): string[] {
  const deleted = new Set(ops.filter((o) => o.op === "delete").map((o) => o.id));
  return [...deleted].filter((id) => !deleted.has(base.nodes.get(id)!.parent ?? ""));
}

/** Whether a side changed any of these nodes, or put something inside one of them. */
function touches(ops: Op[], doc: Doc, ids: string[]): boolean {
  const set = new Set(ids);
  const inside = (id: string | null): boolean => id !== null && (set.has(id) || inside(doc.nodes.get(id)?.parent ?? null));
  return ops.some((op) => op.op !== "delete" && (set.has(op.id) || (op.op !== "set" && inside(op.parent))));
}

/** Where the draft has a node, expressed in a document that may lack some of its neighbours. */
function near(doc: Doc, draft: Doc, id: string): Place {
  const parent = draft.nodes.get(id)!.parent!;
  const siblings = draft.nodes.get(parent)!.children;
  const here = doc.nodes.get(parent)?.children ?? [];
  const before = siblings.slice(0, siblings.indexOf(id)).reverse().find((s) => here.includes(s));
  return { parent, after: before ?? null };
}

function describe(type: DocType, doc: Doc, id: string): string {
  const { parent, after } = placeOf(doc, id);
  const name = (each: string) => line(type.schema, { ...contentOf(doc.nodes.get(each)!), id: each }).slice(0, 90);
  return `in ${name(parent!)}, ${after ? `after ${name(after)}` : "first"}`;
}
