// The difference between two texts, line by line, so that a small change to a large document is a small message.

/** At this line of the old text, take out so many lines and put these in. In order, by the old text's line numbers. */
export type Patch = [at: number, remove: number, add: string[]][];

export function diffLines(before: string, after: string): Patch {
  const [a, b] = [before.split("\n"), after.split("\n")];
  const patch: Patch = [];
  between(a, b, 0, a.length, 0, b.length, patch);
  return patch;
}

/** JSON with a line of its own for every small part, so that a change to one part is a change to one line. */
export function jsonLines(value: unknown): string {
  const lay = (v: unknown): string => {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    const list = Array.isArray(v);
    const parts = list ? v.map(lay) : Object.entries(v).map(([key, each]) => `${JSON.stringify(key)}:${lay(each)}`);
    const short = parts.reduce((n, part) => n + part.length, 0) < 120 && !parts.some((part) => part.includes("\n"));
    const inside = short ? parts.join(",") : `\n${parts.join(",\n")}\n`;
    return list ? `[${inside}]` : `{${inside}}`;
  };
  return lay(JSON.parse(JSON.stringify(value) ?? "null")); // first as JSON sees it: dates as text, nothing undefined
}

/** Also in web/viewer.js, which can't import this. */
export function applyLines(before: string, patch: Patch): string {
  const lines = before.split("\n");
  for (const [at, remove, add] of [...patch].reverse()) lines.splice(at, remove, ...add);
  return lines.join("\n");
}

/** Tells two texts apart, nothing more. It finds a viewer that missed something, not somebody who cheats. */
export function sum(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

function between(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number, patch: Patch): void {
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) { a0++; b0++; }
  while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) { a1--; b1--; }
  if (a0 === a1 && b0 === b1) return;
  if (a0 < a1 && b0 < b1) {
    // Lines that occur once on both sides, in the same order, divide the rest into smaller problems.
    const anchors = inOrder(once(a, a0, a1), once(b, b0, b1));
    if (anchors.length) {
      for (const [x, y] of anchors) { between(a, b, a0, x, b0, y, patch); [a0, b0] = [x + 1, y + 1]; }
      return between(a, b, a0, a1, b0, b1, patch);
    }
  }
  patch.push([a0, a1 - a0, b.slice(b0, b1)]);
}

function once(lines: string[], from: number, to: number): Map<string, number> {
  const found = new Map<string, number>();
  for (let i = from; i < to; i++) found.set(lines[i]!, found.has(lines[i]!) ? -1 : i);
  return found;
}

/** The longest run of shared lines whose order is the same on both sides, as pairs of line numbers. */
function inOrder(a: Map<string, number>, b: Map<string, number>): [number, number][] {
  const pairs: [number, number][] = [];
  for (const [text, i] of a) { const j = b.get(text) ?? -1; if (i >= 0 && j >= 0) pairs.push([i, j]); }
  const tails: number[] = [], previous: number[] = [];
  pairs.forEach(([, j], i) => {
    let [low, high] = [0, tails.length];
    while (low < high) { const mid = (low + high) >> 1; if (pairs[tails[mid]!]![1] < j) low = mid + 1; else high = mid; }
    previous[i] = low ? tails[low - 1]! : -1;
    tails[low] = i;
  });
  const run: [number, number][] = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]!) run.push(pairs[i]!);
  return run.reverse();
}
