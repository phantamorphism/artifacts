// What a document type may contain. One Schema per type; the parser, the renderer and the checks all read it.
import { EditError } from "./types";
import type { Doc, Node, NodeView } from "./types";

export interface Element {
  /** Elements allowed directly inside. An element has children or text, not both. */
  children?: string[];
  /**
   * inline: text with inline markup, kept as typed.
   * plain:  text only, stored decoded.
   * raw:    code, stored exactly, up to its closing tag.
   */
  text?: "inline" | "plain" | "raw";
  /** Why this attribute is not allowed, or null when it is. No function means no attributes. */
  attribute?: (name: string, value: string) => string | null;
}

export interface Schema {
  root: string;
  elements: Record<string, Element>;
  /** Inline tags allowed inside "inline" text, with the same attribute check. */
  inline?: Record<string, Element>;
}

export const element = (schema: Schema, kind: string): Element | undefined =>
  Object.hasOwn(schema.elements, kind) ? schema.elements[kind] : undefined;

/** Checks one node against its parent and its own rules. */
export function nodeProblem(schema: Schema, doc: Doc, node: Node): string | null {
  const own = element(schema, node.kind);
  if (!own) return `<${node.kind}> is not in this document's schema (allowed: ${Object.keys(schema.elements).join(", ")})`;
  const parent = node.parent === null ? null : doc.nodes.get(node.parent)!;
  if (!parent && node.kind !== schema.root) return `the document must be a single <${schema.root}>`;
  const allowed = parent && element(schema, parent.kind)?.children;
  if (parent && !allowed?.includes(node.kind)) {
    return `<${node.kind}> is not allowed directly inside <${parent.kind}>` + (allowed ? ` (allowed: ${allowed.join(", ")})` : "");
  }
  for (const [name, value] of Object.entries(node.props)) {
    if (name === "#text") continue;
    const problem = attributeProblem(own, node.kind, name, value);
    if (problem) return problem;
  }
  return null;
}

export function attributeProblem(own: Element, kind: string, name: string, value: string): string | null {
  return own.attribute ? own.attribute(name, value) : `<${kind}> takes no attributes, not even "${name}"`;
}

/** Only these names, each with an optional pattern for the value. */
export function only(rules: Record<string, RegExp | null>): (name: string, value: string) => string | null {
  return (name, value) => {
    if (!Object.hasOwn(rules, name)) return `the attribute "${name}" is not allowed here (allowed: ${Object.keys(rules).join(", ") || "none"})`;
    const pattern = rules[name];
    return pattern && !pattern.test(value) ? `"${value.slice(0, 60)}" is not a valid ${name}` : null;
  };
}

export function required(node: NodeView, ...names: string[]): void {
  for (const name of names) if (!node.props[name]) throw new EditError("schema", `<${node.kind} id="${node.id}"> needs the attribute "${name}"`);
}
