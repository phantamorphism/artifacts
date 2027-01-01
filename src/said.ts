// What a change did, in words for people: 'edited “Rain: the tent is small.”, deleted “Rye rolls” and 2 more'. The
// history shows it. It is worked out once, when the change is made, because its operations can be large.
import type { DocType } from "./contract";

import { element } from "./core/schema";
import { subtree } from "./core/text";
import type { Doc, Op } from "./core/types";
import { plain } from "./prose";

/** The start of it, in one line, and no word cut in two unless it is a very long one. */
const cut = (text: string, longest = 48) => {
  const all = [...text.replace(/\s+/g, " ").trim()], start = all.slice(0, longest).join("");
  return all.length > longest ? `${(all[longest] === " " ? start : start.replace(/(?<=.{24}) \S*$/, "")).trimEnd()}…` : start;
};

export function said(type: DocType, before: Doc, after: Doc, ops: Op[]): string {
  const had = new Set<string>(), come = new Set<string>(), gone = new Set<string>(), set = new Map<string, Set<string>>();
  for (const op of ops) {
    const [then, now] = [before.nodes.has(op.id), after.nodes.has(op.id)];
    if (then && !now) gone.add(op.id);
    if (!then && now) come.add(op.id);
    if (then && now && op.op === "set") set.set(op.id, (set.get(op.id) ?? new Set()).add(op.prop));
    if (then && now && op.op === "move") had.add(op.id);
  }
  const edited = (id: string) => (id === after.root && [...set.get(id)!].every((prop) => prop === "title") ? "the title" : nameOf(type, after, id, before));
  return [
    list("edited", [...set.keys()], edited),
    list("added", outer(come, after), (id) => nameOf(type, after, id)),
    list("moved", [...had].filter((id) => !set.has(id)), (id) => nameOf(type, after, id)),
    gone.size > 0 && `deleted ${saidGone(type, before, after, gone)}`,
  ].filter(Boolean).join(", ");
}
/** What a change takes away: '“Rye rolls” and 2 more'. */
export const saidGone = (type: DocType, before: Doc, after: Doc, ids: Iterable<string>) => list("", outer(new Set([...ids].filter((id) => before.nodes.has(id) && !after.nodes.has(id))), before), (id) => nameOf(type, before, id));

/** What is in something that came or went isn't named by itself. */
const outer = (ids: Set<string>, doc: Doc) => [...ids].filter((id) => !ids.has(doc.nodes.get(id)!.parent ?? ""));
const list = (did: string, ids: string[], name: (id: string) => string) =>
  ids.length === 0 ? "" : `${did}${did && " "}${ids.length === 2 ? ids.map(name).join(" and ") : name(ids[0]!) + (ids.length > 1 ? ` and ${ids.length - 1} more` : "")}`;

/** By what the type calls it, by the first words in it, or by what kind of thing it is. then: where to look when there are no words in it now. */
function nameOf(type: DocType, doc: Doc, id: string, then?: Doc): string {
  try { const own = type.named?.(doc, id); if (own) return cut(own, 100); } catch { /* the type's mistake. It is in the server's log, and no reason to refuse the change */ }
  for (const each of subtree(doc, id)) {
    const { kind, props } = doc.nodes.get(each)!, text = element(type.schema, kind)?.text;
    if (text === "raw" && each === id) return `the ${kind}`;
    const words = text === "raw" ? "" : cut(text === "inline" ? plain(props["#text"] ?? "") : props["#text"] ?? "") || cut(props.title ?? props.alt ?? "");
    if (words) return `“${words}”`;
  }
  if (then?.nodes.has(id)) return nameOf(type, then, id);
  const { kind } = doc.nodes.get(id)!;
  return id === doc.root ? "the whole" : `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind === "img" ? "picture" : kind}`;
}
