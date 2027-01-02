// A document: headings, text, lists and tables. No scripts and no styles, so it is safe to show and easy to merge.
import { defineType, escape, prose } from "../contract";
import { GUIDES } from "../web.gen";

const { elements, inline, nameable, named, plain, show } = prose;

export const html = defineType({
  name: "html",
  label: "Document",
  about: "A written document: headings, paragraphs, lists, tables. For anything people read.",
  guide: GUIDES["artifact-html"]!,
  icon: "M13.5 2.63H9a4.5 4.5 0 0 0-4.5 4.5v14.25h10.5a4.5 4.5 0 0 0 4.5-4.5v-8.25zM13.5 2.63v4.13a1.88 1.88 0 0 0 1.88 1.88H19.5M8.63 13.13h6.75M8.63 16.88h3.75",
  preview: [
    { as: "heading", d: "M18 20h58" },
    { as: "text", d: "M18 36h124M18 46h116M18 56h122M18 66h70" },
    { as: "text", d: "M18 84h120M18 94h96" },
  ],
  schema: { root: "article", elements, inline },
  title: (doc) => plain([...doc.nodes.values()].find((n) => n.kind === "h1")?.props["#text"] ?? ""),
  retitle(edit, title) { const h1 = [...edit.doc.nodes.values()].find((n) => n.kind === "h1"); if (h1) edit.set(h1.id, "#text", escape(title)); },
  start: (title) => `<article><h1>${escape(title)}</h1></article>`,

  check(doc) {
    const titles = [...doc.nodes.values()].filter((n) => n.kind === "h1").length;
    return titles === 1 ? null : `the document must have exactly one <h1>, this would leave ${titles}`;
  },

  named,

  // data-read: it is read from top to bottom, so beside it is who changed what, and where one is in it.
  enter: { h1: "p", h2: "p", h3: "p", h4: "p", h5: "p", h6: "p", blockquote: "p", p: "p", li: "li" },
  view: (doc) => show(doc, doc.root).replace(/^\s*<article/, "$& data-read"),
  page: (doc) => nameable(html.view(doc)),

  compares: true,

  css: `
:is(h1,h2,h3,p,li,blockquote):empty{min-height:1lh}
article{max-width:660px;margin:0 auto;padding:20px 0 40px;font-size:16.5px;line-height:27px;letter-spacing:-.003em}
h1{font:400 46px/50px var(--title);letter-spacing:-.02em;margin:0 0 16px -1px;text-wrap:balance}h2{font-size:21px;line-height:28px;font-weight:600;letter-spacing:-.018em;margin:42px 0 8px;text-wrap:balance}h3{font-size:16px;line-height:24px;font-weight:600;letter-spacing:-.01em;margin:28px 0 4px}
h1+p{font-size:19px;line-height:30px;letter-spacing:-.011em}p,ul,ol,blockquote,pre,figure{margin:0 0 14px}p,li{text-wrap:pretty}strong{font-weight:600}a{color:inherit;text-decoration-color:var(--mark);text-underline-offset:3px}a:hover{text-decoration-color:currentColor}
ul,ol{padding-inline-start:26px}li{margin:5px 0}li::marker{color:var(--mark)}ol>li::marker{color:var(--faint);font-size:14px;font-variant-numeric:tabular-nums}
table{border-collapse:collapse;width:100%;margin:18px 0;font-size:15px;line-height:22px;font-variant-numeric:tabular-nums}caption{text-align:start;color:var(--faint);padding-bottom:8px}
th,td{text-align:start;vertical-align:top;padding:9px 16px 9px 0;border-bottom:1px solid var(--line)}th{padding-top:0;font-size:13px;line-height:20px;font-weight:500;color:var(--faint);border-color:light-dark(#d5d3cf,#454440)}tr:last-child>td{border-bottom-color:transparent}td:first-child{font-weight:500}[data-number]{text-align:end;padding-inline:16px 0}
blockquote{padding-inline-start:16px;border-inline-start:2px solid var(--line);color:var(--soft)}
pre{padding:14px 16px;margin:4px 0 18px;border-radius:8px;background:var(--panel);box-shadow:inset 0 0 0 1px var(--line);overflow:auto;font:13px/21px var(--code);white-space:pre-wrap;tab-size:2}code{font-family:var(--code);font-size:.875em}:not(pre)>code{padding:.15em .35em;border-radius:4px;background:light-dark(#20100010,#f6f6f513)}pre code{font-size:1em}
img{max-width:100%;height:auto;border-radius:8px}aside{background:var(--panel);padding:14px 16px;border-radius:12px;margin:0 0 14px}aside>:last-child{margin-bottom:0}
@media(max-width:719.98px){article{padding:0 0 24px;font-size:17px}h1{font-size:36px;line-height:40px;margin-bottom:12px}h1+p{line-height:29px}h2{margin-top:34px}table{font-size:16px}}`,
});
