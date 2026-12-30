import { expect, it } from "vitest";
import { applyLines, diffLines } from "../src/core/patch";
import { connectTo, fresh, person, until } from "./helpers";

const sent = (a: string, b: string) => JSON.stringify(diffLines(a, b)).length;

it("a patch turns the old text into the new one, whatever they are", () => {
  let seed = 7;
  const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const text = () => Array.from({ length: random(30) }, () => "abcdefgh"[random(8)]!.repeat(random(3))).join("\n");
  for (let i = 0; i < 3000; i++) { const [a, b] = [text(), text()]; expect(applyLines(a, diffLines(a, b))).toBe(b); }
  for (const [a, b] of [["", ""], ["", "x"], ["x", ""], ["a\nb", "a\nb\n"]] as const) expect(applyLines(a, diffLines(a, b))).toBe(b);
});

it("small changes far apart, and a row put in, stay small", () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `<tr>row ${i}</tr>`);
  const before = lines.join("\n");
  const two = [...lines]; two[3] = "changed"; two[4990] = "total";
  expect(sent(before, two.join("\n"))).toBeLessThan(100);
  const added = [...lines]; added.splice(10, 0, "new"); added[4999] = "total";
  expect(sent(before, added.join("\n"))).toBeLessThan(100);
});

it("a change to a long document is a short message", async () => {
  const doc = fresh("long");
  await doc.create("html", "Long", `<article><h1>Long</h1>${Array.from({ length: 2000 }, (_, i) => `<p>Paragraph number ${i} says something of ordinary length, as they do.</p>`).join("")}</article>`);
  const socket = (await connectTo(doc.stub, person("Mia"))).webSocket!;
  const got: string[] = [];
  socket.addEventListener("message", (e) => got.push(e.data as string));
  socket.accept();
  await doc.read("ann");
  await doc.edit("ann", "Paragraph number 1000 says", "Paragraph number 1000 claims");
  await until(() => got.some((m) => m.startsWith('{"t":"change"')));
  expect(got[0]!.length).toBeGreaterThan(200_000);
  expect(got.find((m) => m.startsWith('{"t":"change"'))!.length).toBeLessThan(1000);
});
