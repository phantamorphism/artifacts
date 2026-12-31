// A document type with a viewer of its own: notes on a board that people drag around. HTML and CSS can't do that, so
// the type brings a script for the browser. The rest is as in checklist.ts, and history, drafts, merging and access
// work without a word about them here either.
import { command, defineType, EditError, escape, escapeAttr, only } from "artifacts/type";
import script from "./board.viewer.js"; // as text, see rules in wrangler.jsonc

const PLACE = /^(100|\d{1,2})$/;
const place = { type: "integer", minimum: 0, maximum: 100 } as const;

export const board = defineType({
  name: "board",
  label: "Board",
  about: "Short notes on a board, to sort and group together.",
  icon: "M4 4h16v16H4zM7 7h5v5H7zM14 13h3v4h-3z",
  guide: `## A good board

- One thought per note, in a few words.
- x and y go from 0 to 100, from the left and from the top. Put notes that belong together near each other, and leave about 20 between groups.
- Move only what you have a reason to move. People remember where things are.`,

  schema: {
    root: "board",
    elements: {
      board: { children: ["note"], attribute: only({ title: null }) },
      note: { text: "plain", attribute: only({ x: PLACE, y: PLACE }) },
    },
  },
  start: (title) => `<board title="${escapeAttr(title)}"></board>`,
  title: (doc) => doc.nodes.get(doc.root)!.props.title ?? "",
  check: (doc) => (doc.nodes.size > 201 ? "a board can hold at most 200 notes" : null),

  commands: {
    add: command({
      description: "Put a new note on a board.",
      input: { type: "object", required: ["text"], properties: { text: { type: "string", minLength: 1, maxLength: 200 }, x: place, y: place } },
      inView: true,
      run(edit, { text, x = 50, y = 50 }) { return [`New note: ${edit.insert(edit.last(edit.doc.root), "note", { "#text": text.trim(), x: String(x), y: String(y) })}.`]; },
    }),
    move: command({
      description: "Move a note to another place on its board.",
      input: { type: "object", required: ["id", "x", "y"], properties: { id: { type: "string" }, x: place, y: place } },
      inView: true, // the viewer asks for this, in the name of whoever drags
      run(edit, { id, x, y }) {
        if (edit.node(id)?.kind !== "note") throw new EditError("no_such_node", `there is no note ${id}`);
        edit.set(id, "x", String(x));
        edit.set(id, "y", String(y));
      },
    }),
  },

  // The viewer gets the notes and draws them. It is trusted like the rest of the type, and what is in the notes isn't.
  viewer: {
    script,
    compares: true, // it can draw what a draft changes: see now.before in the script
    data: (doc) => ({ notes: doc.nodes.get(doc.root)!.children.map((id) => { const { "#text": text = "", x = "0", y = "0" } = doc.nodes.get(id)!.props; return { id, text, x: Number(x), y: Number(y) }; }) }),
  },
  // For whoever reads it without a browser, and in the place of the viewer if that ever fails.
  view(doc) {
    return `<h1>${escape(this.title(doc))}</h1><ul>${doc.nodes.get(doc.root)!.children.map((id) => `<li data-id="${id}">${escape(doc.nodes.get(id)!.props["#text"] ?? "")}</li>`).join("")}</ul>`;
  },
  css: `
#viewer{display:grid;grid-template-rows:1fr auto;gap:14px;height:calc(100vh - 56px);min-height:320px}
.notes{position:relative;background:var(--panel);border-radius:10px}
.note{position:absolute;max-width:13rem;padding:.7rem .9rem;font:inherit;text-align:start;color:inherit;background:light-dark(#fff3c9,#4a3d14);border:0;border-radius:4px;box-shadow:0 1px 4px #0003;overflow-wrap:anywhere;touch-action:none;user-select:none}
.movable .note{cursor:grab}
.note.new{outline:3px solid light-dark(#2b8a3e,#69db7c)}.note.changed{outline:3px solid light-dark(#1c7ed6,#74c0fc)}
.note.old{background:none;border:2px dashed var(--soft);box-shadow:none;opacity:.7}.note.gone{text-decoration:line-through}.note del{display:block;opacity:.7}
#viewer input{padding:.6rem .7rem;font:inherit;color:inherit;background:none;border:1px solid var(--line);border-radius:7px}#viewer input[hidden]{display:none}`,
});
