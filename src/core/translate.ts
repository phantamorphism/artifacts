// The translation layer: a text edit on the document becomes operations on nodes.
//
//   an ID that is gone            -> delete
//   an element without an ID      -> insert, the server gives it one
//   an ID that appears twice      -> the original keeps it, the copy is an insert with a new ID
//   an ID that was deleted before -> insert that brings the old ID back (cut in one edit, paste in the next)
//   an ID nobody issued           -> insert with a server ID instead
//   the same ID somewhere else    -> move
import { diff } from "./ops";
import type { Parsed } from "./text";
import type { Doc, Node, Op } from "./types";

export interface Translation {
  ops: Op[];
  /** Where the result differs from what the agent literally typed. It is told about each one. */
  remarks: string[];
  /** The document the agent asked for, with IDs settled. Applying ops to the old one must give exactly this. */
  expected: Doc;
}

export function translate(doc: Doc, wasDeleted: (id: string) => boolean, tree: Parsed, newId: () => string): Translation {
  const remarks = settleIds(doc, wasDeleted, tree, newId);
  const expected = toDoc(tree);
  return { ops: diff(doc, expected), remarks, expected };
}

/** Operations that build a new document. IDs in the source are ignored, the server issues its own. */
export function build(tree: Parsed, newId: () => string): Op[] {
  const ops: Op[] = [];
  const insert = (node: Parsed, parent: string | null, after: string | null): string => {
    const id = newId();
    ops.push({ op: "insert", id, parent, after, kind: node.kind, props: node.props });
    node.children.reduce<string | null>((previous, child) => insert(child, id, previous), null);
    return id;
  };
  insert(tree, null, null);
  return ops;
}

function toDoc(tree: Parsed): Doc {
  const nodes = new Map<string, Node>();
  const visit = (block: Parsed, parent: string | null) => {
    nodes.set(block.id!, { id: block.id!, parent, kind: block.kind, props: block.props, children: block.children.map((c) => c.id!), version: 0, created: 0 });
    block.children.forEach((child) => visit(child, block.id));
  };
  visit(tree, null);
  return { root: tree.id!, nodes };
}

/** Gives every element in the tree its final ID, in place. */
function settleIds(doc: Doc, wasDeleted: (id: string) => boolean, tree: Parsed, newId: () => string): string[] {
  const remarks: string[] = [];
  const found = new Map<string, { block: Parsed; parent: Parsed | null }[]>();
  const all: Parsed[] = [];
  const collect = (block: Parsed, parent: Parsed | null) => {
    all.push(block);
    if (block.id) found.set(block.id, [...(found.get(block.id) ?? []), { block, parent }]);
    block.children.forEach((child) => collect(child, block));
  };
  collect(tree, null);

  // There is one root, so an agent that drops or changes its ID can only mean the same one.
  const claimed = new Set<Parsed>([tree]);
  for (const [id, places] of found) {
    if (id === doc.root) continue;
    const old = doc.nodes.get(id);
    if (!old && !wasDeleted(id)) continue;
    // Prefer the copy that stayed inside its own parent, then the one whose content is unchanged, then the first.
    const score = ({ block, parent }: { block: Parsed; parent: Parsed | null }) =>
      !old ? 0 : (parent && claimed.has(parent) && parent.id === old.parent ? 2 : 0) + (sameContent(old, block) ? 1 : 0);
    const original = places.reduce((best, p) => (score(p) > score(best) ? p : best));
    claimed.add(original.block);
  }

  for (const block of all) {
    if (block === tree) { block.id = doc.root; continue; }
    if (claimed.has(block)) continue;
    const typed = block.id;
    block.id = newId();
    if (!typed) continue;
    const why = doc.nodes.has(typed) ? `is a second copy of ${typed}` : `had the id "${typed}", which this document never issued`;
    remarks.push(`<${block.kind}> ${why}, so it got the new id ${block.id}.`);
  }
  return remarks;
}

const sorted = (props: Record<string, string>) => JSON.stringify(Object.entries(props).sort(([a], [b]) => (a < b ? -1 : 1)));
const sameContent = (old: Node, block: Parsed) => old.kind === block.kind && sorted(old.props) === sorted(block.props);
