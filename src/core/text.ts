// Strict parser and renderer for the canonical text that agents read and edit.
//
// Canonical form: one element per line, no indentation, ID first, other attributes in alphabetical
// order. So the text of any subtree is a verbatim slice of the whole document, and an old_string
// copied from a partial read still matches.
//
// A forgiving HTML parser is the wrong tool here. It would silently repair an edit that cuts a tag
// in half, and the document would then differ from what the agent thinks it wrote.
import { attributeProblem, element } from "./schema";
import type { Schema } from "./schema";
import { EditError } from "./types";
import type { Doc, DocView, Node, Props } from "./types";

/** A parsed element, before IDs have been checked against the stored document. */
export interface Parsed {
  id: string | null;
  kind: string;
  props: Props;
  children: Parsed[];
}

const TAG = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
const ATTR = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
export const decode = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (all, dec, hex, name) => {
  if (name) return Object.hasOwn(NAMED, name) ? NAMED[name]! : all;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
export const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escapeAttr = (s: string) => escape(s).replace(/"/g, "&quot;").replace(/\n/g, "&#10;");

export function parse(schema: Schema, source: string): Parsed {
  const top: Parsed[] = [];
  const open: Parsed[] = [];
  let inline: { tag: string; at: number }[] = [];
  let pos = 0;

  const near = (at: number) => JSON.stringify(source.slice(Math.max(0, at - 30), at + 50));
  const broken = (why: string, at: number) => new EditError("broken_text", `${why}, near ${near(at)}`);
  const current = () => open[open.length - 1];
  const mode = (block = current()) => block && element(schema, block.kind)?.text;

  const addText = (text: string, at: number) => {
    if (mode()) current()!.props["#text"] += text;
    else if (text.trim()) {
      throw new EditError("schema", `text must be inside an element that holds text, not directly in <${current()?.kind ?? "the document"}>, near ${near(at)}`);
    }
  };

  while (pos < source.length) {
    const lt = source.indexOf("<", pos);
    if (lt === -1) { addText(source.slice(pos), pos); break; }
    if (lt > pos) addText(source.slice(pos, lt), pos);

    TAG.lastIndex = lt;
    const match = TAG.exec(source);
    if (!match) {
      // "a < b" is legal text. "<p clas" or "</" is a tag that an edit cut in half.
      if (/[a-zA-Z\/!]/.test(source[lt + 1] ?? "")) throw broken("not a complete tag", lt);
      addText("<", lt);
      pos = lt + 1;
      continue;
    }
    pos = TAG.lastIndex;
    const closing = match[1] === "/";
    const tag = match[2]!.toLowerCase();
    const block = element(schema, tag);
    const inlineTag = schema.inline && Object.hasOwn(schema.inline, tag) ? schema.inline[tag] : undefined;
    if (!block && !inlineTag) throw new EditError("schema", `<${tag}> is not in this document's schema, near ${near(lt)}`);

    if (closing) {
      if (block && !block.text && !block.children) continue; // <img></img> is only an odd way to write <img>
      if (inlineTag) {
        const last = inline.pop();
        if (last?.tag !== tag) throw broken(last ? `<${last.tag}> is closed by </${tag}>` : `</${tag}> closes nothing`, lt);
        addText(`</${tag}>`, lt);
      } else {
        const last = current();
        if (inline.length) throw broken(`<${inline[0]!.tag}> is never closed`, inline[0]!.at);
        if (last?.kind !== tag) throw broken(last ? `<${last.kind}> is closed by </${tag}>` : `</${tag}> closes nothing`, lt);
        if (mode(last)) last.props["#text"] = tidy(schema, tag, last.props["#text"]!);
        open.pop();
      }
      continue;
    }

    const { id, props } = attributes(match[3]!);
    if (inlineTag) {
      if (mode() !== "inline") throw new EditError("schema", `<${tag}> is only allowed inside running text, near ${near(lt)}`);
      if (id !== null) throw new EditError("schema", `only blocks have ids, <${tag}> is inline`);
      for (const [name, value] of Object.entries(props)) {
        const problem = attributeProblem(inlineTag, tag, name, value);
        if (problem) throw new EditError("schema", problem);
      }
      if (tag !== "br" && !match[4]) inline.push({ tag, at: lt });
      addText(`<${tag}${attrText(props)}>`, lt);
      continue;
    }
    const parent = current();
    if (parent && mode(parent)) throw new EditError("schema", `<${tag}> is not allowed inside <${parent.kind}>, near ${near(lt)}`);
    const node: Parsed = { id, kind: tag, props, children: [] };
    (parent ? parent.children : top).push(node);
    if (block!.text) node.props["#text"] = "";
    if (block!.text === "raw" && !match[4]) {
      const end = source.toLowerCase().indexOf(`</${tag}>`, pos);
      if (end === -1) throw broken(`<${tag}> is never closed`, lt);
      node.props["#text"] = tidy(schema, tag, source.slice(pos, end));
      pos = end + tag.length + 3;
    } else if (!match[4] && (block!.text || block!.children)) open.push(node);
  }

  if (inline.length) throw broken(`<${inline[0]!.tag}> is never closed`, inline[0]!.at);
  if (open.length) throw broken(`<${current()!.kind}> is never closed`, source.length);
  if (top.length !== 1 || top[0]!.kind !== schema.root) throw new EditError("schema", `the document must be a single <${schema.root}>`);
  return top[0]!;
}

/** Cuts inline text in two. A tag that is open there is closed in the first half and opened again in the second. */
export function cutText(text: string, at: number): [string, string] {
  const head = text.slice(0, at), open: { tag: string; name: string }[] = [];
  for (const [tag, closes, name] of head.matchAll(/<(\/?)([a-z][\w-]*)[^>]*>/gi)) { if (closes) open.pop(); else if (name !== "br") open.push({ tag, name: name! }); }
  const full = (half: string) => { for (let was = ""; was !== half;) { was = half; half = half.replace(/<([a-z][\w-]*)[^>]*><\/\1>/gi, ""); } return half; };
  return [full(head + [...open].reverse().map(({ name }) => `</${name}>`).join("")), full(open.map(({ tag }) => tag).join("") + text.slice(at))];
}

/** Inline text on its own, as a person types it into one block. Throws when it isn't valid there. */
export function parseText(schema: Schema, node: Pick<Node, "kind">, text: string): string {
  const mode = element(schema, node.kind)?.text;
  if (!mode) throw new EditError("schema", `<${node.kind}> holds no text`);
  if (mode === "raw") return tidy(schema, node.kind, text);
  if (mode === "plain") return text.trim();
  const kind = node.kind === "pre" ? "pre" : "x"; // in <pre>, spaces and line breaks stay
  const only: Schema = { root: kind, elements: { [kind]: { text: "inline" } }, inline: schema.inline };
  return parse(only, `<${kind}>${text}</${kind}>`).props["#text"]!;
}

/** The same, or null when it isn't valid. Two people's words put together can be neither's markup. */
export function validText(schema: Schema, node: Pick<Node, "kind">, text: string | null): string | null {
  if (text === null) return null;
  try { return parseText(schema, node, text); } catch { return null; }
}

function attributes(raw: string) {
  const props: Props = {};
  let id: string | null = null;
  for (const m of raw.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    const value = decode(m[2] ?? m[3] ?? m[4] ?? "");
    if (name === "id") id = value || null;
    else props[name] = value;
  }
  return { id, props };
}

function tidy(schema: Schema, kind: string, text: string): string {
  const mode = element(schema, kind)!.text;
  if (mode === "raw") return text.replace(/^[ \t]*\n/, "").replace(/\s+$/, "");
  if (kind === "pre") return text;
  const flat = text.replace(/\s+/g, " ").trim();
  return mode === "plain" ? decode(flat) : flat;
}

const attrText = (props: Props) => Object.keys(props).filter((k) => k !== "#text").sort().map((k) => ` ${k}="${escapeAttr(props[k]!)}"`).join("");

/** Whether a node is inside another, or is that node. */
export function isWithin(doc: Doc, id: string | null, ancestor: string): boolean {
  for (let at = id; at !== null; at = doc.nodes.get(at)?.parent ?? null) if (at === ancestor) return true;
  return false;
}

/** The text of one node without its children. For a container that is its opening tag. */
export function line(schema: Schema, node: Pick<Node, "id" | "kind" | "props">): string {
  const tag = `<${node.kind} id="${node.id}"${attrText(node.props)}>`;
  const mode = element(schema, node.kind)?.text;
  if (!mode) return tag;
  const text = node.props["#text"] ?? "";
  if (mode === "raw") return `${tag}\n${text}\n</${node.kind}>`;
  return `${tag}${mode === "plain" ? escape(text) : text}</${node.kind}>`;
}

export function render(schema: Schema, doc: Doc, id = doc.root): string {
  const node = doc.nodes.get(id)!;
  if (!element(schema, node.kind)?.children) return line(schema, node);
  return [line(schema, node), ...node.children.map((child) => render(schema, doc, child)), `</${node.kind}>`].join("\n");
}

export function subtree(doc: DocView, id: string): string[] {
  const found: string[] = [];
  const visit = (each: string) => { found.push(each); doc.nodes.get(each)!.children.forEach(visit); };
  visit(id);
  return found;
}
