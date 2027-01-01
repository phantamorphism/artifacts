// A document type that the package doesn't know. It is made with artifacts/type and handed to serveArtifacts, and from
// then on it is like any other: agents get its commands as tools, people tick things off in the viewer, and history,
// drafts, merging and access work without a word about them here.
import { command, defineType, EditError, escape, escapeAttr, only } from "artifacts/type";
import type { Edit } from "artifacts/type";

const itemIn = (edit: Edit, id: string) => {
  const item = edit.node(id);
  if (item?.kind !== "item") throw new EditError("no_such_node", `there is no item ${id}`);
  return item;
};

export const checklist = defineType({
  name: "checklist",
  label: "Checklist",
  about: "Things to do or to bring, ticked off together.",
  icon: "M4 6l1.500 1.500L8 5M11 6h9M4 12l1.500 1.500L8 11M11 12h9M4 18l1.500 1.500L8 17M11 18h9",
  // For the card that people make a new one from. Without it the card has the icon, as the board's does.
  preview: [
    { as: "heading", d: "M18 18h48" },
    { as: "ink", d: "M18 32h12v12h-12zM18 52h12v12h-12z" },
    { as: "line", d: "M18 72h12v12h-12z" },
    { as: "text", d: "M42 38h66M42 58h88M42 78h54" },
  ],
  guide: `## A good checklist

- One thing per item, short enough to read at a glance. Start with a verb for things to do.
- Put items in the order in which people will do them. artifact_move changes the order.
- Tick something only when you know that it is done, not when it is planned.`,

  // What a document is made of. This is all that can ever be in one, whoever writes it.
  schema: {
    root: "checklist",
    elements: {
      checklist: { children: ["item"], attribute: only({ title: null }) },
      item: { text: "plain", attribute: only({ done: /^yes$/, by: null }) },
    },
  },
  start: (title) => `<checklist title="${escapeAttr(title)}"></checklist>`,
  title: (doc) => doc.nodes.get(doc.root)!.props.title ?? "",
  check: (doc) => (doc.nodes.size > 501 ? "a checklist can hold at most 500 items" : null),

  // What can be done to it. Agents get artifact_checklist_add and artifact_checklist_tick.
  commands: {
    add: command({
      description: "Add items to the end of a checklist, as one change.",
      input: { type: "object", required: ["items"], properties: { items: { anyOf: [{ type: "array", items: { type: "string", minLength: 1, maxLength: 300 }, minItems: 1, maxItems: 100 }, { type: "string", minLength: 1, maxLength: 300 }], description: "What each item says" } } },
      inView: true,
      run(edit, { items }) {
        const added = [items].flat().map((text) => edit.insert(edit.last(edit.doc.root), "item", { "#text": text.trim() }));
        return [`New items: ${added.join(", ")}.`];
      },
    }),
    tick: command({
      description: "Tick an item of a checklist off, or with done false take the tick away. The list shows who did it.",
      input: { type: "object", required: ["id"], properties: { id: { type: "string" }, done: { type: "boolean", description: "true if left out" } } },
      inView: true,
      run(edit, { id, done = true }, { by }) {
        itemIn(edit, id);
        edit.set(id, "done", done ? "yes" : null);
        edit.set(id, "by", done ? by.name : null);
      },
    }),
    clear: command({
      description: "Remove every item that is ticked off.",
      input: { type: "object" },
      run(edit) { for (const node of [...edit.doc.nodes.values()]) if (node.props.done) edit.remove(node.id); },
    }),
  },

  // What it looks like. Everything that comes out of the document is escaped, because anybody may have written it.
  view(doc) {
    const items = doc.nodes.get(doc.root)!.children.map((id) => doc.nodes.get(id)!);
    const row = ({ id, props }: (typeof items)[number]) => `<li data-id="${id}" class="${props.done ? "done" : ""}">
<button data-command="tick" data-command-input="${escapeAttr(JSON.stringify({ id, done: !props.done }))}" role="checkbox" aria-checked="${!!props.done}" aria-label="${escapeAttr(props["#text"] ?? "")}"></button>
<span data-edit="${id}" data-plain>${escape(props["#text"] ?? "")}</span>${props.by ? `<small>${escape(props.by)}</small>` : ""}</li>`;
    return `<main><h1>${escape(this.title(doc))}</h1>
<p>${items.filter((i) => i.props.done).length} of ${items.length} done</p>
<ul>${items.map(row).join("\n")}</ul>
<input data-command="add" data-command-value="items" aria-label="New item" placeholder="Add something, then press Enter"></main>`;
  },
  css: `
main{max-width:38rem;margin:0 auto}h1{font-size:1.7rem;line-height:1.2;margin:0}p{color:var(--soft);margin:.3rem 0 1.2rem}
ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:baseline;gap:.7rem;padding:.55rem 0;border-bottom:1px solid var(--line)}li span{flex:1}li small{color:var(--soft)}
button{flex:none;align-self:center;width:1.4rem;height:1.4rem;border:1.6px solid var(--soft);border-radius:5px;background:none;cursor:pointer;color:var(--bg);font:700 .9rem/1 system-ui;padding:0}
[aria-checked=true]{background:var(--ink);border-color:var(--ink)}[aria-checked=true]::before{content:"✓"}button:disabled{opacity:.6;cursor:default}
.done span{color:var(--soft);text-decoration:line-through}
input{width:100%;margin-top:1rem;padding:.6rem .7rem;font:inherit;color:inherit;background:none;border:1px solid var(--line);border-radius:7px}input:disabled{display:none}`,
});
