// Enter in a written document: the text ends at the cursor, and what was behind it begins the next paragraph. The page has made that
// one already and says by which ID, so these look at what the server lets through, and that no words go missing.
import { describe, expect, it } from "vitest";
import { defineType } from "../src/contract";
import { cutText } from "../src/core/text";
import { builtInTypes } from "../src/types";
import { agent, callerFor, connectTo, fresh, person, until } from "./helpers";
import type { Handle } from "./helpers";

const ID = "abcdefghjk", LAST = "zzzzzzzzzz";
const PAGE = "<article><h1>Plan</h1><p>Bread first, then tarts.</p><ul><li>Flour</li></ul><table><tbody><tr><td>Seven</td></tr></tbody></table></article>";
const made = async (content = PAGE) => { const doc = fresh("enter"); await doc.create("html", "Plan", content); return doc; };
async function open(doc: Handle, who = person("Mia"), draft = "main") {
  const socket = (await connectTo(doc.stub, who, draft)).webSocket!, got: any[] = [];
  let n = 0;
  socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
  socket.accept();
  await until(() => got.length > 0);
  return async (message: object) => {
    const command = `${who.actor.name}-${draft}-${n++}`;
    socket.send(JSON.stringify({ ...message, command }));
    await until(() => got.some((m) => m.t === "done" && m.command === command));
    return got.find((m) => m.t === "done" && m.command === command) as { ok: boolean; text: string };
  };
}
/** Every text of it, in order. */
const texts = async (doc: Handle, draft = "main") => [...(await doc.markup(draft)).matchAll(/<(h1|p|li|td) id="\w+">(.*?)<\/\1>/g)].map(([, kind, text]) => `${kind}: ${text}`);
const REST = ["li: Flour", "td: Seven"];

describe("Enter", () => {
  it("behind the heading begins a paragraph under it, and goes on from there", async () => {
    const doc = await made("<article><h1>Plan</h1></article>"), ask = await open(doc), h1 = await doc.id("Plan");
    expect((await ask({ t: "split", id: h1, value: "The plan", rest: "", next: ID, base: "Plan" })).ok).toBe(true);
    expect((await ask({ t: "edit", id: ID, value: "We open at eight.", base: "" })).ok).toBe(true);
    expect((await ask({ t: "split", id: ID, value: "We open at eight.", rest: "", next: LAST, base: "We open at eight." })).ok).toBe(true);
    expect(await texts(doc)).toEqual(["h1: The plan", "p: We open at eight.", "p: "]);
    expect((await doc.log()).map((c) => c.tool)).toEqual(["artifact_create", "split", "typed", "split"]);
    await doc.sound();
  });

  it("in a text takes what is behind the cursor along, with its tags closed and opened again", async () => {
    const doc = await made("<article><h1>P</h1><p>a <strong>big <em>red</em> barn</strong> here</p></article>"), ask = await open(doc), id = await doc.id("barn");
    await ask({ t: "split", id, value: "a <strong>big <em>r</em></strong>", rest: "<strong><em>ed</em> barn</strong> here", next: ID, base: "a <strong>big <em>red</em> barn</strong> here" });
    expect(await texts(doc)).toEqual(["h1: P", "p: a <strong>big <em>r</em></strong>", "p: <strong><em>ed</em> barn</strong> here"]);
  });

  it("in a list begins the next point, in a draft as well as in the document", async () => {
    const doc = await made();
    await doc.stub.fork(agent("ann"), "mine");
    const ask = await open(doc, person("Leo"), "mine");
    await ask({ t: "split", id: await doc.id("Flour"), value: "Flour", rest: "", next: ID, base: "Flour" });
    await ask({ t: "edit", id: ID, value: "Butter", base: "" });
    expect(await texts(doc, "mine")).toContain("li: Butter");
    expect(await texts(doc)).not.toContain("li: Butter");
    expect((await doc.stub.merge(person("Leo"), "mine", true)).ok).toBe(true);
    expect((await texts(doc)).slice(2, 4)).toEqual(["li: Flour", "li: Butter"]);
    await doc.sound();
  });

  it("keeps what others have written in the same paragraph, on the side where it is", async () => {
    const before = "Bread first, then tarts.";
    for (const [theirs, head, tail] of [
      ["Rye bread first, then tarts.", "Rye bread first, x", "then tarts."],
      ["Bread first, then tarts. And jam.", "Bread first, x", "then tarts. And jam."],
      ["Bread first, later tarts.", "Bread first, x", "later tarts."], // right behind the cursor
      ["<strong>Bread first, then tarts.</strong>", "<strong>Bread first, x</strong>", "<strong>then tarts.</strong>"],
    ] as const) {
      const doc = await made(), ask = await open(doc), id = await doc.id("Bread");
      await doc.read("ann");
      expect((await doc.edit("ann", before, theirs)).ok).toBe(true);
      // One has typed an x there, or nothing: then even the word beside the cursor can be another one.
      const typed = theirs.includes("later") ? "" : "x";
      expect((await ask({ t: "split", id, value: `Bread first, ${typed}`, rest: "then tarts.", next: ID, base: before })).ok).toBe(true);
      expect(await texts(doc), theirs).toEqual(["h1: Plan", `p: ${typed ? head : "Bread first,"}`, `p: ${tail}`, ...REST]);
      await doc.sound();
    }
  });
  it("at the end keeps what others have added there, and says so when both changed the same words", async () => {
    const doc = await made(), ask = await open(doc), id = await doc.id("Bread"), base = "Bread first, then tarts.";
    await doc.read("ann");
    await doc.edit("ann", "tarts.", "tarts. And jam.");
    await ask({ t: "split", id, value: base, rest: "", next: ID, base });
    expect((await texts(doc)).slice(1, 3)).toEqual(["p: Bread first, then tarts. And jam.", "p: "]);
    await doc.read("ann");
    await doc.edit("ann", "Bread first", "Cake first");
    const done = await ask({ t: "split", id, value: "Rolls first,", rest: "then tarts. And jam.", next: LAST, base: "Bread first, then tarts. And jam." });
    expect(done).toMatchObject({ ok: true, text: expect.stringContaining("Yours were kept") });
    expect((await texts(doc)).slice(1, 3)).toEqual(["p: Rolls first,", "p: then tarts. And jam."]);
  });

  it("is taken back by undo like anything else, one's own only", async () => {
    const doc = await made(), ask = await open(doc), leo = await open(doc, person("Leo")), start = await doc.markup();
    await ask({ t: "split", id: await doc.id("Bread"), value: "Bread first,", rest: "then tarts.", next: ID, base: "Bread first, then tarts." });
    await leo({ t: "edit", id: await doc.id("Flour"), value: "Rye flour", base: "Flour" });
    await ask({ t: "edit", id: ID, value: "then cake.", base: "then tarts." });
    await ask({ t: "undo" });
    expect((await texts(doc))[2]).toBe("p: then tarts.");
    await ask({ t: "undo" });
    expect(await doc.markup()).toBe(start.replace("Flour", "Rye flour"));
    await doc.sound();
  });

  it("sent twice, as after a lost connection, counts once", async () => {
    const doc = await made(), socket = (await connectTo(doc.stub, person("Mia"))).webSocket!, got: any[] = [];
    socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string))); socket.accept();
    const message = JSON.stringify({ t: "split", id: await doc.id("Plan"), value: "Plan", rest: "", next: ID, base: "Plan", command: "same" });
    socket.send(message); socket.send(message);
    await until(() => got.filter((m) => m.t === "done").length === 2);
    expect(got.filter((m) => m.t === "done").every((m) => m.ok)).toBe(true);
    expect((await texts(doc)).filter((t) => t === "p: ")).toHaveLength(1);
  });

  it("refuses what the page would never send", async () => {
    const doc = await made(), ask = await open(doc), id = await doc.id("Bread"), before = await doc.markup(), used = await doc.id("Flour");
    const split = (more: object) => ask({ t: "split", id, value: "Bread", rest: "then", next: ID, base: "Bread first, then tarts.", ...more });
    for (const next of ["", "short", used, `${ID}x`, "ABCDEFGHJK", "__proto__", 'a" onclick', "a-b-c-d-e-"]) expect((await split({ next })).ok, next).toBe(false);
    for (const value of ["<script>x</script>", "<p>x</p>", "<strong>open", `<a href="javascript:x">x</a>`, `<em id="x">x</em>`]) { expect((await split({ value })).ok, value).toBe(false); expect((await split({ rest: value })).ok, value).toBe(false); }
    expect((await split({ id: "nothing" })).ok).toBe(false);
    expect((await split({ id: await doc.id("Seven") })).ok).toBe(false); // a cell has no next one
    expect((await split({ id: /<article id="(\w+)"/.exec(before)![1] })).ok).toBe(false);
    expect((await (await open(doc, callerFor({ sub: "eve", max: "view" })))({ t: "split", id, value: "", rest: "", next: ID })).ok).toBe(false);
    expect((await (await open(doc, agent("bot")))({ t: "split", id, value: "", rest: "", next: ID })).ok).toBe(false);
    expect(await doc.markup()).toBe(before);
    expect((await split({})).ok).toBe(true);
    // an ID is used once, also when what had it is gone
    expect((await ask({ t: "undo" })).ok).toBe(true);
    expect((await split({})).ok).toBe(false);
  });
  it("is no way into a type that doesn't have it", async () => {
    for (const type of ["slides", "sheet", "diagram", "app"]) {
      const doc = fresh("enter"); await doc.create(type, "Plan");
      const ask = await open(doc), before = await doc.markup();
      for (const [, id] of before.matchAll(/ id="([^"]+)"/g)) { expect((await ask({ t: "split", id, value: "", rest: "", next: ID, base: "" })).ok, type).toBe(false); expect((await ask({ t: "drop", id, base: "" })).ok, type).toBe(false); }
      expect(await doc.markup()).toBe(before);
    }
  });
});

describe("Backspace in an empty paragraph", () => {
  it("takes it out, and never one that holds something", async () => {
    const doc = await made(), ask = await open(doc), id = await doc.id("Bread"), start = await doc.markup(), base = "Bread first, then tarts.";
    await ask({ t: "split", id, value: base, rest: "", next: ID, base });
    await doc.read("ann");
    expect((await doc.edit("ann", `<p id="${ID}"></p>`, `<p id="${ID}">Jam.</p>`)).ok).toBe(true);
    expect(await ask({ t: "drop", id: ID, base: "" })).toMatchObject({ ok: false, text: expect.stringContaining("Somebody has just written") });
    expect((await ask({ t: "drop", id: ID, base: "Jam." })).ok).toBe(true); // they have seen it, and emptied it
    expect(await doc.markup()).toBe(start);
    expect((await ask({ t: "drop", id, base: "" })).ok).toBe(false);
    expect((await ask({ t: "drop", id: await doc.id("Plan"), base: "Plan" })).ok).toBe(false);
    expect((await ask({ t: "drop", id: await doc.id("Seven"), base: "7" })).ok).toBe(false);
    await doc.sound();
  });
});

it("cutText closes what is open, and leaves no empty tags", () => {
  const text = `a <a href="https://x.example/?a=1&amp;b=2">b<br>c</a> d`;
  expect(cutText(text, text.indexOf("c<"))).toEqual([`a <a href="https://x.example/?a=1&amp;b=2">b<br></a>`, `<a href="https://x.example/?a=1&amp;b=2">c</a> d`]);
  expect(cutText("<em><strong>x</strong></em>", 12)).toEqual(["", "<em><strong>x</strong></em>"]);
  expect(cutText("x", 1)).toEqual(["x", ""]);
});

it("a contract says what Enter begins only for running text, and not beside an edit of its own", () => {
  const html = builtInTypes.find((type) => type.name === "html")!, wrong = (more: object) => { try { defineType({ ...html, ...more }); return ""; } catch (e) { return (e as Error).message; } };
  expect(wrong({ enter: { p: "p" } })).toBe("");
  expect(wrong({ enter: { p: "table" } })).toContain("<table>");
  expect(wrong({ enter: { nothing: "p" } })).toContain("<nothing>");
  expect(wrong({ edit() {} })).toContain("both enter and edit");
});
