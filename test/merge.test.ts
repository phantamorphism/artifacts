import { beforeEach, describe, expect, it } from "vitest";
import { blend } from "../src/core/words";
import type { MergeReport } from "../src/artifact";
import { agent, fresh, idIn } from "./helpers";
import type { Handle } from "./helpers";

const DRAFT = "short";
const HTML = `<article>
<h1>Plan</h1>
<section>
<h2>Costs</h2>
<p>Costs rise by ten percent this year.</p>
<p>Clients pay monthly.</p>
</section>
<section>
<h2>Risks</h2>
<ul>
<li>Late</li>
<li>Staff</li>
<li>Scope</li>
</ul>
</section>
</article>`;
let doc: Handle;
type Answer = "main" | "draft" | { value: string };
const merge = async (commit = false, answers: Record<string, Answer> = {}) => (await doc.stub.merge(agent("ann"), DRAFT, commit, answers)) as unknown as { ok: boolean; code: string; text: string; merge?: MergeReport };
const fork = async () => { expect((await doc.stub.fork(agent("ann"), DRAFT)).ok).toBe(true); for (const d of ["main", DRAFT]) await doc.read("ann", undefined, d); };
const main = (from: string, to: string) => doc.edit("ann", from, to);
const draft = (from: string, to: string) => doc.edit("ann", from, to, undefined, DRAFT);
const ok = async (...calls: Promise<{ ok: boolean; text: string }>[]) => { for (const c of calls) { const r = await c; expect(r.ok, r.text).toBe(true); } };

beforeEach(async () => { doc = fresh("merge"); await doc.create("html", "Plan", HTML); await doc.read("ann"); await fork(); });

describe("clean merges", () => {
  it("a draft doesn't touch main until it is merged, then it lands as one change and closes", async () => {
    await ok(draft("Late", "Very late"), draft("monthly", "weekly"), main("Scope", "Scope creep"));
    expect(await doc.markup()).not.toContain("Very late");
    const seqs = (await doc.log()).length;
    const result = await merge(true);
    expect(result.ok, result.text).toBe(true);
    const text = await doc.markup();
    for (const part of ["Very late", "weekly", "Scope creep"]) expect(text).toContain(part);
    expect((await doc.log()).length).toBe(seqs + 1);
    expect((await draft("Staff", "x")).code).toBe("closed");
    expect((await merge(true)).code).toBe("closed");
    await doc.sound();
    await doc.sound(DRAFT);
  });

  it("different words of one sentence blend, and are listed", async () => {
    await ok(draft("this year", "next year"), main("ten percent", "12%"));
    const { merge: report } = await merge();
    expect(report!.conflicts).toEqual([]);
    expect(report!.blended[0]!.text).toBe("Costs rise by 12% next year.");
  });

  it("moved here, edited there: both", async () => {
    const [costs, risks] = (await doc.markup()).split("\n").filter((l) => l.startsWith("<section")).map(idIn);
    await ok(doc.move("ann", risks!, { before: costs! }, DRAFT), main("Late", "Very late"));
    await merge(true);
    const text = await doc.markup();
    expect(text.indexOf("Very late")).toBeLessThan(text.indexOf("Costs rise"));
    await doc.sound();
  });

  it("rows added on both sides, and one whose neighbour is gone, all land", async () => {
    const [late, staff] = [await doc.line("Late"), await doc.line("Staff")];
    await ok(draft(staff, `${staff}\n<li>From draft</li>`), main(`${staff}\n`, ""), main(late, `${late}\n<li>From main</li>`));
    await merge(true);
    const text = await doc.markup();
    expect(text).toContain("From draft");
    expect(text).toContain("From main");
    expect(text).not.toContain("Staff");
  });

  it("moved out of a section that the draft then deleted: safe", async () => {
    const [p, ul, costs] = [await doc.line("monthly"), await doc.id("<ul"), (await doc.markup()).split("\n").find((l) => l.startsWith("<section"))!];
    const risks = idIn((await doc.markup()).split("\n").filter((l) => l.startsWith("<section"))[1]!);
    await ok(doc.move("ann", idIn(p), { into: risks }, DRAFT));
    const text = await doc.markup(DRAFT);
    await ok(draft(`${text.slice(text.indexOf(costs), text.indexOf("</section>") + 11)}`, ""), main("Late", "Later"));
    expect((await merge(true)).ok).toBe(true);
    const after = await doc.markup();
    expect(after).toContain("Clients pay monthly");
    expect(after).not.toContain("Costs rise");
    expect(after).toContain(ul);
  });

  it("the same change on both sides is no conflict", async () => {
    await ok(draft("monthly", "weekly"), main("monthly", "weekly"));
    expect((await merge()).merge).toMatchObject({ conflicts: [], blended: [], changes: { set: 0 } });
  });

  it("a bulk replacement says what main has added since", async () => {
    await ok(doc.edits("ann", [{ old_string: "Clients", new_string: "Customers", replace_all: true }], undefined, DRAFT), main("Late", "Clients leave"));
    expect((await merge()).merge!.recheck[0]).toContain("After the merge 1 would be left");
  });
});

describe("conflicts", () => {
  it("both rewrote the same words: nothing merges until someone picks", async () => {
    await ok(draft("rise by ten percent", "go up 10%"), main("rise by ten percent", "climb a tenth"));
    const { merge: report } = await merge();
    expect(report!.conflicts).toMatchObject([{ property: "#text", main: "Costs climb a tenth this year.", draft: "Costs go up 10% this year." }]);
    expect((await merge(true)).code).toBe("conflicts");
    const key = report!.conflicts[0]!.key;
    expect((await merge(true, { [key]: { value: "Costs rise by 10%." } })).ok).toBe(true);
    expect(await doc.markup()).toContain("Costs rise by 10%.");
    await doc.sound();
  });

  it("an answer stops counting when either side changes again", async () => {
    await ok(draft("ten percent", "10%"), main("ten percent", "12%"));
    const key = (await merge()).merge!.conflicts[0]!.key;
    await ok(main("12%", "15%"));
    const result = await merge(true, { [key]: "draft" });
    expect(result.ok).toBe(false);
    expect(await doc.markup()).toContain("15%");
  });

  it.each(["main", "draft"] as const)("deleted in main, edited in the draft: %s wins", async (side) => {
    const late = await doc.line("Late");
    await ok(draft("Late", "Very late"), main(`${late}\n`, ""));
    const [conflict] = (await merge()).merge!.conflicts;
    expect(conflict).toMatchObject({ property: "deleted", main: null });
    expect((await merge(true, { [conflict!.key]: side })).ok).toBe(true);
    expect((await doc.markup()).includes("Very late")).toBe(side === "draft");
    await doc.sound();
  });

  it.each(["main", "draft"] as const)("section deleted in the draft, added to in main: %s wins", async (side) => {
    const text = await doc.markup();
    const section = text.slice(text.lastIndexOf("<section"), text.lastIndexOf("</section>") + 11);
    const late = await doc.line("Late");
    await ok(draft(section, ""), main(late, `${late}\n<li>New in main</li>`));
    const [conflict] = (await merge()).merge!.conflicts;
    expect(conflict).toMatchObject({ property: "deleted", draft: null });
    expect((await merge(true, { [conflict!.key]: side })).ok).toBe(true);
    expect((await doc.markup()).includes("New in main")).toBe(side === "main");
  });

  it("two sections moved into each other can't make a circle", async () => {
    const [costs, risks] = (await doc.markup()).split("\n").filter((l) => l.startsWith("<section")).map(idIn);
    await ok(doc.move("ann", costs!, { into: risks! }, DRAFT), doc.move("ann", risks!, { into: costs! }));
    const [conflict] = (await merge()).merge!.conflicts;
    expect(conflict!.property).toBe("place");
    expect((await merge(true, { [conflict!.key]: "draft" })).ok).toBe(false);
    expect((await merge(true, { [conflict!.key]: "main" })).ok).toBe(true);
    await doc.sound();
  });

  it("two fine changes that break a rule together are refused", async () => {
    const h1 = await doc.line("<h1");
    // Main demotes the title and adds a new one, the draft adds a second title of its own in the same way.
    await ok(main(h1, `<h1>Main title</h1>\n${h1.replaceAll("h1", "h2")}`), draft(h1, `<h1>Draft title</h1>\n${h1.replaceAll("h1", "h2")}`));
    const result = await merge(true);
    expect(result.code).toBe("schema");
    expect(result.text).toContain("exactly one <h1>");
  });
});

describe("other types", () => {
  it("sheet: other cells merge, the same cell is a conflict, new rows never share a number", async () => {
    doc = fresh("merge-sheet");
    await doc.create("sheet", "S");
    await doc.tool("ann", "artifact_sheet_edit", { columns: [{ title: "A" }, { title: "B" }], rows: [{ values: [1, 2] }, { values: ["=SUM(A1:A1)", ""] }] });
    await fork();
    const set = (cells: object, d: string) => doc.tool("ann", "artifact_sheet_edit", cells, d);
    await ok(set({ cells: { A1: 5 }, rows: [{ values: ["draft row"] }] }, DRAFT), set({ cells: { B1: 7 }, rows: [{ values: ["main row"] }] }, "main"), set({ cells: { B2: "d" } }, DRAFT), set({ cells: { B2: "m" } }, "main"));
    const { merge: report } = await merge();
    expect(report!.conflicts).toMatchObject([{ node: "B2", property: "input", base: null, main: "m", draft: "d" }]);
    expect((await merge(true, { [report!.conflicts[0]!.key]: "draft" })).ok).toBe(true);
    const text = (await doc.read("ann")).text;
    for (const part of ["1 | 5 | 7", "→ 5 | d", "draft row", "main row"]) expect(text).toContain(part);
    await doc.sound();
  });

  it("diagram: a shape deleted in main takes the draft's new arrow with it", async () => {
    doc = fresh("merge-diagram");
    await doc.create("diagram", "D");
    await doc.tool("ann", "artifact_diagram_edit", { add: [{ name: "a", text: "A" }, { name: "b", text: "B" }] });
    await fork();
    const [a, b] = [await doc.id(">A<"), await doc.id(">B<")];
    await ok(doc.tool("ann", "artifact_diagram_edit", { connect: [{ from: a, to: b }] }, DRAFT), doc.tool("ann", "artifact_diagram_edit", { remove: [b] }));
    expect((await merge(true)).ok).toBe(true);
    expect(await doc.markup()).not.toContain("<arrow");
    await doc.sound();
  });

  it("app: lines of one script merge, fields of one record merge", async () => {
    doc = fresh("merge-app");
    await doc.create("app", "P", `<app><collection name="n" fields="a:text b:text"><record a="1" b="1"/></collection><script>\nconst one = 1;\n\nconst two = 2;\n\nconst three = 3;\n</script></app>`);
    await fork();
    await ok(doc.edit("ann", `one = 1`, `one = 10`, undefined, DRAFT), doc.edit("ann", "three = 3", "three = 30"), doc.edit("ann", `a="1"`, `a="x"`, undefined, DRAFT), doc.edit("ann", `b="1"`, `b="y"`));
    expect((await merge(true)).ok).toBe(true);
    const text = await doc.markup();
    for (const part of ["one = 10", "three = 30", `a="x" b="y"`]) expect(text).toContain(part);
  });
});

it("history: every earlier version can be shown, in main and in a draft", async () => {
  await ok(main("Late", "One"), draft("Late", "Two"), main("One", "Three"));
  const [created, one, three] = await doc.log();
  const [two] = await doc.log(DRAFT);
  expect(await doc.markup("main", created!.seq)).toContain("Late");
  expect(await doc.markup("main", one!.seq)).toContain("One");
  expect(await doc.markup("main", three!.seq)).toContain("Three");
  expect(await doc.markup(DRAFT, two!.seq)).toContain("Two");
  expect(await doc.markup(DRAFT, one!.seq)).toContain("Late");
});

it("blend: random edits to separate words always combine, and the order of the sides doesn't matter", () => {
  let seed = 5;
  const random = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let run = 0; run < 300; run++) {
    const words = Array.from({ length: 12 }, (_, i) => `w${i}`);
    const [a, b, both] = [[...words], [...words], [...words]];
    for (let i = 0; i < 12; i++) {
      const pick = random(4);
      if (pick === 0) a[i] = both[i] = `a${i}`;
      if (pick === 1) b[i] = both[i] = `b${i}`;
    }
    expect(blend(words.join(" "), a.join(" "), b.join(" "))).toBe(both.join(" "));
    expect(blend(words.join(" "), b.join(" "), a.join(" "))).toBe(both.join(" "));
  }
});
