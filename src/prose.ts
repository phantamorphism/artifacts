// Written text: headings, paragraphs, lists, tables, pictures. The written document is made of it and slides use it
// too, and any other type may, so that text looks, reads and is edited the same way wherever it appears.
import { only } from "./core/schema";
import type { Element } from "./core/schema";
import { escapeAttr } from "./core/text";
import type { DocView } from "./core/types";

const LINK = /^(https?:|mailto:|#)/i;
const IMAGE = /^(image:[0-9a-f]{20}|data:image\/(png|jpeg|gif|webp);base64,[\w+/=]+)$/;
/** These mean something to the frame, so only a type's own view may set them. */
const OURS = /^data-(id|edit|source|follow|stand-in|command|command-\w+)$/;

/** Allows class, title, data-* and whatever else is named. */
export const attribute = (own: Record<string, RegExp | null> = {}) => {
  const check = only({ class: null, title: null, ...own });
  return (name: string, value: string) => (name.startsWith("data-") && !OURS.test(name) ? null : check(name, value));
};
const FLOW = ["section", "div", "header", "footer", "aside", "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "blockquote", "pre", "ul", "ol", "table", "figure", "img", "hr"];

/** Blocks. */
export const elements: Record<string, Element> = {
  ...each(["article", "section", "div", "header", "footer", "aside"], { children: FLOW, attribute: attribute() }),
  ...each(["h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre", "li", "caption", "figcaption"], { text: "inline", attribute: attribute() }),
  ul: { children: ["li"], attribute: attribute() },
  ol: { children: ["li"], attribute: attribute({ start: /^\d+$/ }) },
  table: { children: ["caption", "thead", "tbody", "tr"], attribute: attribute() },
  ...each(["thead", "tbody"], { children: ["tr"], attribute: attribute() }),
  tr: { children: ["th", "td"], attribute: attribute() },
  ...each(["th", "td"], { text: "inline", attribute: attribute({ colspan: /^\d+$/, rowspan: /^\d+$/, scope: /^(row|col)$/ }) }),
  figure: { children: ["img", "figcaption"], attribute: attribute() },
  img: { attribute: attribute({ src: IMAGE, alt: null, width: /^\d+$/, height: /^\d+$/ }) },
  hr: { attribute: attribute() },
};
/** Inside running text. */
export const inline: Record<string, Element> = {
  ...each(["strong", "em", "b", "i", "u", "s", "code", "span", "sub", "sup", "small", "mark", "br"], { attribute: attribute() }),
  a: { attribute: attribute({ href: LINK }) },
};

/** A node of the kinds above as HTML, with everything inside it, ready for people to type in. */
export function show(doc: DocView, id: string): string {
  const { kind, props, children } = doc.nodes.get(id)!;
  const attrs = Object.entries(props).filter(([name]) => name !== "#text").map(([name, value]) => ` ${name}="${escapeAttr(value)}"`).join("");
  const text = props["#text"];
  const open = `<${kind} data-id="${id}"${text === undefined ? "" : ` data-edit="${id}"`}${attrs}>`;
  if (kind === "img" || kind === "hr") return open;
  // Links open in a new tab: the frame itself is not allowed to go anywhere.
  return `${open}${text?.replace(/<a /g, '<a target="_blank" rel="noopener noreferrer" ') ?? children.map((child) => show(doc, child)).join("\n")}</${kind}>`;
}

/** What the viewer calls a document that somebody made without saying a title. */
const UNTITLED = "Untitled";
/** For a type's page: a first heading that only says that stands in for one, so whoever goes there types their own and has nothing to delete. */
export const nameable = (html: string): string => html.replace(new RegExp(`(<h1 data-id="[^"]*" data-edit="[^"]*")([^>]*>${UNTITLED}</h1>)`), `$1 data-stand-in="${UNTITLED}"$2`);

/** What people call a cell: by what it says, and by what its row is about, because "70" alone could be anything. Everything else goes by its own words. */
export function named(doc: DocView, id: string): string | undefined {
  const { kind, parent, props } = doc.nodes.get(id)!, [first] = (parent && doc.nodes.get(parent)!.children) || [];
  if (kind !== "td" || first === id) return undefined;
  const text = plain(props["#text"] ?? ""), row = plain(doc.nodes.get(first!)!.props["#text"] ?? "");
  return text && row ? `“${text.slice(0, 40)}” in the row “${row.slice(0, 40)}”` : undefined;
}

function each(kinds: string[], rule: Element): Record<string, Element> {
  return Object.fromEntries(kinds.map((kind) => [kind, rule]));
}
/** Inline text without its tags. */
export const plain = (inlineHtml: string) => inlineHtml.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
