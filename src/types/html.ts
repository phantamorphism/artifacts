// A document: headings, text, lists and tables. No scripts and no styles, so it is safe to show and easy to merge.
import { defineType, escape, prose } from "../contract";
import { GUIDES } from "../web.gen";

const { elements, inline, plain, show } = prose;

export const html = defineType({
  name: "html",
  label: "Document",
  about: "A written document: headings, paragraphs, lists, tables. For anything people read.",
  guide: GUIDES["artifact-html"]!,
  icon: "M6 4h9l4 4v12H6zM9 11h7M9 14h7M9 17h4",
  schema: { root: "article", elements, inline },
  title: (doc) => plain([...doc.nodes.values()].find((n) => n.kind === "h1")?.props["#text"] ?? ""),
  start: (title) => `<article><h1>${escape(title)}</h1></article>`,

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
});
