// A spreadsheet. Rows, columns and cells are nodes. Row numbers and column letters are their permanent IDs:
// B5 is the same cell for everyone forever, whatever is added, moved or deleted around it. That is what makes
// it safe for several agents to work in one sheet, and it is why the numbers can appear out of order.
import { command, defineType, EditError, escape, escapeAttr, only, required } from "../contract";
import type { Doc, Edit, Input, Place, OnShow } from "../contract";
import { GUIDES } from "../web.gen";
import { between, CellError, evaluate, FUNCTION_NAMES, REFERENCE, split, tidy, tokens } from "./formula";
import type { Result } from "./formula";

const FORMATS = ["text", "number", "0.00", "$", "%"] as const;
const COLUMNS = "columns", ROWS = "rows";
/** A page shows at least this much of a sheet, and always something empty below and beside what is there, to go on in. */
const SHOW = { columns: 5, rows: 10 }, SPARE = { columns: 1, rows: 2 };
const MAX_CELLS = 20_000, MAX_GRID = 50_000, MAX_INPUT = 8_000, MAX_FORMULA = 2_000;

const scalar = { type: ["string", "number", "boolean"] } as const satisfies Input;
const after = { type: "string", description: 'Put it after this one, or "start". Leave out for the end' } as const satisfies Input;
const text = { type: "string" } as const satisfies Input;

export const sheet = defineType({
  name: "sheet",
  label: "Spreadsheet",
  about: "A spreadsheet with formulas. For numbers, budgets, trackers and anything in rows and columns.",
  guide: GUIDES["artifact-sheet"]!,
  icon: "M7.13 4.13h9.75a4.5 4.5 0 0 1 4.5 4.5v6.75a4.5 4.5 0 0 1-4.5 4.5h-14.25v-11.25a4.5 4.5 0 0 1 4.5-4.5zM2.63 9.38h18.75M2.63 14.63h18.75M9 9.38v10.5",
  preview: [
    { as: "panel", d: "M0 0h160v20h-160zM0 20h26v80h-26z" },
    { as: "line", d: "M0 20h160M0 40h160M0 60h160M0 80h160M26 0v100M71 0v100M116 0v100" },
    { as: "text", d: "M36 10h18M81 10h24M126 10h20" },
    { as: "text", d: "M36 30h24M36 50h16M36 70h26M90 30h16M84 50h22M94 70h12M134 30h16M130 50h20M138 70h12" },
    { as: "heading", d: "M36 90h16M128 90h22" },
  ],
  schema: {
    root: "sheet",
    elements: {
      sheet: { children: [COLUMNS, ROWS], attribute: only({ title: null }) },
      columns: { children: ["col"] },
      rows: { children: ["row"] },
      col: { attribute: only({ title: null, format: new RegExp(`^(${FORMATS.map((f) => f.replace(/[$.]/g, "\\$&")).join("|")})$`) }) },
      row: { children: ["cell"] },
      cell: { attribute: only({ input: null }) },
    },
  },
  title: (doc) => doc.nodes.get(doc.root)?.props.title ?? "",

  build(edit, title) {
    const root = edit.insert({ parent: null, after: null }, "sheet", { title }, "sheet");
    edit.insert({ parent: root, after: null }, COLUMNS, {}, COLUMNS);
    edit.insert({ parent: root, after: COLUMNS }, ROWS, {}, ROWS);
  },

  check(doc) {
    if (doc.nodes.size > MAX_CELLS) return `a sheet can hold at most ${MAX_CELLS} cells`;
    if (rowsOf(doc).length * columnsOf(doc).length > MAX_GRID) return `a sheet can have at most ${MAX_GRID} places for cells, rows times columns`;
    for (const node of doc.nodes.values()) if (node.kind === "cell") {
      required(node, "input");
      const most = node.props.input!.startsWith("=") ? MAX_FORMULA : MAX_INPUT;
      if (node.props.input!.length > most) return `cell ${node.id} holds more than ${most} characters`;
      if (!doc.nodes.has(split(node.id).column)) return `cell ${node.id} is in a column that no longer exists`;
    }
    return null;
  },

  follow(before, edit) {
    const lost = columnsOf(before).filter((c) => !edit.node(c));
    if (lost.length) for (const id of [...edit.doc.nodes.keys()]) if (edit.node(id)?.kind === "cell" && lost.includes(split(id).column)) edit.remove(id);
    keepRanges(before, edit);
    return growRanges(before, edit);
  },

  read: (doc, id) => asText(doc, id),
  searched: ["cell"],

  commands: {
    edit: command({
      description: `Change a spreadsheet: set cells, add or remove rows and columns, all as one change. Cells are named like B5. Row numbers and column letters are permanent names, not positions, so B5 stays B5 when rows are added or moved, and a new row gets the next unused number wherever you put it.
A value that starts with = is a formula. Functions: ${FUNCTION_NAMES.join(", ")}. D2:D9 covers the rows from 2 to 9 in the order they are shown, D:D the whole column.
To reorder rows or columns use artifact_move. The reply shows what the formulas came to.`,
      input: { type: "object", properties: {
        title: { type: "string", description: "New title for the sheet" },
        columns: { type: "array", description: "Columns to add or change. New ones get the next letters, in this order", items: { type: "object", properties: {
          id: { type: "string", description: "Letter of an existing column to change. Leave out to add one" },
          title: text, format: { type: "string", enum: FORMATS, description: 'How numbers are shown. "$" is money, "%" shows 0.12 as 12%' }, after,
        } } },
        sort: { type: "object", required: ["from", "to", "by"], description: "Put the rows between two rows in order. Happens after everything else in the call. Totals keep covering the same rows", properties: {
          from: { type: "string", description: "First row to sort, as shown now" }, to: { type: "string", description: "Last row to sort. Leave totals out" },
          by: { type: "string", description: "Column letter" }, order: { type: "string", enum: ["ascending", "descending"] },
        } },
        rows: { type: "array", description: "Rows to add", items: { type: "object", required: ["values"], properties: {
          values: { anyOf: [{ type: "array", items: { type: ["string", "number", "boolean", "null"] } }, { type: "object", additionalProperties: scalar }], description: 'Values from left to right, or by column letter: {"B":"=C{row}*2"}. {row} stands for the new row\'s own number' },
          after,
        } } },
        cells: { type: "object", additionalProperties: scalar, description: 'Cells to set, such as {"B5":"=SUM(B1:B4)"}. An empty string clears a cell' },
        remove: { type: "array", items: text, description: "Row numbers and column letters to delete" },
      } },
      run(edit, { title, columns = [], rows = [], cells = {}, remove = [], sort }, { issued }) {
        const taken = new Set<string>();
        const next = (names: Iterable<string>) => { for (const name of names) if (!issued(name) && !taken.has(name)) { taken.add(name); return name; } throw new EditError("schema", "no names left"); };
        const formulas: string[] = [];
        const put = (cell: string, value: string) => { setCell(edit, cell, value); if (value.startsWith("=")) formulas.push(cell); };

        for (const id of remove.map((r) => r.toUpperCase())) {
          const node = edit.node(id);
          if (node?.kind !== "row" && node?.kind !== "col") throw new EditError("no_such_node", `there is no row or column ${id}`);
          edit.remove(id);
        }
        if (title !== undefined) edit.set(edit.doc.root, "title", title);
        const newColumns: string[] = [], newRows: string[] = [];
        // Several new ones "after 3" end up in the order they were given.
        const behind = new Map<string, string>();
        const placeNew = (parent: string, after?: string) => placeIn(edit, parent, after === undefined ? undefined : behind.get(after) ?? after);
        for (const { id, title, format, after } of columns) {
          let column = id?.toUpperCase();
          if (column === undefined) {
            column = edit.insert(placeNew(COLUMNS, after), "col", {}, next(letters()));
            if (after !== undefined) behind.set(after, column);
            newColumns.push(column);
          } else if (edit.node(column)?.kind !== "col") throw new EditError("no_such_node", `there is no column ${column}. Leave the id out to add one.`);
          if (title !== undefined) edit.set(column, "title", title);
          if (format !== undefined) edit.set(column, "format", format);
        }
        for (const { values, after } of rows) {
          const order = columnsOf(edit.doc);
          if (Array.isArray(values) && values.length > order.length) throw new EditError("bad_input", `a new row has ${values.length} values, but there are ${order.length} columns (${order.join(", ") || "none yet"})`);
          const row = edit.insert(placeNew(ROWS, after), "row", {}, next(numbers()));
          if (after !== undefined) behind.set(after, row);
          newRows.push(row);
          const pairs = Array.isArray(values) ? values.map((v, i) => [order[i]!, v] as const) : Object.entries(values);
          for (const [column, value] of pairs) if (value !== null) put(column.toUpperCase() + row, String(value).replaceAll("{row}", row));
        }
        for (const [cell, value] of Object.entries(cells)) put(cell.toUpperCase(), String(value));

        if (sort) sortRows(edit, sort);

        const remarks: string[] = [];
        if (newColumns.length) remarks.push(`New columns: ${newColumns.map((c) => `${c} ${edit.node(c)!.props.title ?? ""}`.trim()).join(", ")}.`);
        if (newRows.length) remarks.push(`New rows: ${newRows.join(", ")}.`);
        return [...remarks, ...explain(edit.doc, formulas)];
      },
    }),
  },

  edit(edit, typed, value, { issued, base }) {
    const id = typed.toUpperCase(), name = /^[A-Z]+$/.test(id);
    if (value.trim()) reach(edit, id, usedIn(edit.doc, issued));
    if (name) {
      if (edit.node(id)?.kind !== "col") throw new EditError("no_such_node", `there is no column ${id}`);
      edit.set(id, "title", value.trim() || null);
      return;
    }
    const now = edit.node(id)?.props.input ?? "";
    setCell(edit, id, value);
    return base !== null && now !== base && now !== value.trim() ? ["Someone else has just changed this cell. Yours were kept, theirs are in the history."] : [];
  },

  /** A cell by its row and its column, as people read it: "Seed crackers, Price". */
  named(doc, id) {
    const node = doc.nodes.get(id)!, [first] = doc.nodes.get(COLUMNS)!.children;
    const words = (row: string) => { const text = doc.nodes.get(first + row)?.props.input ?? ""; return /^=|^[\d.,\s%$-]*$/.test(text) ? "" : text; };
    if (node.kind === "col") return `the column ${node.props.title || id}`;
    if (node.kind === "row") return words(id) ? `the row ${words(id)}` : `row ${id}`;
    if (node.kind !== "cell") return undefined;
    const [, column, row] = /^([A-Z]+)(\d+)$/.exec(id)!, title = doc.nodes.get(column!)?.props.title;
    return column === first ? words(row!) || id : words(row!) && title ? `${words(row!)}, ${title}` : id;
  },

  view: (doc) => draw(doc),
  page: (doc, live) => draw(doc, live),

  compares: true,

  css: `
body{padding:0 0 var(--room,0px)}h1{font-size:13px;line-height:20px;font-weight:500;margin:0;padding:8px 16px;border-bottom:1px solid var(--line)}[data-titled] h1{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%)}.grid{overflow-x:auto;min-height:calc(100dvh - 37px - var(--room,0px))}
table{border-collapse:separate;border-spacing:0;width:max-content;min-width:100%;font-size:14px;line-height:20px;font-variant-numeric:tabular-nums}
th,td{height:36px;padding:0 12px;border-bottom:1px solid var(--line);border-inline-start:1px solid var(--line);text-align:start;min-width:104px;max-width:22rem}
thead th{font-size:13px;font-weight:500;white-space:nowrap;background:var(--bg);border-bottom-color:light-dark(#d5d3cf,#454440)}thead small{margin-inline-end:7px;line-height:20px;vertical-align:top;color:var(--faint);font-size:11px;font-weight:400}
tbody th,thead th:first-child{min-width:44px;width:44px;padding:0;border-inline-start:0;text-align:center;color:var(--faint);font-size:11px;font-weight:400;position:sticky;left:0;z-index:1;background:var(--bg)}
thead th span{display:inline-block;vertical-align:top;min-width:calc(100% - 26px);min-height:20px;cursor:text}:root:not([data-editable]) .spare{display:none}
td{cursor:cell}td[data-edit]{border-radius:0}td[contenteditable]:hover{box-shadow:none}td[contenteditable]:focus{position:relative;z-index:1;border-radius:0;box-shadow:inset 0 0 0 2px var(--you);font-family:var(--code);font-size:13px}:is(td,th).num{text-align:end}td.bad{color:var(--bad)}`,
});

/** live: for the page that people look at now, with what they can begin or go on with. */
function draw(doc: Doc, live?: OnShow): string {
  const value = evaluate(gridOf(doc));
  const columns = columnsOf(doc), rows = rowsOf(doc);
  // What isn't there yet has the name that it gets when somebody types into it.
  const used = live && usedIn(doc, live.issued);
  const beside = used ? spare(letters(), used, Math.max(SHOW.columns - columns.length, SPARE.columns)) : [];
  const below = used ? spare(numbers(), used, Math.max(SHOW.rows - rows.length, SPARE.rows)) : [];
  const col = (c: string) => doc.nodes.get(c)!.props;
  // Over numbers the title stands on the right, as they do.
  const numeric = (c: string) => { const all = rows.map((row) => value(c + row)).filter((v) => v !== null); return all.length > 0 && all.every((v) => typeof v === "number"); };
  const head = columns.map((c) => `<th data-id="${c}"${numeric(c) ? ' class="num"' : ""}><small>${c}</small><span data-edit="${c}" data-plain>${escape(col(c).title ?? "")}</span></th>`).join("")
    + beside.map((c) => `<th data-next="${c}" class="spare"><small>${c}</small><span data-edit="${c}" data-plain></span></th>`).join("");
  const empty = (cell: string) => `<td data-next="${cell}" data-edit="${cell}" data-plain class="spare"></td>`;
  const body = rows.map((row) => `<tr data-id="${row}"><th>${row}</th>${columns.map((c) => {
    const input = doc.nodes.get(c + row)?.props.input ?? "";
    const result = value(c + row);
    const kind = result instanceof CellError ? "bad" : typeof result === "number" ? "num" : "";
    return `<td data-id="${c}${row}" data-edit="${c}${row}" data-plain data-source="${escapeAttr(input)}" class="${kind}">${escape(show(result, input, col(c).format))}</td>`;
  }).join("")}${beside.map((c) => empty(c + row)).join("")}</tr>`).concat(below.map((row) => `<tr data-next="${row}" class="spare"><th>${row}</th>${[...columns, ...beside].map((c) => empty(c + row)).join("")}</tr>`)).join("\n");
  return `<h1>${escape(sheet.title(doc))}</h1><div class="grid"><table data-grid><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

const columnsOf = (doc: Doc) => doc.nodes.get(COLUMNS)!.children;
const rowsOf = (doc: Doc) => doc.nodes.get(ROWS)!.children;
const gridOf = (doc: Doc) => ({ rows: rowsOf(doc), columns: columnsOf(doc), input: (cell: string) => doc.nodes.get(cell)?.props.input });

/**
 * Whether a name has been used. A sheet with nothing in it begins at A and 1 again for people, as after they took back the
 * first thing they typed: there is nothing left that another B5 could be taken for, and a merge treats it as the same empty cell.
 */
const usedIn = (doc: Doc, issued: (id: string) => boolean) => (columnsOf(doc).length || rowsOf(doc).length ? issued : () => false);
/** The next names that were never used. */
function spare(names: Iterable<string>, issued: (id: string) => boolean, count: number): string[] {
  const found: string[] = [];
  for (const name of names) { if (found.length >= count) break; if (!issued(name)) found.push(name); }
  return found;
}
/** Somebody types where there was nothing yet: makes the rows and columns up to there. Not what was there once and has been deleted. */
function reach(edit: Edit, id: string, issued: (id: string) => boolean): void {
  const [, column, row] = /^([A-Z]*)(\d*)$/.exec(id) ?? [];
  for (const [parent, kind, names, wanted] of [[COLUMNS, "col", letters(), column], [ROWS, "row", numbers(), row]] as const) {
    if (!wanted || edit.node(wanted) || issued(wanted)) continue;
    const next = spare(names, issued, SHOW.columns + SHOW.rows), upTo = next.indexOf(wanted);
    for (const name of next.slice(0, upTo + 1)) edit.insert(edit.last(parent), kind, {}, name);
  }
}

function setCell(edit: Edit, id: string, value: string): void {
  const m = /^([A-Z]{1,2})([1-9]\d*)$/.exec(id);
  if (!m) throw new EditError("bad_input", `"${id}" is not a cell name like B5`);
  const [, column, row] = m;
  if (edit.node(column!)?.kind !== "col") throw new EditError("no_such_node", `there is no column ${column}. Columns: ${columnsOf(edit.doc).join(", ") || "none yet"}.`);
  if (edit.node(row!)?.kind !== "row") throw new EditError("no_such_node", `there is no row ${row}. Rows: ${rowsOf(edit.doc).join(", ") || "none yet"}. Use "rows" to add one.`);
  const input = value.trim();
  if (input.startsWith("=")) {
    try { tokens(input.slice(1)); } catch { throw new EditError("bad_input", `${id}: ${input} is not a formula I can read`); }
  }
  if (!edit.node(id)) { if (input) edit.insert({ parent: row!, after: null }, "cell", { input }, id); }
  else if (input) edit.set(id, "input", input);
  else edit.remove(id);
}

function placeIn(edit: Edit, parent: string, after?: string): Place {
  if (after === undefined) return edit.last(parent);
  if (after === "start") return { parent, after: null };
  const id = after.toUpperCase();
  if (edit.node(id)?.parent !== parent) throw new EditError("no_such_node", `there is no ${parent === ROWS ? "row" : "column"} ${after} to put it after`);
  return { parent, after: id };
}

function sortRows(edit: Edit, { from, to, by, order }: { from: string; to: string; by: string; order?: string }): void {
  const rows = between(rowsOf(edit.doc), from, to);
  if (!rows) throw new EditError("no_such_node", `there is no row ${edit.node(from)?.kind === "row" ? to : from}`);
  const column = by.toUpperCase();
  if (edit.node(column)?.kind !== "col") throw new EditError("no_such_node", `there is no column ${column}`);
  const value = evaluate(gridOf(edit.doc));
  const rank = (v: Result) => (v === null ? 3 : v instanceof CellError ? 2 : typeof v === "string" ? 1 : 0); // numbers, text, errors, empty
  const flip = order === "descending" ? -1 : 1;
  const sorted = rows.map((row) => ({ row, v: value(column + row) })).sort((a, b) => rank(a.v) - rank(b.v)
    || flip * (typeof a.v === "string" && typeof b.v === "string" ? a.v.localeCompare(b.v) : Number(a.v) - Number(b.v)));
  let after = rowsOf(edit.doc)[rowsOf(edit.doc).indexOf(rows[0]!) - 1] ?? null;
  for (const { row } of sorted) { edit.move(row, { parent: ROWS, after }); after = row; }
}

/**
 * A row added right after the last one that a formula further down covers almost always belongs to it: the next item in
 * a list with a total. The range grows to take it in, and the author is told.
 */
function growRanges(before: Doc, edit: Edit): string[] {
  const added = new Set(edit.ops.filter((o) => o.op === "insert" && o.kind === "row").map((o) => o.id));
  if (!added.size) return [];
  const order = rowsOf(edit.doc);
  const said: string[] = [];
  for (const { id, kind, props, parent } of [...edit.doc.nodes.values()]) {
    if (kind !== "cell" || !before.nodes.has(id) || !props.input!.startsWith("=")) continue;
    const input = props.input!.replace(REFERENCE, (all, c1?: string, r1?: string, c2?: string, r2?: string) => {
      const covered = c2 && r1 !== r2 ? between(order, r1!, r2!) : null;
      if (!covered) return all;
      let end = order.indexOf(covered.at(-1)!);
      const start = end;
      const refersBack = (row: string) => edit.node(row)!.children.some((cell) => [...edit.node(cell)!.props.input!.matchAll(REFERENCE)].some((m) => m[4] && covered.includes(m[2]!)));
      while (added.has(order[end + 1] ?? "") && !refersBack(order[end + 1]!)) end++;
      if (end === start || end >= order.indexOf(parent!)) return all;
      const [first, last] = [covered[0]!, order[end]!];
      return `${c1!.toUpperCase()}${first}:${c2!.toUpperCase()}${last}`;
    });
    if (input === props.input) continue;
    edit.set(id, "input", input);
    said.push(`${id} now takes in the new rows: ${input}.`);
  }
  return said;
}

/**
 * When the row or column at the end of a range moves or goes away, the range keeps covering what it covered.
 * Without this, sorting a list would silently change its total.
 */
function keepRanges(before: Doc, edit: Edit): void {
  const old = { rows: rowsOf(before), columns: columnsOf(before) };
  const now = { rows: rowsOf(edit.doc), columns: columnsOf(edit.doc) };
  if (old.rows === now.rows && old.columns === now.columns) return;
  const moved = new Set(edit.ops.filter((o) => o.op === "move").map((o) => o.id));
  const ends = (was: readonly string[], is: readonly string[], from: string, to: string): [string, string] => {
    const covered = between(was, from, to);
    const span = between(is, from, to);
    if (!covered) return [from, to];
    const complete = span && covered.every((c) => span.includes(c) || !is.includes(c));
    const clean = span?.every((c) => covered.includes(c) || !was.includes(c));
    if (complete && (clean || !(moved.has(from) || moved.has(to)))) return [from, to]; // a row moved into the middle now counts
    // Everything still there, if it is still side by side. Otherwise without whatever moved away from the rest.
    const left = is.filter((c) => covered.includes(c));
    if (!left.length) return [from, to];
    const whole = between(is, left[0]!, left.at(-1)!)!;
    if (whole.every((c) => covered.includes(c) || !was.includes(c))) return [left[0]!, left.at(-1)!];
    const runs: string[][] = [];
    is.forEach((c, i) => { if (covered.includes(c)) { if (i && covered.includes(is[i - 1]!)) runs.at(-1)!.push(c); else runs.push([c]); } });
    const longest = runs.reduce((best, r) => (r.length > best.length ? r : best));
    return [longest[0]!, longest.at(-1)!];
  };
  for (const { id, kind, props } of [...edit.doc.nodes.values()]) {
    if (kind !== "cell" || !props.input!.startsWith("=")) continue;
    const input = props.input!.replace(REFERENCE, (all, c1?: string, r1?: string, c2?: string, r2?: string) => {
      if (!c2) return all;
      const [ra, rb] = ends(old.rows, now.rows, r1!, r2!);
      const [ca, cb] = ends(old.columns, now.columns, c1!.toUpperCase(), c2.toUpperCase());
      const next = `${ca}${ra}:${cb}${rb}`;
      return next === all.toUpperCase() ? all : next;
    });
    if (input !== props.input) edit.set(id, "input", input);
  }
}

function show(result: Result, input: string, format?: string): string {
  if (result instanceof CellError) return result.code;
  if (typeof result !== "number") return result === null ? "" : typeof result === "boolean" ? String(result).toUpperCase() : result;
  const digits = (min: number, max: number) => Math.abs(result).toLocaleString("en-US", { minimumFractionDigits: min, maximumFractionDigits: max });
  const minus = result < 0 ? "-" : "";
  if (format === "$") return `${minus}$${digits(Number.isInteger(tidy(result)) ? 0 : 2, 2)}`;
  if (format === "%") return `${tidy(Number((result * 100).toFixed(2)))}%`;
  if (format === "0.00") return minus + digits(2, 2);
  if (format === "number") return minus + digits(0, 6);
  return input.startsWith("=") ? String(tidy(result)) : input;
}

/** What each new formula came to, and which rows its ranges cover when that isn't obvious from their numbers. */
function explain(doc: Doc, formulas: string[]): string[] {
  const value = evaluate(gridOf(doc));
  const order = rowsOf(doc);
  return [...new Set(formulas)].filter((f) => doc.nodes.has(f)).map((id) => {
    const input = doc.nodes.get(id)!.props.input!;
    const odd: string[] = [];
    for (const m of input.matchAll(REFERENCE)) {
      if (!m[4]) continue;
      const covered = between(order, m[2]!, m[4]);
      const [low, high] = [Math.min(+m[2]!, +m[4]), Math.max(+m[2]!, +m[4])];
      const expected = order.filter((r) => +r >= low && +r <= high);
      if (covered && covered.join() !== expected.join()) odd.push(`${m[0]} covers rows ${covered.join(", ")}`);
    }
    return `${id} = ${show(value(id), input, "number")}${odd.length ? ` (${odd.join("; ")})` : ""}`;
  });
}

/** The grid as agents read it: what was typed, and what each formula comes to. */
function asText(doc: Doc, id: string): string {
  const value = evaluate(gridOf(doc));
  const columns = columnsOf(doc);
  const cut = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const row = (r: string) => `${r} | ${columns.map((c) => {
    const input = doc.nodes.get(c + r)?.props.input ?? "";
    return cut(input.startsWith("=") ? `${input} → ${show(value(c + r), input, doc.nodes.get(c)!.props.format)}` : input);
  }).join(" | ")}`;
  const node = doc.nodes.get(id)!;
  if (node.kind === "row") return row(id);
  if (node.kind === "cell") return `${id}: ${node.props.input}`;
  const head = `# | ${columns.map((c) => { const { title, format } = doc.nodes.get(c)!.props; return cut(`${c} ${title ?? ""}${format ? ` [${format}]` : ""}`.trim()); }).join(" | ")}`;
  return [`Sheet ${JSON.stringify(doc.nodes.get(doc.root)!.props.title ?? "")}. The first column is the row's permanent number.`, head, ...rowsOf(doc).map(row)].join("\n");
}

function* letters() {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  yield* A;
  for (const a of A) for (const b of A) yield a + b;
}
function* numbers() { for (let n = 1; ; n++) yield String(n); }
