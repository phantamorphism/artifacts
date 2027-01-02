// A diagram: shapes with a position, and arrows between them. Agents can't see it, so the type does the parts
// that need eyes: it sizes shapes to their text, places new ones, arranges the whole, and reports overlaps.
import { command, defineType, EditError, escape, escapeAttr, only, required } from "../contract";
import type { Doc, Edit, Input, Node, OnShow, Props } from "../contract";
import { GUIDES } from "../web.gen";

const SHAPES = ["box", "round", "ellipse", "diamond", "cylinder", "note"] as const;
const COLORS = ["plain", "blue", "green", "yellow", "red", "purple"] as const;
const PAIR = /^-?\d{1,5},-?\d{1,5}$/;
const MAX_SHAPES = 1000, SHOW_OVERLAPS = 8;
const GAP = { x: 112, y: 56 };

const DIAMOND = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polygon points="50,1 99,50 50,99 1,50" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;

interface Box { x: number; y: number; w: number; h: number }

const text = { type: "string" } as const satisfies Input;
const shapeKind = { type: "string", enum: SHAPES } as const satisfies Input;
const color = { type: "string", enum: COLORS } as const satisfies Input;
const pairOf = { type: "string", pattern: PAIR.source } as const satisfies Input;
const line = { type: "string", enum: ["solid", "dashed"] } as const satisfies Input;

export const diagram = defineType({
  name: "diagram",
  label: "Diagram",
  about: "Shapes joined by arrows: flows, architectures, org charts, state machines.",
  guide: GUIDES["artifact-diagram"]!,
  icon: "M3.83 9.15h1.8a1.95 1.95 0 0 1 1.95 1.95v1.8a1.95 1.95 0 0 1-1.95 1.95h-3.75v-3.75a1.95 1.95 0 0 1 1.95-1.95zM18.38 2.78h1.8a1.95 1.95 0 0 1 1.95 1.95v1.8a1.95 1.95 0 0 1-1.95 1.95h-3.75v-3.75a1.95 1.95 0 0 1 1.95-1.95zM18.38 15.52h1.8a1.95 1.95 0 0 1 1.95 1.95v1.8a1.95 1.95 0 0 1-1.95 1.95h-3.75v-3.75a1.95 1.95 0 0 1 1.95-1.95zM7.57 12h4.2M16.42 5.63h-1.8a2.85 2.85 0 0 0-2.85 2.85v7.05a2.85 2.85 0 0 0 2.85 2.85h1.8",
  preview: [
    { as: "line", d: "M58 50h18M76 50v-24h20M76 50v24h20" },
    { as: "ink", d: "M104 26l-8 -4v8zM104 74l-8 -4v8z" },
    { as: "ink", d: "M18 36h34a6 6 0 0 1 6 6v16a6 6 0 0 1-6 6h-34a6 6 0 0 1-6-6v-16a6 6 0 0 1 6-6z" },
    { as: "line", d: "M110 12h32a6 6 0 0 1 6 6v16a6 6 0 0 1-6 6h-32a6 6 0 0 1-6-6v-16a6 6 0 0 1 6-6zM110 60h32a6 6 0 0 1 6 6v16a6 6 0 0 1-6 6h-32a6 6 0 0 1-6-6v-16a6 6 0 0 1 6-6z" },
    { as: "text", d: "M116 26h20M116 74h20" },
  ],
  schema: {
    root: "diagram",
    elements: {
      diagram: { children: ["shape", "arrow"], attribute: only({ title: null }) },
      shape: { text: "plain", attribute: only({ kind: new RegExp(`^(${SHAPES.join("|")})$`), color: new RegExp(`^(${COLORS.join("|")})$`), at: PAIR, size: PAIR }) },
      arrow: { text: "plain", attribute: only({ from: null, to: null, line: /^(solid|dashed)$/ }) },
    },
  },
  title: (doc) => doc.nodes.get(doc.root)?.props.title ?? "",
  start: (title) => `<diagram title="${escapeAttr(title)}"></diagram>`,

  check(doc) {
    if (shapesOf(doc).length > MAX_SHAPES) return `a diagram can hold at most ${MAX_SHAPES} shapes`;
    for (const node of doc.nodes.values()) {
      if (node.kind !== "arrow") continue;
      required(node, "from", "to");
      for (const end of [node.props.from!, node.props.to!]) if (doc.nodes.get(end)?.kind !== "shape") return `arrow ${node.id} points at ${end}, which is not a shape here`;
    }
    return null;
  },

  follow(before, edit, merging) {
    // An arrow goes with its shape, unless the same edit pointed it somewhere else. In a merge, main may have deleted the shape.
    for (const { id, kind, props } of [...edit.doc.nodes.values()]) {
      if (kind === "arrow" && [props.from, props.to].some((end) => end && !edit.node(end) && (merging || before.nodes.has(end)))) edit.remove(id);
    }
    const loose = shapesOf(edit.doc).filter((s) => !s.props.at);
    if (loose.length && loose.length === shapesOf(edit.doc).length) arrange(edit, "right");
    else for (const shape of loose) place(edit, shape.id);
  },

  commands: {
    edit: command({
      description: `Change a diagram: add shapes, connect them, change or remove them, all as one change. Give a new shape a short name to connect it in the same call. Leave out positions: shapes are placed for you, and arrange lays out everything again by its arrows.
Removing a shape removes its arrows. To point an arrow somewhere else, use set with from or to. Positions are "x,y" of the top left corner in pixels, y grows downwards.`,
      input: { type: "object", properties: {
        title: text,
        add: { type: "array", items: { type: "object", required: ["name", "text"], properties: {
          name: { type: "string", description: "A name for this call only, to use in connect" }, text, kind: shapeKind, color, at: pairOf,
        } } },
        connect: { type: "array", items: { type: "object", required: ["from", "to"], properties: {
          from: { type: "string", description: "Id of a shape, or a name from add" }, to: text, text, line,
        } } },
        set: { type: "array", description: "Shapes and arrows to change", items: { type: "object", required: ["id"], properties: {
          id: text, text, kind: shapeKind, color, at: pairOf, size: pairOf, line, from: text, to: text,
        } } },
        remove: { type: "array", items: text, description: "Ids of shapes and arrows" },
        arrange: { type: "string", enum: ["right", "down"], description: "Lay the whole diagram out again, flowing this way. Overrides positions people chose" },
      } },
      inView: true, // the buttons in the view
      run(edit, input) {
        const names = new Map<string, string>();
        const shape = (ref: string) => {
          const id = names.get(ref) ?? ref;
          if (edit.node(id)?.kind !== "shape") throw new EditError("no_such_node", `there is no shape "${ref}"`);
          return id;
        };
        for (const id of input.remove ?? []) {
          if (!["shape", "arrow"].includes(edit.node(id)?.kind ?? "")) throw new EditError("no_such_node", `there is no shape or arrow ${id}`);
          edit.remove(id);
        }
        if (input.title !== undefined) edit.set(edit.doc.root, "title", input.title);
        for (const { name, text, ...rest } of input.add ?? []) {
          if (names.has(name)) throw new EditError("bad_input", `two new shapes are called "${name}"`);
          names.set(name, edit.insert(edit.last(edit.doc.root), "shape", { "#text": text.trim(), ...defined(rest) }));
        }
        const arrows: string[] = [];
        for (const { from, to, text, line } of input.connect ?? []) {
          arrows.push(edit.insert(edit.last(edit.doc.root), "arrow", { "#text": text?.trim() ?? "", from: shape(from), to: shape(to), ...defined({ line }) }));
        }
        for (const { id, text, ...rest } of input.set ?? []) {
          const node = edit.node(id);
          if (!node || node.id === edit.doc.root) throw new EditError("no_such_node", `there is no shape or arrow ${id}`);
          if (text !== undefined) edit.set(id, "#text", text.trim());
          for (const [prop, value] of Object.entries(defined(rest))) edit.set(id, prop, prop === "from" || prop === "to" ? shape(value) : value);
        }
        if (input.arrange) arrange(edit, input.arrange);
        const remarks = names.size ? [`New shapes: ${[...names].map(([name, id]) => `${name} is ${id}`).join(", ")}.`] : [];
        if (arrows.length) remarks.push(`New arrows: ${arrows.join(", ")}.`);
        const clashes = overlaps(edit.doc);
        if (clashes.length) remarks.push(`These shapes overlap: ${clashes.map((c) => c.join(" and ")).join(", ")}.`);
        return remarks;
      },
    }),
  },

  /** An arrow by what it joins. A shape has words of its own. */
  named(doc, id) {
    const { kind, props } = doc.nodes.get(id)!;
    return kind === "arrow" ? joins(doc, props) : undefined;
  },

  view: (doc) => draw(doc),
  page: (doc, live) => draw(doc, live),

  compares: true,

  css: `
body{min-height:100dvh;display:flex;flex-direction:column;background:radial-gradient(circle,light-dark(#1f180021,#fbfbeb23) .75px,transparent 1px) 50% 50%/20px 20px var(--bg)}
h1{font-size:14px;line-height:20px;font-weight:500;margin:0 0 12px}[data-titled] h1{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%)}.scroll{flex:1;display:flex;overflow:auto}
.canvas{position:relative;flex:none;margin:auto}.canvas>svg{position:absolute;left:0;top:0;color:light-dark(#bcbbb5,#62605b)}
.shape{position:absolute;box-sizing:border-box;display:flex;align-items:center;justify-content:center;text-align:center;padding:6px 12px;line-height:1.3;font-size:14px;font-weight:500;border:1px solid var(--edge);background:var(--fill);overflow-wrap:anywhere}.shape:not(.plain){border-width:1.5px}
.shape[data-lit]{box-shadow:0 0 0 4px color-mix(in srgb,var(--who) 50%,transparent)}.shape{--fill:light-dark(#fff,#282826)}.plain{--edge:light-dark(#cfceca,#62605b)}.blue{--edge:#3e63dd}.green{--edge:#29a383}.yellow{--edge:#ffc53d}.red{--edge:#e5484d}.purple{--edge:#8e4ec6}
.blue{--fill:light-dark(#f7f9ff,#20242f)}.green{--fill:light-dark(#f4fbf8,#1c2a25)}.yellow{--fill:light-dark(#fffcf0,#2b271b)}.red{--fill:light-dark(#fff8f8,#2e2020)}.purple{--fill:light-dark(#fcf8fe,#29212e)}
.box{border-radius:8px}.round{border-radius:999px}.ellipse{border-radius:50%}.note{border-radius:8px;border-style:dashed;text-align:start;justify-content:start;font-weight:400}
.cylinder{border-radius:50%/14px}.diamond{border:0;background:none}.diamond svg{position:absolute;left:0;top:0;width:100%;height:100%;color:var(--edge)}.diamond polygon{fill:var(--fill)}.diamond span{position:relative;max-width:64%}
.label{position:absolute;transform:translate(-50%,-50%);font-size:12px;line-height:1.3;color:var(--faint);background:var(--bg);padding:1px 5px;border-radius:3px;max-width:108px;text-align:center}.label:empty{visibility:hidden;width:24px;height:24px;padding:0}
.tool{height:32px;padding:0 12px;border:1px solid light-dark(#dad9d6,#494844);border-radius:8px;background:var(--bg);color:var(--ink);font:500 14px/20px var(--sans);cursor:pointer}.tool:hover{background:var(--panel)}:is(.tool,.next):focus-visible{outline:2px solid var(--you);outline-offset:1px}.tool[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--bg)}
.tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:-12px 0 12px}.tools [role=status]{color:var(--soft);font-size:14px}.tools [role=status]>span{display:none}:root[data-picking="0"] .from,:root[data-picking="1"] .to{display:inline!important}:root:not([data-editable]) :is(.tools,.next,.begin .tool){display:none}
@media(pointer:coarse){.tool{height:40px}.next{width:34px;height:34px;inset-inline-end:-17px}.next::before,.next::after{inset:16px 10px}}
.begin{flex:1;display:grid;place-content:center;justify-items:center;gap:14px}.begin p{margin:0;color:var(--soft)}.begin .tool{background:var(--ink);border-color:var(--ink);color:var(--bg)}
.shape>span[contenteditable]{min-width:12px}.shape>span[contenteditable]:empty::before{content:"Name it";color:var(--faint);font-weight:400}
.next{position:absolute;z-index:1;inset:50% -13px auto auto;width:26px;height:26px;translate:0 -50%;padding:0;border:0;border-radius:50%;background:var(--you);color:#fff;opacity:0;cursor:pointer}.next::before,.next::after{content:"";position:absolute;inset:12px 7px;background:currentColor}.next::after{rotate:90deg}.shape:is(:hover,:focus-within)>.next{opacity:1}[data-picking] .next{display:none}
[data-picking] .shape{cursor:crosshair}[data-picking] .shape:hover,.shape[data-picked]{box-shadow:0 0 0 3px color-mix(in srgb,var(--you) 50%,transparent)}[data-picking] .shape>span{pointer-events:none}`,
});

/** What people call an arrow. */
function joins(doc: Doc, { from, to }: Props): string {
  const name = (end?: string) => doc.nodes.get(end ?? "")?.props["#text"] || "a shape";
  return `the arrow from ${name(from)} to ${name(to)}`;
}

/** live: for the page that people look at now, with what they can begin or go on with. */
function draw(doc: Doc, live?: OnShow): string {
  const shapes = shapesOf(doc);
  const boxes = new Map(shapes.map((s) => [s.id, boxOf(s)]));
  const all = [...boxes.values()];
  const left = Math.min(0, ...all.map((b) => b.x)) - 30, top = Math.min(0, ...all.map((b) => b.y)) - 30;
  const width = Math.max(200, ...all.map((b) => b.x + b.w)) - left + 30, height = Math.max(120, ...all.map((b) => b.y + b.h)) - top + 30;
  const labels: string[] = [];
  const arrows = [...doc.nodes.values()].filter((n) => n.kind === "arrow").map(({ id, props }) => {
    const [a, b] = [boxes.get(props.from!), boxes.get(props.to!)];
    if (!a || !b) return "";
    const { path, x, y } = route(a, b, all.filter((box) => box !== a && box !== b));
    labels.push(`<div class="label" data-id="${id}" data-edit="${id}" data-plain data-called="${escapeAttr(joins(doc, props))}" style="left:${x - left}px;top:${y - top}px">${escape(props["#text"] ?? "")}</div>`);
    return `<path d="${path}" fill="none" stroke="currentColor" stroke-width="1.6" marker-end="url(#tip)"${props.line === "dashed" ? ' stroke-dasharray="6 5"' : ""}/>`;
  });
  const figures = shapes.map(({ id, props }) => {
    const b = boxes.get(id)!;
    return `<div class="shape ${props.kind ?? "box"} ${props.color ?? "plain"}" data-id="${id}"${live ? " data-command-target" : ""} style="left:${b.x - left}px;top:${b.y - top}px;width:${b.w}px;height:${b.h}px">${props.kind === "diamond" ? DIAMOND : ""}<span data-edit="${id}" data-plain>${escape(props["#text"] ?? "")}</span>${live ? button({ add: [{ name: "new", text: "" }], connect: [{ from: id, to: "new" }] }, `class="next" data-command-then="type" aria-label="Add a shape after “${escapeAttr(props["#text"] || "this one")}”"`) : ""}</div>`;
  });
  const add = (label: string) => button({ add: [{ name: "new", text: "" }] }, 'class="tool" data-command-then="type"', label);
  if (live && !shapes.length) return `<h1>${escape(diagram.title(doc))}</h1><div class="begin"><p>There is nothing in this diagram yet.</p>${add("Add the first shape")}</div>`;
  const tools = live ? `<div class="tools">${add("Add a shape")}${shapes.length > 1 ? button({}, 'class="tool join" data-command-pick="connect.0.from connect.0.to" aria-pressed="false"', "Join two") : ""}<span role="status"><span class="from">Press the shape the arrow starts at</span><span class="to">Now the one it points to</span></span></div>` : "";
  return `<h1>${escape(diagram.title(doc))}</h1>${tools}<div class="scroll"><div class="canvas" data-shrink style="width:${width}px;height:${height}px">
<svg width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}" aria-hidden="true"><defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z" fill="currentColor"/></marker></defs>${arrows.join("")}</svg>
${figures.join("\n")}
${labels.join("\n")}
</div></div>`;
}

/** A button that changes the diagram as an agent would, with the command edit. */
const button = (input: object, more: string, label = "") => `<button type="button" ${more} data-command="edit" data-command-input="${escapeAttr(JSON.stringify(input))}">${label}</button>`;
const shapesOf = (doc: Doc): Node[] => doc.nodes.get(doc.root)!.children.map((id) => doc.nodes.get(id)!).filter((n) => n.kind === "shape");
const defined = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Record<string, string>;
const pair = (value: string) => value.split(",").map(Number) as [number, number];

function sizeOf({ props }: Node): [number, number] {
  if (props.size) return pair(props.size);
  const text = props["#text"] ?? "";
  const wide = Math.min(210, Math.max(110, ...text.split(/\s+/).map((w) => w.length * 8.4 + 28), Math.sqrt(text.length) * 34));
  const lines = Math.ceil((text.length * 7.8) / (wide - 28)) || 1;
  const roomy = props.kind === "diamond" ? 1.55 : props.kind === "ellipse" ? 1.25 : 1;
  return [Math.round(wide * roomy), Math.round((26 + lines * 19 + (props.kind === "cylinder" ? 16 : 0)) * roomy)];
}
function boxOf(shape: Node): Box {
  const [x, y] = pair(shape.props.at ?? "0,0");
  const [w, h] = sizeOf(shape);
  return { x, y, w, h };
}
const clash = (a: Box, b: Box, room = 0) => a.x < b.x + b.w + room && b.x < a.x + a.w + room && a.y < b.y + b.h + room && b.y < a.y + a.h + room;
function overlaps(doc: Doc): string[][] {
  const all = shapesOf(doc).filter((s) => s.props.at).map((s) => ({ id: s.id, box: boxOf(s) }));
  const found: string[][] = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    if (clash(all[i]!.box, all[j]!.box) && found.push([all[i]!.id, all[j]!.id]) === SHOW_OVERLAPS) return found;
  }
  return found;
}

/** Puts one new shape next to what it is connected to, or below everything, in the first free spot. */
function place(edit: Edit, id: string): void {
  const placed = shapesOf(edit.doc).filter((s) => s.props.at && s.id !== id);
  const [w, h] = sizeOf(edit.node(id)!);
  let spot = { x: Math.min(...placed.map((s) => boxOf(s).x)), y: Math.max(...placed.map((s) => boxOf(s).y + boxOf(s).h)) + GAP.y };
  for (const { kind, props } of edit.doc.nodes.values()) {
    if (kind !== "arrow" || (props.from !== id && props.to !== id)) continue;
    const other = placed.find((s) => s.id === (props.from === id ? props.to : props.from));
    if (!other) continue;
    const b = boxOf(other);
    spot = { x: props.to === id ? b.x + b.w + GAP.x : b.x - GAP.x - w, y: b.y };
    break;
  }
  while (placed.some((s) => clash({ ...spot, w, h }, boxOf(s), 34))) spot.y += 20;
  edit.set(id, "at", `${Math.round(spot.x)},${Math.round(spot.y)}`);
}

/** Layers by longest path, each layer ordered by the average place of its neighbours. */
function arrange(edit: Edit, direction: "right" | "down"): void {
  const shapes = shapesOf(edit.doc);
  const ids = shapes.map((s) => s.id);
  const edges = [...edit.doc.nodes.values()].filter((n) => n.kind === "arrow" && n.props.from !== n.props.to).map((n) => [n.props.from!, n.props.to!] as const)
    .filter(([a, b]) => ids.includes(a) && ids.includes(b));

  // Arrows that close a loop are ignored for layering, found by a depth-first walk.
  const forward: (readonly [string, string])[] = [];
  const state = new Map<string, "open" | "done">();
  const walk = (id: string) => {
    state.set(id, "open");
    for (const edge of edges) if (edge[0] === id && state.get(edge[1]) !== "open") { forward.push(edge); if (!state.has(edge[1])) walk(edge[1]); }
    state.set(id, "done");
  };
  const starts = ids.filter((id) => !edges.some(([, to]) => to === id));
  for (const id of [...starts, ...ids]) if (!state.has(id)) walk(id);

  const layer = new Map(ids.map((id) => [id, 0]));
  for (let i = 0, changed = true; changed && i <= ids.length; i++) {
    changed = false;
    for (const [a, b] of forward) if (layer.get(b)! <= layer.get(a)!) { layer.set(b, layer.get(a)! + 1); changed = true; }
  }
  const layers: string[][] = [];
  for (const id of ids) (layers[layer.get(id)!] ??= []).push(id);

  const rank = new Map<string, number>();
  const rankAll = () => layers.forEach((l) => l.forEach((id, i) => rank.set(id, i - (l.length - 1) / 2)));
  rankAll();
  for (let sweep = 0; sweep < 6; sweep++) {
    for (const l of sweep % 2 ? [...layers].reverse() : layers) {
      const pull = (id: string) => {
        const near = edges.flatMap(([a, b]) => (a === id ? [b] : b === id ? [a] : [])).filter((n) => layer.get(n) !== layer.get(id)).map((n) => rank.get(n)!);
        return near.length ? near.reduce((s, r) => s + r, 0) / near.length : rank.get(id)!;
      };
      const wanted = new Map(l.map((id) => [id, pull(id)]));
      l.sort((a, b) => wanted.get(a)! - wanted.get(b)!);
      l.forEach((id, i) => rank.set(id, i - (l.length - 1) / 2));
    }
  }

  const size = new Map(shapes.map((s) => [s.id, sizeOf(s)]));
  const [along, across] = direction === "right" ? [0, 1] as const : [1, 0] as const;
  const gap = direction === "right" ? { along: GAP.x, across: 34 } : { along: GAP.y + 14, across: 40 };
  const span = (l: string[]) => l.reduce((s, id) => s + size.get(id)![across] + gap.across, -gap.across);
  const widest = Math.max(...layers.map(span));
  let main = 0;
  for (const l of layers) {
    const depth = Math.max(...l.map((id) => size.get(id)![along]));
    let side = (widest - span(l)) / 2;
    for (const id of l) {
      const spot = [0, 0];
      spot[along] = Math.round(main + (depth - size.get(id)![along]) / 2);
      spot[across] = Math.round(side);
      edit.set(id, "at", spot.join(","));
      side += size.get(id)![across] + gap.across;
    }
    main += depth + gap.along;
  }
}

/** A curve from the edge of one box to the edge of another, around whatever is in between, and the place for its label. */
function route(a: Box, b: Box, others: Box[]): { path: string; x: number; y: number } {
  const [ax, ay, bx, by] = [a.x + a.w / 2, a.y + a.h / 2, b.x + b.w / 2, b.y + b.h / 2];
  if (a === b) return { path: `M${a.x + a.w * 0.7} ${a.y}c0 -40 50 -40 ${a.w * 0.3} ${a.h / 2}`, x: a.x + a.w, y: a.y - 22 };
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w)), gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  const sideways = gapX >= gapY;
  // Everything below is written for left to right. For top to bottom, x and y trade places.
  const flip = ([x, y]: number[]) => (sideways ? `${x} ${y}` : `${y} ${x}`);
  const sign = Math.sign(sideways ? bx - ax : by - ay) || 1;
  const from = sideways ? [ax + (sign * a.w) / 2, ay] : [ay + (sign * a.h) / 2, ax];
  const to = sideways ? [bx - (sign * b.w) / 2, by] : [by - (sign * b.h) / 2, bx];
  const curve = (p: number[], q: number[]) => {
    const bend = Math.max(24, Math.abs(q[0]! - p[0]!) / 2) * sign;
    return `C${flip([p[0]! + bend, p[1]!])} ${flip([q[0]! - bend, q[1]!])} ${flip(q)}`;
  };
  const middle = [(from[0]! + to[0]!) / 2, (from[1]! + to[1]!) / 2];

  const near = others.map((o) => (sideways ? { from: o.x, to: o.x + o.w, low: o.y, high: o.y + o.h } : { from: o.y, to: o.y + o.h, low: o.x, high: o.x + o.w }))
    .filter((o) => o.to > Math.min(from[0]!, to[0]!) && o.from < Math.max(from[0]!, to[0]!));
  const at = (x: number) => from[1]! + ((to[1]! - from[1]!) * (x - from[0]!)) / (to[0]! - from[0]!);
  const blocked = near.filter((o) => { const y = at((o.from + o.to) / 2); return y > o.low - 6 && y < o.high + 6; });
  if (blocked.length) {
    const [low, high] = [Math.min(...blocked.map((o) => o.low)) - 24, Math.max(...blocked.map((o) => o.high)) + 24];
    const lane = Math.abs(low - middle[1]!) <= Math.abs(high - middle[1]!) ? low : high;
    const [first, last] = [Math.min(...blocked.map((o) => o.from)), Math.max(...blocked.map((o) => o.to))];
    const [enter, leave] = sign > 0 ? [[first, lane], [last, lane]] : [[last, lane], [first, lane]];
    const [x, y] = sideways ? [(first + last) / 2, lane] : [lane, (first + last) / 2];
    return { path: `M${flip(from)}${curve(from, enter!)}L${flip(leave!)}${curve(leave!, to)}`, x, y };
  }
  const [x, y] = sideways ? middle : [middle[1]!, middle[0]!];
  return { path: `M${flip(from)}${curve(from, to)}`, x: x!, y: y! };
}
