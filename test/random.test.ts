// Random structural edits, checked against two properties: the document is exactly what was typed
// (once IDs are settled), and the log alone rebuilds it.
import { expect, it } from "vitest";
import { fresh } from "./helpers";

function random(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

it("random edits keep the document, the stored tree and the log in agreement", async () => {
  const counts: Record<string, number> = {};
  for (let run = 0; run < 15; run++) {
    const next = random(run + 1);
    const pick = <T>(items: T[]) => items[Math.floor(next() * items.length)]!;
    const doc = fresh("random");
    const section = (i: number) => `<section>\n<h2>S${i}</h2>\n<p>a${i}</p>\n<p>b${i}</p>\n<ul>\n<li>x${i}</li>\n<li>y${i}</li>\n</ul>\n</section>`;
    await doc.create("html", "T", `<article>\n<h1>T</h1>\n${[0, 1, 2, 3].map(section).join("\n")}\n</article>`);
    for (let step = 0; step < 25; step++) {
      await doc.read("ann");
      const before = await doc.markup();
      const lines = before.split("\n");
      // Work on whole subtrees that are children of the same section, so most results are valid.
      const blocks = lines.map((l, i) => ({ l, i })).filter(({ l }) => /^<(p|li|section)/.test(l));
      const end = (i: number) => (lines[i]!.startsWith("<section") ? lines.indexOf("</section>", i) : i);
      const a = pick(blocks), b = pick(blocks);
      const cut = lines.slice(a.i, end(a.i) + 1);
      const after = [...lines];
      const kind = pick(["edit", "drop", "copy", "move", "delete", "wrap"]);
      if (kind === "edit") after[a.i] = a.l.replace(/>([^<]*)</, `>$1 ${step}<`);
      if (kind === "drop") after[a.i] = a.l.replace(/ id="[^"]+"/, "");
      if (kind === "copy") after.splice(b.i, 0, ...cut);
      if (kind === "delete") after.splice(a.i, cut.length);
      if (kind === "wrap") after.splice(a.i, cut.length, "<section>", ...cut, "</section>");
      if (kind === "move") {
        after.splice(a.i, cut.length);
        const target = after.indexOf(b.l);
        if (target === -1) continue;
        after.splice(target, 0, ...cut);
      }
      const typed = after.join("\n");
      const result = await doc.edit("ann", before, typed);
      counts[result.code] = (counts[result.code] ?? 0) + 1;
      const now = await doc.markup();
      const blank = (s: string) => s.replace(/ id="[^"]+"/g, "");
      expect(blank(now)).toBe(blank(result.ok ? typed : before));
      const ids = [...now.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect(await doc.stub.sound("main")).toBe(true);
  }
  expect(counts.ok).toBeGreaterThan(150);
}, 60_000);
