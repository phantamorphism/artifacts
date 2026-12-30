// A small spreadsheet engine: enough for budgets and lists, not a copy of Excel.
//
// Row numbers and column letters are permanent names here, so a reference never has to be rewritten
// when rows are added or moved. A range means "from this row to that one, in their current order".

export type Value = number | string | boolean | null;
export class CellError { constructor(readonly code: string) {} }
export type Result = Value | CellError;

export interface Grid {
  rows: readonly string[];
  columns: readonly string[];
  input(cell: string): string | undefined;
}

const TOKEN = /\s*(?:(\d+(?:\.\d+)?(?:e[+-]?\d+)?)|"((?:[^"]|"")*)"|([A-Z]{1,2}\d+)(?::([A-Z]{1,2}\d+))?(?![\w(])|([A-Z]{1,2}):([A-Z]{1,2})(?![\w(])|([A-Z][A-Z\d.]*)|(<>|<=|>=|[-+*\/^&=<>(),%]))/iy;
export const REFERENCE = /"(?:[^"]|"")*"|\b([A-Z]{1,2})(\d+)(?::([A-Z]{1,2})(\d+))?(?![\w(])/gi;

type Token = { type: "number"; value: number } | { type: "string"; value: string } | { type: "cell"; id: string }
  | { type: "range"; from: string; to: string } | { type: "columns"; from: string; to: string } | { type: "name"; value: string } | { type: "op"; value: string };

export function tokens(formula: string): Token[] {
  const found: Token[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < formula.length) {
    if (/^\s*$/.test(formula.slice(TOKEN.lastIndex))) break;
    const m = TOKEN.exec(formula);
    if (!m) throw new CellError("#ERROR!");
    if (m[1]) found.push({ type: "number", value: Number(m[1]) });
    else if (m[2] !== undefined) found.push({ type: "string", value: m[2].replaceAll('""', '"') });
    else if (m[4]) found.push({ type: "range", from: m[3]!.toUpperCase(), to: m[4].toUpperCase() });
    else if (m[3]) found.push({ type: "cell", id: m[3].toUpperCase() });
    else if (m[5]) found.push({ type: "columns", from: m[5].toUpperCase(), to: m[6]!.toUpperCase() });
    else if (m[7]) found.push({ type: "name", value: m[7].toUpperCase() });
    else found.push({ type: "op", value: m[8]! });
  }
  return found;
}

export const split = (cell: string) => { const m = /^([A-Z]+)(\d+)$/.exec(cell)!; return { column: m[1]!, row: m[2]! }; };

/** The items from one to another in their current order, whichever comes first. Null when an end is gone. */
export function between(order: readonly string[], from: string, to: string): string[] | null {
  const [a, b] = [order.indexOf(from), order.indexOf(to)];
  return a === -1 || b === -1 ? null : order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** "$1,200" and "12%" are numbers, "12 May" is not. */
export function literal(input: string): Value {
  const text = input.trim();
  if (text === "") return null;
  const m = /^(-)?[$€£R]?\s?(-)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(%)?$/.exec(text);
  if (m) return (m[1] || m[2] ? -1 : 1) * Number(m[3]!.replaceAll(",", "")) / (m[4] ? 100 : 1);
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
  return text;
}

/** How far formulas may lead to each other before the far end goes first, how many cells all ranges of a sheet may look at, and how long a text may get. */
const MAX_DEPTH = 60, MAX_VISITS = 3_000_000, MAX_TEXT = 32_000;
class Later { constructor(readonly cell: string) {} }

export function evaluate(grid: Grid): (cell: string) => Result {
  const done = new Map<string, Result>();
  const busy = new Set<string>();
  const known = { rows: new Set(grid.rows), columns: new Set(grid.columns) };

  let depth = 0, visited = 0;
  const cell = (id: string): Result => {
    const earlier = done.get(id);
    if (earlier !== undefined) return earlier;
    const { row, column } = split(id);
    if (!known.rows.has(row) || !known.columns.has(column)) return new CellError("#REF!");
    if (busy.has(id)) return new CellError("#CYCLE!");
    const input = grid.input(id) ?? "";
    if (depth > MAX_DEPTH) throw new Later(id);
    busy.add(id);
    depth++;
    try {
      const result = input.startsWith("=") ? run(input.slice(1)) : literal(input);
      done.set(id, result);
      return result;
    } finally { busy.delete(id); depth--; }
  };
  /** A long chain, such as a running balance, is worked off from its far end, so that it never goes deep. */
  const value = (id: string): Result => {
    const open = [id];
    while (open.length) {
      try { cell(open.at(-1)!); open.pop(); } catch (e) {
        if (!(e instanceof Later)) throw e;
        if (open.includes(e.cell)) done.set(e.cell, new CellError("#CYCLE!")); else open.push(e.cell);
      }
    }
    return cell(id);
  };
  const range = (from: string, to: string): Result[] => {
    const [a, b] = [split(from), split(to)];
    return block(between(grid.rows, a.row, b.row), between(grid.columns, a.column, b.column));
  };
  const block = (rows: readonly string[] | null, columns: readonly string[] | null): Result[] => {
    if (!rows || !columns) throw new CellError("#REF!");
    if ((visited += rows.length * columns.length) > MAX_VISITS) throw new CellError("#LIMIT!");
    return rows.flatMap((row) => columns.map((column) => cell(column + row)));
  };

  const run = (formula: string): Result => {
    try {
      const list = tokens(formula);
      let at = 0;
      const peek = (value: string) => list[at]?.type === "op" && (list[at] as { value: string }).value === value;
      const take = (...values: string[]) => { const hit = values.find(peek); if (hit) at++; return hit; };
      const need = (value: string) => { if (!take(value)) throw new CellError("#ERROR!"); };

      // Lowest to highest: comparison, &, + -, * /, ^, sign, %.
      const binary = (next: () => Result, ops: string[], apply: (op: string, a: Value, b: Value) => Value) => (): Result => {
        let left = next();
        for (let op = take(...ops); op; op = take(...ops)) left = apply(op, sound(left), sound(next()));
        return left;
      };
      const atom = (): Result => {
        const token = list[at++];
        if (!token) throw new CellError("#ERROR!");
        if (token.type === "number" || token.type === "string") return token.value;
        if (token.type === "cell") return cell(token.id);
        if (token.type === "name") {
          if (token.value === "TRUE" || token.value === "FALSE") return token.value === "TRUE";
          need("(");
          return call(token.value);
        }
        if (token.type === "op" && token.value === "(") { const inner = compare(); need(")"); return inner; }
        throw new CellError(token.type === "op" ? "#ERROR!" : "#VALUE!"); // a range outside a function
      };
      const percent = (): Result => { let v = atom(); while (take("%")) v = number(sound(v)) / 100; return v; };
      const sign = (): Result => (take("-") ? -number(sound(sign())) : take("+") ? sign() : percent());
      const power = binary(sign, ["^"], (_, a, b) => number(a) ** number(b));
      const product = binary(power, ["*", "/"], (op, a, b) => {
        if (op === "*") return number(a) * number(b);
        if (number(b) === 0) throw new CellError("#DIV/0!");
        return number(a) / number(b);
      });
      const sum = binary(product, ["+", "-"], (op, a, b) => (op === "+" ? number(a) + number(b) : number(a) - number(b)));
      const joined = binary(sum, ["&"], (_, a, b) => { const both = text(a) + text(b); if (both.length > MAX_TEXT) throw new CellError("#VALUE!"); return both; });
      const compare: () => Result = binary(joined, ["<>", "<=", ">=", "=", "<", ">"], (op, a, b) => test(op, a, b));

      const call = (name: string): Result => {
        const args: { values: Result[]; range: boolean }[] = [];
        while (!peek(")")) {
          const token = list[at];
          if (token?.type === "range") { at++; args.push({ values: range(token.from, token.to), range: true }); }
          else if (token?.type === "columns") { at++; args.push({ values: block(grid.rows, between(grid.columns, token.from, token.to)), range: true }); }
          else {
            const from = at;
            try { args.push({ values: [compare()], range: false }); } catch (e) {
              // An error in one argument must not break IF or IFERROR, which may never use it.
              if (!(e instanceof CellError) || e.code === "#ERROR!") throw e;
              args.push({ values: [e], range: false });
              at = skip(list, from);
            }
          }
          if (!take(",")) break;
        }
        need(")");
        return FUNCTIONS[name] ? FUNCTIONS[name]!(args) : new CellError("#NAME?");
      };
      const result = compare();
      return at === list.length ? result : new CellError("#ERROR!");
    } catch (e) {
      if (e instanceof CellError) return e;
      if (e instanceof RangeError) return new CellError("#ERROR!"); // brackets in brackets in brackets
      throw e;
    }
  };
  return value;
}

function skip(list: Token[], at: number): number {
  for (let depth = 0; at < list.length; at++) {
    const token = list[at]!;
    if (token.type !== "op") continue;
    if (depth === 0 && (token.value === "," || token.value === ")")) return at;
    depth += token.value === "(" ? 1 : token.value === ")" ? -1 : 0;
  }
  return at;
}

function sound(v: Result): Value { if (v instanceof CellError) throw v; return v; }
function number(v: Value): number {
  if (typeof v === "number") return v;
  if (v === null) return 0;
  if (typeof v === "boolean") return Number(v);
  const n = literal(v);
  if (typeof n !== "number") throw new CellError("#VALUE!");
  return n;
}
const text = (v: Value) => (v === null ? "" : typeof v === "boolean" ? String(v).toUpperCase() : typeof v === "number" ? String(tidy(v)) : v);
export const tidy = (n: number) => Number(n.toPrecision(12));

function test(op: string, a: Value, b: Value): boolean {
  const empty = (v: Value, other: Value) => (v === null ? (typeof other === "string" ? "" : 0) : v);
  let [x, y] = [empty(a, b), empty(b, a)];
  if (typeof x === "string" && typeof y === "string") [x, y] = [x.toLowerCase(), y.toLowerCase()];
  else if (typeof x !== typeof y) return op === "<>";
  if (typeof x === "number" && typeof y === "number") [x, y] = [tidy(x), tidy(y)];
  return op === "=" ? x === y : op === "<>" ? x !== y : op === "<" ? x < y : op === ">" ? x > y : op === "<=" ? x <= y : x >= y;
}

type Args = { values: Result[]; range: boolean }[];
const one = (args: Args, i: number): Value => { if (!args[i]) throw new CellError("#ERROR!"); return sound(args[i]!.values[0] ?? null); };
/** Text in a range is ignored, as in any spreadsheet. Errors are not. */
const numbers = (args: Args) => args.flatMap((a) => (a.range ? a.values.map(sound).filter((v) => typeof v === "number") : [number(one([a], 0))]));
const matcher = (rule: Value) => {
  const m = typeof rule === "string" ? /^(<>|<=|>=|=|<|>)(.*)$/s.exec(rule) : null;
  const [op, value] = m ? [m[1]!, literal(m[2]!)] : ["=", rule];
  return (v: Result) => !(v instanceof CellError) && (v !== null || value === null) && test(op, v, value);
};

const FUNCTIONS: Record<string, (args: Args) => Result> = {
  SUM: (a) => numbers(a).reduce((s, n) => s + n, 0),
  AVERAGE: (a) => { const n = numbers(a); if (!n.length) throw new CellError("#DIV/0!"); return n.reduce((s, x) => s + x, 0) / n.length; },
  MIN: (a) => { const n = numbers(a); return n.length ? n.reduce((m, x) => Math.min(m, x)) : 0; },
  MAX: (a) => { const n = numbers(a); return n.length ? n.reduce((m, x) => Math.max(m, x)) : 0; },
  COUNT: (a) => a.flatMap((x) => x.values).filter((v) => typeof v === "number").length,
  COUNTA: (a) => a.flatMap((x) => x.values).filter((v) => v !== null).length,
  COUNTIF: (a) => { const ok = matcher(one(a, 1)); return a[0]!.values.filter(ok).length; },
  SUMIF: (a) => {
    const ok = matcher(one(a, 1));
    const from = (a[2] ?? a[0])!.values;
    return a[0]!.values.reduce<number>((s, v, i) => { const n = from[i] ?? null; return ok(v) && typeof n === "number" ? s + n : s; }, 0);
  },
  IF: (a) => (truth(one(a, 0)) ? one(a, 1) : a[2] ? one(a, 2) : false),
  IFERROR: (a) => (a[0]!.values[0] instanceof CellError ? one(a, 1) : one(a, 0)),
  AND: (a) => a.flatMap((x) => x.values).map(sound).filter((v) => v !== null).every(truth),
  OR: (a) => a.flatMap((x) => x.values).map(sound).filter((v) => v !== null).some(truth),
  NOT: (a) => !truth(one(a, 0)),
  ROUND: (a) => { const f = 10 ** (a[1] ? number(one(a, 1)) : 0); const n = number(one(a, 0)); return Math.sign(n) * Math.round(tidy(Math.abs(n) * f)) / f; },
  ABS: (a) => Math.abs(number(one(a, 0))),
};
const truth = (v: Value) => (typeof v === "string" ? v !== "" : Boolean(v));
export const FUNCTION_NAMES = Object.keys(FUNCTIONS);
