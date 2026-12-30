// A document: headings, text, lists and tables. No scripts and no styles, so it is safe to show and easy to merge.
import { only } from "../core/schema";
import type { Element } from "../core/schema";
import { escapeAttr } from "../core/text";
import type { Doc } from "../core/types";
import type { DocType } from "./type";

const LINK = /^(https?:|mailto:|#)/i;
const IMAGE = /^(image:[0-9a-f]{20}|data:image\/(png|jpeg|gif|webp);base64,[\w+/=]+)$/;

export const attribute = (own: Record<string, RegExp | null> = {}) => {
  const check = only({ class: null, title: null, ...own });
  return (name: string, value: string) => (name.startsWith("data-") && !/^data-(id|edit|source|follow)$/.test(name) ? null : check(name, value));
};
const FLOW = ["section", "div", "header", "footer", "aside", "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "blockquote", "pre", "ul", "ol", "table", "figure", "img", "hr"];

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
export const inline: Record<string, Element> = {
  ...each(["strong", "em", "b", "i", "u", "s", "code", "span", "sub", "sup", "small", "mark", "br"], { attribute: attribute() }),
  a: { attribute: attribute({ href: LINK }) },
};

export const html: DocType = {
  name: "html",
  about: "A written document: headings, paragraphs, lists, tables. For anything people read.",
  schema: { root: "article", elements, inline },
  title: (doc) => plain([...doc.nodes.values()].find((n) => n.kind === "h1")?.props["#text"] ?? ""),
  start: (title) => `<article><h1>${title.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</h1></article>`,

  check(doc) {
    const titles = [...doc.nodes.values()].filter((n) => n.kind === "h1").length;
    return titles === 1 ? null : `the document must have exactly one <h1>, this would leave ${titles}`;
  },

  view: (doc) => show(doc, doc.root),

  css: `
article{max-width:46rem;margin:0 auto;padding:8px 0 64px}
h1{font-size:2.1rem;line-height:1.12;margin:0 0 1.2rem;letter-spacing:-.015em}h2{font-size:1.4rem;line-height:1.25;margin:2.2rem 0 .6rem}h3{font-size:1.1rem;margin:1.6rem 0 .4rem}
p,ul,ol,blockquote,pre,figure{margin:0 0 1rem}ul,ol{padding-inline-start:1.4rem}li{margin:.3rem 0}
table{border-collapse:collapse;width:100%;margin:0 0 1.2rem}caption{text-align:start;color:var(--soft);padding-bottom:.4rem}
th,td{text-align:start;vertical-align:top;padding:.5rem .75rem .5rem 0;border-bottom:1px solid var(--line)}th{font-weight:650}
blockquote{padding-inline-start:1rem;border-inline-start:3px solid var(--line);color:var(--soft)}
pre{background:var(--panel);padding:.9rem 1rem;border-radius:6px;overflow:auto;white-space:pre-wrap}code{font-family:ui-monospace,monospace;font-size:.9em}
img{max-width:100%;height:auto}aside{background:var(--panel);padding:1rem;border-radius:6px;margin:0 0 1rem}`,
};

/** A node as it is, with everything inside it. */
export function show(doc: Doc, id: string): string {
  const { kind, props, children } = doc.nodes.get(id)!;
  const attrs = Object.entries(props).filter(([name]) => name !== "#text").map(([name, value]) => ` ${name}="${escapeAttr(value)}"`).join("");
  const text = props["#text"];
  const open = `<${kind} data-id="${id}"${text === undefined ? "" : ` data-edit="${id}"`}${attrs}>`;
  if (kind === "img" || kind === "hr") return open;
  // Links open in a new tab: the frame itself is not allowed to go anywhere.
  return `${open}${text?.replace(/<a /g, '<a target="_blank" rel="noopener noreferrer" ') ?? children.map((child) => show(doc, child)).join("\n")}</${kind}>`;
}

export function each(kinds: string[], rule: Element): Record<string, Element> {
  return Object.fromEntries(kinds.map((kind) => [kind, rule]));
}
export const plain = (inlineHtml: string) => inlineHtml.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
