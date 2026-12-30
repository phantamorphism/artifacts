// Three-way merge of one text. Edits to different places blend, edits to the same place don't.

/** What both sides changed, blended, or null when they changed the same words. */
export function blend(base: string, a: string, b: string): string | null {
  if (a === b || b === base) return a;
  if (a === base) return b;
  // Code merges by line, prose by word, with inline tags kept whole.
  const split = base.includes("\n") ? (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [] : (s: string) => s.match(/<[^>]*>|&\w+;|[\p{L}\p{N}_]+|\s+|[^\s]/gu) ?? [];
  const old = split(base);
  const left = hunks(old, split(a));
  const right = hunks(old, split(b));
  if (!left || !right) return null;

  const result: string[] = [];
  let at = 0;
  const all = [...left.map((h) => ({ ...h, side: 0 })), ...right.map((h) => ({ ...h, side: 1 }))].sort((x, y) => x.from - y.from || x.to - y.to);
  let previous: (typeof all)[number] | null = null;
  for (const hunk of all) {
    if (previous && hunk.side !== previous.side && hunk.from <= previous.to) {
      const same = hunk.from === previous.from && hunk.to === previous.to && hunk.text.join("") === previous.text.join("");
      if (!same) return null; // overlapping or touching
      continue;
    }
    result.push(...old.slice(at, hunk.from), ...hunk.text);
    at = hunk.to;
    previous = hunk;
  }
  return [...result, ...old.slice(at)].join("");
}

interface Hunk { from: number; to: number; text: string[] }

/** The replaced ranges between two token lists, from their longest common subsequence. Null when they are too long to compare. */
function hunks(old: string[], now: string[]): Hunk[] | null {
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let end = 0;
  while (end < old.length - start && end < now.length - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const a = old.slice(start, old.length - end);
  const b = now.slice(start, now.length - end);
  if (a.length * b.length > 4_000_000) return null;

  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const found: Hunk[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
    const hunk: Hunk = { from: start + i, to: start + i, text: [] };
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) { i++; hunk.to++; }
      else hunk.text.push(b[j++]!);
    }
    found.push(hunk);
  }
  return found;
}
