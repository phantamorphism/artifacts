// Searching with a pattern that somebody else wrote. JavaScript's own engine can be made to run for hours by a short
// pattern, and nothing can stop it. This one looks at every character once for each part of the pattern, so a bad
// pattern is only slow, and it gives up at a limit.
//
// It knows what agents use: . classes \d \w \s \b ^ $ groups | * + ? {2,5}. No back references and no look-around.
import { EditError } from "./types";

type Test = (code: number) => boolean;
type Part =
  | { kind: "one"; test: Test }
  | { kind: "edge"; at: "start" | "end" | "word" | "inside" }
  | { kind: "all"; parts: Part[] }
  | { kind: "any"; parts: Part[] }
  | { kind: "repeat"; part: Part; min: number; max: number };
type Step = { test: Test; to: number } | { edge: "start" | "end" | "word" | "inside"; to: number } | { split: number[] } | { found: true };

const MAX_STEPS = 1500;
const MAX_WORK = 60_000_000;
const wrong = (why: string) => new EditError("bad_input", `this pattern can't be used: ${why}`);

/** A test for "does this text hold a match", whatever the case. All calls together may do only so much work. */
export function finder(pattern: string): (text: string) => boolean {
  if (pattern.length > 1000) throw wrong("it is too long");
  const steps: Step[] = [];
  const add = (step: Step) => { if (steps.push(step) > MAX_STEPS) throw wrong("it repeats too much"); return steps.length - 1; };
  /** Built from the end, so that every step knows where it leads. */
  const build = (part: Part, to: number): number => {
    if (part.kind === "one") return add({ test: part.test, to });
    if (part.kind === "edge") return add({ edge: part.at, to });
    if (part.kind === "all") return part.parts.reduceRight((next, p) => build(p, next), to);
    if (part.kind === "any") return add({ split: part.parts.map((p) => build(p, to)) });
    let next = to;
    if (part.max === Infinity) {
      const loop: { split: number[] } = { split: [] };
      const at = add(loop);
      loop.split.push(build(part.part, at), to);
      next = at;
    } else for (let i = part.min; i < part.max; i++) next = add({ split: [build(part.part, next), to] });
    for (let i = 0; i < part.min; i++) next = build(part.part, next);
    return next;
  };
  const first = build(read(pattern), add({ found: true }));

  let work = 0;
  const seen = new Int32Array(steps.length).fill(-1);
  let mark = 0;
  return (text) => {
    const isWord = (i: number) => i >= 0 && i < text.length && /\w/.test(text[i]!);
    let now: number[] = [];
    for (let i = 0; i <= text.length; i++) {
      mark++;
      const live: number[] = [];
      const queue = [...now, first]; // a match may begin anywhere
      while (queue.length) {
        const at = queue.pop()!;
        if (seen[at] === mark) continue;
        seen[at] = mark;
        if (++work > MAX_WORK) throw new EditError("bad_input", "this search is too much work. Use a simpler pattern, or search inside one part with node.");
        const step = steps[at]!;
        if ("found" in step) return true;
        if ("split" in step) queue.push(...step.split);
        else if ("edge" in step) {
          const word = isWord(i - 1) !== isWord(i);
          if (step.edge === "start" ? i === 0 : step.edge === "end" ? i === text.length : step.edge === "word" ? word : !word) queue.push(step.to);
        } else live.push(at);
      }
      if (i === text.length) return false;
      const code = text.charCodeAt(i);
      now = [];
      for (const at of live) { const step = steps[at] as { test: Test; to: number }; if (step.test(code)) now.push(step.to); }
    }
    return false;
  };
}

function read(pattern: string): Part {
  let at = 0, depth = 0;
  const choice = (): Part => {
    const parts = [row()];
    while (pattern[at] === "|") { at++; parts.push(row()); }
    return parts.length === 1 ? parts[0]! : { kind: "any", parts };
  };
  const row = (): Part => {
    const parts: Part[] = [];
    while (at < pattern.length && pattern[at] !== "|" && pattern[at] !== ")") parts.push(repeated(single()));
    return { kind: "all", parts };
  };
  const repeated = (part: Part): Part => {
    for (;;) {
      const rest = /^(?:([*+?])|\{(\d{1,4})(,?)(\d{0,4})\})\??/.exec(pattern.slice(at, at + 14));
      if (!rest) return part;
      at += rest[0].length;
      const [, sign, low, comma, high] = rest;
      const min = sign ? (sign === "+" ? 1 : 0) : Number(low);
      const max = sign ? (sign === "?" ? 1 : Infinity) : !comma ? min : high ? Number(high) : Infinity;
      if (max < min) throw wrong("a repeat ends before it starts");
      part = { kind: "repeat", part, min, max };
    }
  };
  const single = (): Part => {
    const c = pattern[at++]!;
    if (c === "(") {
      if (/^\?(?!:)/.test(pattern.slice(at, at + 2))) throw wrong("only plain groups are possible");
      if (pattern[at] === "?") at += 2;
      if (++depth > 50) throw wrong("it is nested too deeply");
      const inner = choice();
      if (pattern[at++] !== ")") throw wrong("a ( is never closed");
      depth--;
      return inner;
    }
    if (c === "*" || c === "+" || c === "?") throw wrong(`there is nothing before ${c} to repeat`);
    if (c === "^") return { kind: "edge", at: "start" };
    if (c === "$") return { kind: "edge", at: "end" };
    if (c === ".") return { kind: "one", test: (code) => code !== 10 };
    if (c === "[") return { kind: "one", test: set() };
    if (c === "\\") {
      const next = pattern[at];
      if (next === "b" || next === "B") { at++; return { kind: "edge", at: next === "b" ? "word" : "inside" }; }
      return { kind: "one", test: escaped() };
    }
    return { kind: "one", test: same(c) };
  };
  const escaped = (): Test => {
    const c = pattern[at++];
    if (c === undefined) throw wrong("it ends in a backslash");
    const kinds: Record<string, RegExp> = { d: /\d/, D: /\D/, w: /\w/, W: /\W/, s: /\s/, S: /\S/ };
    if (kinds[c]) { const kind = kinds[c]!; return (code) => kind.test(String.fromCharCode(code)); }
    const plain: Record<string, string> = { n: "\n", t: "\t", r: "\r" };
    if (plain[c]) return same(plain[c]!);
    const unicode = c === "u" ? /^[0-9a-f]{4}/i.exec(pattern.slice(at)) : c === "x" ? /^[0-9a-f]{2}/i.exec(pattern.slice(at)) : null;
    if (unicode) { at += unicode[0].length; return same(String.fromCharCode(parseInt(unicode[0], 16))); }
    if (/[a-z0-9]/i.test(c)) throw wrong(`\\${c} is not possible here`);
    return same(c);
  };
  const set = (): Test => {
    const not = pattern[at] === "^";
    if (not) at++;
    const tests: Test[] = [];
    for (let begun = false; begun === false || pattern[at] !== "]"; begun = true) {
      if (at >= pattern.length) throw wrong("a [ is never closed");
      const c = pattern[at++]!;
      if (c === "\\") { tests.push(escaped()); continue; }
      if (pattern[at] === "-" && pattern[at + 1] !== undefined && pattern[at + 1] !== "]") {
        const to = pattern[at + 1] === "\\" ? pattern[at + 2] : pattern[at + 1];
        at += pattern[at + 1] === "\\" ? 3 : 2;
        const [low, high] = [c.charCodeAt(0), (to ?? "").charCodeAt(0)];
        if (!(low <= high)) throw wrong("a range in [ ] is the wrong way round");
        tests.push((code) => cases(code).some((x) => x >= low && x <= high));
      } else tests.push(same(c));
    }
    at++;
    return (code) => tests.some((test) => test(code)) !== not;
  };
  const whole = choice();
  if (at < pattern.length) throw wrong("a ) closes nothing");
  return whole;
}

const cases = (code: number): number[] => { const c = String.fromCharCode(code); return [code, c.toLowerCase().charCodeAt(0), c.toUpperCase().charCodeAt(0)]; };
const same = (c: string): Test => { const all = cases(c.charCodeAt(0)); return (code) => all.includes(code); };
