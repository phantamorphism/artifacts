// What the history says about a change, in words for people.
import { expect, it } from "vitest";
import { said as say } from "../src/said";
import { html } from "../src/types/html";
import { fresh, idIn, inside, person } from "./helpers";
import type { Handle } from "./helpers";

const last = (doc: Handle, draft = "main"): Promise<{ what: string; said?: string }> => inside(doc.stub, (object) => object.entries(draft).history.at(-1));
const said = async (doc: Handle, draft = "main") => (await last(doc, draft)).said;

it("names what was changed by its own words, and what is inside it isn't named again", async () => {
  const doc = fresh("said");
  await doc.create("html", "Plan", `<article><h1>Plan</h1><p>We open at <strong>eight &amp; a bit</strong>.</p><ul><li>Load</li><li>Drive</li><li>Open</li></ul></article>`);
  await doc.read("ann");
  expect(await last(doc)).not.toHaveProperty("said"); // making it isn't a change to anything
  await doc.edit("ann", "We open at", "We start at");
  expect(await said(doc)).toBe("edited “We start at eight & a bit.”");
  await doc.edits("ann", [{ old_string: "Load", new_string: "Load the van" }, { old_string: "Drive", new_string: "Drive there" }]);
  expect(await said(doc)).toBe("edited “Load the van” and “Drive there”");
  await doc.edit("ann", "</article>", "<h2>And then</h2>\n<ul>\n<li>Home</li>\n<li>Rest</li>\n</ul>\n</article>");
  expect(await said(doc)).toBe("added “And then” and “Home”");
  const list = await doc.line("<ul", "main"), part = (await doc.markup()).slice((await doc.markup()).indexOf(list)).split("</ul>")[0] + "</ul>\n";
  await doc.edit("ann", part, "");
  expect(await said(doc)).toBe("deleted “Load the van”");
  await doc.move("ann", await doc.id("And then"), { after: await doc.id("Plan") });
  expect(await said(doc)).toBe("moved “And then”");
  await doc.edit("ann", "We start at", `${"Long and ".repeat(20)}we start at`);
  expect(await said(doc)).toMatch(/^edited “(Long and ){4}Long and…”$/);
  await doc.edit("ann", "</article>", "<table><tr><td>Tart</td><td>40</td></tr></table></article>");
  await doc.edit("ann", ">40<", ">50<");
  expect(await said(doc)).toBe("edited “50” in the row “Tart”");
  await doc.sound();
});

it("says the same of what was typed, cleared, taken back, merged and put back", async () => {
  const doc = fresh("said");
  await doc.create("html", "Plan", "<article><h1>Plan</h1><p>Rain</p></article>");
  const mia = person("mia"), id = await doc.id("Rain");
  await inside(doc.stub, (object) => object.typed(mia, "main", id, "Sun", "Rain", "one"));
  expect(await said(doc)).toBe("edited “Sun”");
  await inside(doc.stub, (object) => object.typed(mia, "main", id, "", "Sun", "two"));
  expect(await said(doc)).toBe("edited “Sun”"); // what was there is the only way to name it
  await doc.stub.undo(mia, "main");
  expect(await said(doc)).toBe("edited “Sun”");
  await doc.stub.fork(mia, "short");
  await doc.read("ann", undefined, "short");
  await doc.edit("ann", "Sun", "Storm", undefined, "short");
  await doc.stub.merge(mia, "short", true);
  expect(await said(doc)).toBe("edited “Storm”");
  await doc.stub.restoreVersion(mia, "main", 1);
  expect(await said(doc)).toBe("edited “Rain”");
});

it("calls a cell, an arrow and a record what the type calls them", async () => {
  const sheet = fresh("said");
  await sheet.create("sheet", "Budget");
  await sheet.read("ann");
  await sheet.tool("ann", "artifact_sheet_edit", { columns: [{ title: "Item" }, { title: "Price" }], rows: [{ values: ["Seed crackers", 5] }, { values: [12, 7] }] });
  await sheet.read("ann");
  const all: string[] = await inside(sheet.stub, (object) => object.type.title && [...object.line("main").doc.nodes.keys()]);
  const [b1, b2] = all.filter((id) => /^[A-Z]+\d+$/.test(id)).slice(-4).filter((_, i) => i % 2);
  await sheet.tool("ann", "artifact_sheet_edit", { cells: { [b1!]: 6 } });
  expect(await said(sheet)).toBe("edited Seed crackers, Price");
  await sheet.tool("ann", "artifact_sheet_edit", { cells: { [b2!]: 8 } });
  expect(await said(sheet)).toBe(`edited ${b2}`);
  await sheet.tool("ann", "artifact_sheet_edit", { title: "Costs" });
  expect(await said(sheet)).toBe("edited the title");

  const flow = fresh("said");
  await flow.create("diagram", "Flow");
  await flow.read("ann");
  const input = { add: [{ name: "a", text: "Order" }, { name: "b", text: "Pack" }], connect: [{ from: "a", to: "b" }] };
  expect((await flow.tool("ann", "artifact_diagram_edit", input)).text).toContain("New shapes");
  expect(await said(flow)).toBe("added “Order” and 2 more");
  await flow.read("ann");
  await flow.tool("ann", "artifact_diagram_edit", { set: [{ id: await flow.id("<arrow"), line: "dashed" }] });
  expect(await said(flow)).toBe("edited the arrow from Order to Pack");

  const app = fresh("said");
  await app.create("app", "Tasks", `<app title="Tasks"><collection name="tasks" fields="done:yesno title:text"><record title="Borrow the generator"/></collection><script>1</script></app>`);
  await app.read("ann");
  await app.tool("ann", "artifact_app_data", { put: [{ collection: "tasks", id: idIn(await app.line("<record")), fields: { done: true } }] });
  expect(await said(app)).toBe("edited “Borrow the generator”");
  await app.read("ann");
  await app.edit("ann", "<script", "<style>b{}</style>\n<script");
  expect(await said(app)).toBe("added the style");
});

it("a type that fails to name a part doesn't stand in the way, and long names are cut", () => {
  const node = (id: string, kind: string, text?: string) => ({ id, parent: id === "r" ? null : "r", children: id === "r" ? ["p"] : [], kind, props: text === undefined ? {} : { "#text": text } as Record<string, string>, version: 1, created: 1 });
  const doc = { root: "r", nodes: new Map([["r", node("r", "article")], ["p", node("p", "p", "Rain &lt;b&gt;\n again")]]) };
  const ops = [{ op: "set" as const, id: "p", prop: "#text", value: "", was: "" }];
  expect(say({ ...html, named: () => { throw new Error("no"); } }, doc, doc, ops)).toBe("edited “Rain <b> again”");
  expect(say({ ...html, named: () => "x".repeat(500) }, doc, doc, ops)).toBe(`edited ${"x".repeat(100)}…`);
  expect(say(html, doc, doc, [])).toBe("");
});
