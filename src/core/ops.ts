// Applying operations, and finding the operations that turn one document into another.
import type { Content, Doc, Node, Op, Place, Props } from "./types";

export const placeOf = (doc: Doc, id: string): Place => {
  const parent = doc.nodes.get(id)!.parent;
  if (parent === null) return { parent, after: null };
  const siblings = doc.nodes.get(parent)!.children;
  return { parent, after: siblings[siblings.indexOf(id) - 1] ?? null };
};
export const contentOf = (node: Node): Content => ({ kind: node.kind, props: node.props });
export const emptyDoc = (): Doc => ({ root: "", nodes: new Map() });

/** Applies ops in order and returns a new document. Used for live edits and to replay the log. */
export function apply(doc: Doc, ops: Op[], seq: number): Doc {
  const next = { root: doc.root, nodes: new Map(doc.nodes) };
  for (const op of ops) applyTo(next, op, seq);
  return next;
}

/** Applies one op in place. Nodes are replaced, never changed, so older documents that share them stay intact. */
export function applyTo(doc: Doc, op: Op, seq: number): void {
  const { nodes } = doc;
  const change = (id: string, patch: Partial<Node>) => {
    const node = nodes.get(id);
    if (!node) throw new Error(`op on missing node ${id}`);
    nodes.set(id, { ...node, ...patch });
  };
  const detach = (id: string) => {
    const parent = nodes.get(id)?.parent;
    if (parent) change(parent, { children: nodes.get(parent)!.children.filter((c) => c !== id) });
  };
  const attach = (id: string, { parent, after }: Place) => {
    if (parent === null) { doc.root = id; return; }
    const siblings = [...(nodes.get(parent)?.children ?? [])];
    const index = after === null ? 0 : siblings.indexOf(after) + 1;
    if (after !== null && index === 0) throw new Error(`${after} is not in ${parent}`);
    siblings.splice(index, 0, id);
    change(parent, { children: siblings });
  };

  if (op.op === "insert") {
    const { id, parent, kind, props } = op;
    nodes.set(id, { id, parent, children: [], kind, props, version: seq, created: seq });
    attach(id, op);
  } else if (op.op === "set") {
    if (op.prop === "#kind") change(op.id, { kind: op.value!, version: seq });
    else {
      const { [op.prop]: _, ...rest } = nodes.get(op.id)?.props ?? {};
      change(op.id, { props: op.value === null ? rest : { ...rest, [op.prop]: op.value }, version: seq });
    }
  } else if (op.op === "move") {
    detach(op.id);
    change(op.id, { parent: op.parent, version: seq });
    attach(op.id, op);
  } else {
    detach(op.id);
    nodes.delete(op.id);
  }
}

/** The fewest operations that turn one document into another. Nodes are matched by ID only, never by similarity. */
export function diff(from: Doc, to: Doc): Op[] {
  const ops: Op[] = [];
  const visit = (id: string) => {
    const old = from.nodes.get(id);
    const now = to.nodes.get(id)!;
    if (old) ops.push(...changes(old, now));
    const inPlace = longestInOrder(now.children, old?.children ?? []);
    let after: string | null = null;
    for (const child of now.children) {
      const place: Place = { parent: id, after };
      if (!from.nodes.has(child)) ops.push({ op: "insert", id: child, ...place, ...contentOf(to.nodes.get(child)!) });
      else if (!inPlace.has(child)) ops.push({ op: "move", id: child, ...place, was: placeOf(from, child) });
      after = child;
    }
    now.children.forEach(visit);
  };
  visit(to.root);

  // Deletes go last and children first, so anything moved out of a deleted section is already safe.
  const remove = (id: string) => {
    const node = from.nodes.get(id)!;
    node.children.forEach(remove);
    if (!to.nodes.has(id)) ops.push({ op: "delete", id, was: { ...placeOf(from, id), ...contentOf(node) } });
  };
  remove(from.root);
  return ops;
}

function changes(old: Node, now: Node): Op[] {
  const ops: Op[] = [];
  if (old.kind !== now.kind) ops.push({ op: "set", id: old.id, prop: "#kind", value: now.kind, was: old.kind });
  for (const prop of new Set([...Object.keys(old.props), ...Object.keys(now.props)])) {
    const [was, value] = [get(old.props, prop), get(now.props, prop)];
    if (was !== value) ops.push({ op: "set", id: old.id, prop, value, was });
  }
  return ops;
}

export const get = (props: Props, name: string): string | null => (Object.hasOwn(props, name) ? props[name]! : null);

/** The largest set of children that kept their relative order. Only the others count as moved. */
function longestInOrder(now: string[], before: string[]): Set<string> {
  const position = new Map(before.map((id, i) => [id, i]));
  const items = now.filter((id) => position.has(id)).map((id) => ({ id, at: position.get(id)! }));
  const tails: number[] = []; // tails[k] = index of the smallest last item of a run of length k + 1
  const previous: number[] = [];
  items.forEach((item, i) => {
    let k = tails.findIndex((t) => items[t]!.at >= item.at);
    if (k === -1) k = tails.length;
    previous[i] = k > 0 ? tails[k - 1]! : -1;
    tails[k] = i;
  });
  const result = new Set<string>();
  for (let i = tails.at(-1) ?? -1; i !== -1; i = previous[i]!) result.add(items[i]!.id);
  return result;
}

/** A document being changed step by step. Tools of a document type use this to collect their operations. */
export class Edit {
  readonly ops: Op[] = [];
  readonly doc: Doc;
  /** Nodes changed in a way that is right only if their author knew what they held. All but those that were only added to. */
  private readonly known = new Set<string>();
  /** freshId hears where the new node goes, for whoever needs the same ID for the same place every time. */
  constructor(from: Doc, private readonly freshId: (parent: string | null, kind: string) => string) { this.doc = { root: from.root, nodes: new Map(from.nodes) }; }

  node(id: string): Node | undefined { return this.doc.nodes.get(id); }
  insert(place: Place, kind: string, props: Props, id = this.freshId(place.parent, kind)): string {
    return this.run({ op: "insert", id, ...place, kind, props });
  }
  set(id: string, prop: string, value: string | null): void {
    const was = get(this.node(id)!.props, prop);
    if (was !== value) this.run({ op: "set", id, prop, value, was });
  }
  /** Makes it another kind of element. It stays the same node, with its ID, its history and what is inside it. */
  rename(id: string, kind: string): void {
    const was = this.node(id)!.kind;
    if (was !== kind) this.run({ op: "set", id, prop: "#kind", value: kind, was });
  }
  /** Adds to a number. Right whatever it is now, so nobody has to have read it, and two who do it at once both count. */
  add(id: string, prop: string, by: number): void {
    const was = get(this.node(id)!.props, prop);
    const value = String(Number(was ?? 0) + by);
    if (was !== value) this.write({ op: "set", id, prop, value, was });
  }
  move(id: string, place: Place): void {
    const was = placeOf(this.doc, id);
    if (was.parent !== place.parent || was.after !== place.after) this.run({ op: "move", id, ...place, was });
  }
  /** Removes a node and everything inside it. */
  remove(id: string): void {
    const node = this.node(id);
    if (!node) return;
    [...node.children].forEach((child) => this.remove(child));
    this.run({ op: "delete", id, was: { ...placeOf(this.doc, id), ...contentOf(node) } });
  }
  last(parent: string): Place { return { parent, after: this.node(parent)!.children.at(-1) ?? null }; }

  run(op: Op): string {
    this.known.add(op.id);
    return this.write(op);
  }
  /** Whether an agent has to have read this node for what was done to it here. */
  mustRead(id: string): boolean { return this.known.has(id); }

  private write(op: Op): string {
    applyTo(this.doc, op, 0);
    this.ops.push(op);
    return op.id;
  }
}
