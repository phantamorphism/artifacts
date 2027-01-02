// A presentation. Slides are nodes, so two people and their agents can work on different ones, reorder them by ID and
// merge a rewrite, without a tool of its own: the text tools and artifact_move do it all.
//
// The author says what is on a slide and picks a layout. How it looks belongs to the deck, so slides made by different
// agents still look like one presentation. Text grows with the slide, so it breaks the same way on every screen.
import { defineType, escape, escapeAttr, only, prose, subtree } from "../contract";
import type { Node } from "../contract";
import { GUIDES } from "../web.gen";

const { attribute, elements, inline, nameable, named, plain, show } = prose;
const LAYOUTS = ["title", "text", "columns", "picture", "quote"];
const LOOKS = ["plain", "night", "paper", "bold"];
const PARTS = ["h1", "h2", "h3", "p", "ul", "ol", "table", "blockquote", "pre", "figure", "img"];
const MAX_WORDS = 90, MAX_LINES = 9;

export const slides = defineType({
  name: "slides",
  label: "Slides",
  about: "A presentation: slides with a title, a few points, columns, pictures and speaker notes.",
  guide: GUIDES["artifact-slides"]!,
  icon: "M2.25 3.38h19.5M4.13 3.38v12.75h12a3.75 3.75 0 0 0 3.75-3.75v-9M12 16.13v2.25M7.88 21.38 12 18.38l4.13 3",
  preview: [
    { as: "panel", d: "M10 14h26v18h-26zM10 38h26v18h-26zM10 62h26v18h-26z" },
    { as: "line", d: "M10 14h26v18h-26zM48 14h102v66h-102z" },
    { as: "heading", d: "M62 36h50" },
    { as: "text", d: "M62 50h72M62 60h54" },
    { as: "text", d: "M48 92h64" },
  ],
  presents: true,
  schema: {
    root: "deck",
    elements: {
      ...Object.fromEntries(["h1", "h2", "h3", "p", "ul", "ol", "li", "table", "caption", "thead", "tbody", "tr", "th", "td", "blockquote", "pre", "figure", "figcaption", "img"].map((kind) => [kind, elements[kind]!])),
      deck: { children: ["slide"], attribute: only({ title: null, look: new RegExp(`^(${LOOKS.join("|")})$`), accent: /^#[0-9a-f]{6}$/i }) },
      slide: { children: [...PARTS, "column", "notes"], attribute: only({ layout: new RegExp(`^(${LAYOUTS.join("|")})$`) }) },
      column: { children: PARTS, attribute: attribute() },
      notes: { text: "inline" },
    },
    inline,
  },
  title: (doc) => doc.nodes.get(doc.root)?.props.title ?? "",
  start: (title) => `<deck title="${escapeAttr(title)}"><slide layout="title"><h1>${escape(title)}</h1></slide></deck>`,

  check(doc) {
    for (const node of doc.nodes.values()) {
      if (node.kind !== "slide") continue;
      const has = (kind: string) => node.children.filter((c) => doc.nodes.get(c)!.kind === kind).length;
      if (has("column") && node.props.layout !== "columns") return `slide ${node.id} has columns, so it needs layout="columns"`;
      if (has("column") > 3) return `slide ${node.id} has more than three columns`;
      if (has("notes") > 1) return `slide ${node.id} has more than one <notes>`;
    }
    return null;
  },

  named,

  /** Nobody who writes markup sees that a slide is full, so say it when it probably is. */
  follow(_before, edit) {
    const slideOf = (id: string): Node | undefined => { const node = edit.node(id); return !node || node.kind === "slide" ? node : node.parent === null ? undefined : slideOf(node.parent); };
    const touched = new Set(edit.ops.filter((op) => op.op !== "delete").map((op) => slideOf(op.id)).filter((n) => n?.kind === "slide"));
    return [...touched].flatMap((slide) => {
      const parts = subtree(edit.doc, slide!.id).map((id) => edit.node(id)!).filter((n) => n.kind !== "notes" && n.props["#text"]);
      const words = parts.reduce((sum, n) => sum + plain(n.props["#text"]!).split(/\s+/).length, 0);
      const across = slide!.children.filter((c) => edit.node(c)!.kind === "column").length || 1;
      const lines = parts.filter((n) => n.kind !== "td" && n.kind !== "th").length / across;
      return words > MAX_WORDS || lines > MAX_LINES ? [`Slide ${slide!.id} holds ${words} words in ${parts.length} blocks. That is probably more than fits. Split it, or move detail into its notes.`] : [];
    });
  },

  page: (doc) => nameable(slides.view(doc)),
  view(doc) {
    const { look = "plain", accent } = doc.nodes.get(doc.root)!.props;
    const all = doc.nodes.get(doc.root)!.children.map((id, i) => {
      const { props, children } = doc.nodes.get(id)!;
      const notes = children.find((c) => doc.nodes.get(c)!.kind === "notes");
      const isColumn = (c?: string) => c !== undefined && doc.nodes.get(c)!.kind === "column";
      const parts = children.filter((c) => c !== notes);
      // Columns next to each other share a box, so that they stand side by side whatever else is on the slide.
      const body = parts.map((c, i) => (!isColumn(c) ? show(doc, c)
        : `${isColumn(parts[i - 1]) ? "" : '<div class="columns">\n'}${show(doc, c).replace(/^<column/, '<div class="column"').replace(/<\/column>$/, "</div>")}${isColumn(parts[i + 1]) ? "" : "\n</div>"}`));
      return `<div class="page" data-id="${id}">
<section class="slide ${props.layout ?? "text"}" data-id="${id}" data-slide data-fit>
${body.join("\n")}
<small class="n">${i + 1}</small>
</section>
${notes ? `<p class="notes" data-id="${notes}" data-edit="${notes}">${doc.nodes.get(notes)!.props["#text"] ?? ""}</p>` : ""}
</div>`;
    });
    return `<main class="deck ${look}"${accent ? ` style="--accent:${accent}"` : ""}>\n${all.join("\n") || "<p>There are no slides yet.</p>"}\n</main>`;
  },

  compares: true,

  css: `
html,body{background:light-dark(#f9f8f6,#1c1c1a)}body{padding:clamp(12px,2.5vw,24px) clamp(12px,2.5vw,24px) calc(24px + var(--room,0px))}
.deck{--accent:#1f5fd0;--paper:#fff;--text:#151a21;--quiet:#5a6470;--rule:#d9dee4;max-width:920px;margin:0 auto;display:grid;gap:clamp(16px,2.5vw,24px)}
.deck.night{--accent:#7fb0ff;--paper:#11161d;--text:#f1f4f7;--quiet:#a3aeba;--rule:#313b47}
.deck.paper{--accent:#a4441c;--paper:#f8f3ea;--text:#2b2420;--quiet:#75685e;--rule:#ddd1c0}
.deck.bold{--accent:#ffd23f;--paper:#1b2a6b;--text:#fff;--quiet:#c0caf0;--rule:#40509a}
.page{container-type:inline-size;min-width:0}
.slide{aspect-ratio:16/9;overflow:hidden;position:relative;font-size:2.6cqw;line-height:1.4;padding:5.2cqw 6cqw;background:var(--paper);color:var(--text);border-radius:8px;box-shadow:0 0 0 1px light-dark(#1f180014,#fffaed14);display:flex;flex-direction:column;gap:1.5cqw}
.slide>*,.column>*{margin:0;flex:none}.slide .n{position:absolute;right:2.4cqw;bottom:1.8cqw;font-size:1.3cqw;color:var(--quiet)}
.slide h1{font-size:5.6cqw;line-height:1.06;letter-spacing:-.022em;font-weight:720;text-wrap:balance}
.slide h2{font-size:3.9cqw;line-height:1.12;letter-spacing:-.016em;font-weight:690;text-wrap:balance;padding-bottom:.7cqw}
.slide h3{font-size:2.75cqw;line-height:1.25;color:var(--accent)}
.slide ul,.slide ol{padding-inline-start:1.25em;display:grid;gap:.42em}.slide li::marker{color:var(--accent)}
.slide a{color:var(--accent)}.slide code{font-family:var(--code);font-size:.88em}.slide pre{font:1.75cqw/1.45 var(--code);background:color-mix(in srgb,var(--text) 7%,transparent);padding:1.6cqw 2cqw;border-radius:.6cqw;white-space:pre-wrap}
.slide table{border-collapse:collapse;width:100%;font-size:2.05cqw;font-variant-numeric:tabular-nums}.slide caption{text-align:start;color:var(--quiet)}
.slide th,.slide td{text-align:start;vertical-align:top;padding:.85cqw 1.6cqw .85cqw 0;border-bottom:1px solid var(--rule)}.slide th{font-weight:680}
.slide blockquote{padding-inline-start:2cqw;border-inline-start:.45cqw solid var(--accent)}
.slide img,.slide figure{min-height:0;min-width:0;max-width:100%}.slide>img,.column>img,.slide>figure{flex:1 1 0;object-fit:contain;object-position:left center}.slide figure{display:flex;flex-direction:column;gap:.8cqw;margin:0}.slide figure img{flex:1 1 0;min-height:0;object-fit:contain;object-position:left center}.slide figcaption{color:var(--quiet);font-size:1.7cqw}
.slide.title{justify-content:flex-end;padding-bottom:7.5cqw}.slide.title h1{font-size:7.6cqw;max-width:15ch}.slide.title p{font-size:2.8cqw;color:var(--quiet);max-width:34ch}.slide.title::before{content:"";position:absolute;left:6cqw;top:5.6cqw;width:9cqw;height:.8cqw;background:var(--accent)}
.slide .columns{flex:1 1 0;min-height:0;display:flex;gap:4cqw}.slide .column{flex:1 1 0;min-width:0;min-height:0;display:flex;flex-direction:column;gap:1.2cqw}
.slide.picture{padding-inline-end:55cqw;justify-content:center}.slide.picture>img,.slide.picture>figure{position:absolute;right:0;top:0;width:50%;height:100%;max-width:none}.slide.picture>img,.slide.picture>figure img{object-fit:cover;object-position:center}.slide.picture>figure img{width:100%}
.slide.picture figcaption{position:absolute;right:0;bottom:0;background:var(--paper);padding:.6cqw 1.2cqw}.slide.picture .n{right:auto;left:6cqw}
.slide.quote{justify-content:center}.slide.quote blockquote{border:0;padding:0;font-size:4.5cqw;line-height:1.2;letter-spacing:-.015em;font-weight:600;max-width:24ch;text-wrap:balance}.slide.quote p{color:var(--accent);font-weight:600}
.notes{margin:0;padding:8px 2px 0;max-width:60ch;color:var(--faint);font-size:12px;line-height:18px}.notes::before{content:"Notes: ";font-weight:500}
.presenting,.presenting body{padding:0;background:#000;overflow:hidden;cursor:default}.presenting .deck{display:block;max-width:none}.presenting .page{display:none}.presenting .page:has([data-now]){display:block;width:min(100vw,177.78vh);margin:calc((100dvh - min(56.25vw,100dvh))/2) auto 0}
.presenting [data-now]{border-radius:0;box-shadow:none}.presenting .notes{display:none}`,
});
