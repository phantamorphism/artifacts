// What a person can do to a document that nobody has written anything into yet, without an agent: type into an empty sheet, put
// shapes into a diagram, begin an app, and change the title. All of it goes through the same door as everything else.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { artifactWith } from "../src/artifact";
import type { DocType } from "../src/contract";
import { applyLines, sum } from "../src/core/patch";
import { Types } from "../src/registry";
import { builtInTypes } from "../src/types";
import { agent, callerFor, connectTo, fresh, idIn, inside, person, until } from "./helpers";
import type { Handle } from "./helpers";

/** A viewer's connection. view is put together from the changes alone, as the viewer does it. */
async function open(doc: Handle, who = person("Mia"), draft = "main") {
  const socket = (await connectTo(doc.stub, who, draft)).webSocket!, got: any[] = [];
  let view = "", n = 0;
  socket.addEventListener("message", (e) => {
    const m = JSON.parse(e.data as string);
    if (m.t === "hello") view = m.view;
    if (m.t === "change" && m.view) view = m.view.full ?? (sum(view) === m.view.sum ? applyLines(view, m.view.patch) : "MISSED A CHANGE");
    got.push(m);
  });
  socket.accept();
  await until(() => got.length > 0);
  const ask = async (message: object) => {
    const command = `${who.actor.name}-${draft}-${n++}`;
    socket.send(JSON.stringify({ ...message, command }));
    await until(() => got.some((m) => m.t === "done" && m.command === command));
    return got.find((m) => m.t === "done" && m.command === command) as { ok: boolean; text: string };
  };
  return { ask, hello: got[0], got, view: () => view, type: (id: string, value: string, base = "") => ask({ t: "edit", id, value, base }), last: () => got.filter((m) => m.t === "change").at(-1) };
}
const made = async (type: string, content?: string) => { const doc = fresh("hand"); await doc.create(type, "Untitled", content); return doc; };
const said = async (doc: Handle) => ((await inside(doc.stub, (object) => object.entries("main").history.at(-1))) as { said: string }).said;
/** The IDs that the page of a sheet offers to type into, though nothing is there yet. */
const spare = (view: string) => [...view.matchAll(/data-next="([^"]+)"/g)].map((m) => m[1]!);

describe("a title that nobody has given", () => {
  const H1 = /<h1[^>]*>/;
  it("only stands in for one on the page, and is an ordinary title for agents and everywhere else", async () => {
    for (const type of ["html", "slides"]) {
      const doc = await made(type), { type: typed, view } = await open(doc), id = idIn(await doc.line("<h1"));
      expect(view(), type).toContain(`<h1 data-id="${id}" data-edit="${id}" data-stand-in="Untitled">Untitled</h1>`);
      expect((await doc.view()).view).not.toContain("data-stand-in");
      expect((await doc.view()).title).toBe("Untitled");
      expect((await doc.read("ann")).text).toContain(`<h1 id="${id}">Untitled</h1>`);
      expect((await typed(id, "Check page", "Untitled")).ok).toBe(true);
      expect(H1.exec(view())![0]).not.toContain("data-stand-in");
    }
  });
  it("is meant only when it is the whole first heading, and no document can say so of anything itself", async () => {
    const doc = await made("html", `<article><h1>Untitled songs</h1><h2>Untitled</h2><p>Untitled</p></article>`);
    expect((await open(doc)).view()).not.toContain("data-stand-in");
    expect((await fresh("hand").create("html", "T", `<article><h1 data-stand-in="x">T</h1></article>`)).ok).toBe(false);
  });
});

describe("a spreadsheet", () => {
  const grid = async (doc: Handle) => (await doc.read("reader")).text.split("\n").slice(1);

  it("that is empty shows a grid to type into, and holds nothing until somebody does", async () => {
    const doc = await made("sheet"), { view } = await open(doc);
    expect(spare(view()).filter((id) => /^[A-Z]$/.test(id))).toEqual(["A", "B", "C", "D", "E"]);
    expect(spare(view()).filter((id) => /^\d+$/.test(id))).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(view()).toContain(`data-next="C4" data-edit="C4"`);
    expect(await doc.markup()).not.toMatch(/<(row|col|cell)\b/);
    // Nor is any of it there for whoever asks for the HTML, or for an earlier version.
    expect((await doc.view()).view).not.toContain("data-next");
  });

  it("gets the rows and columns up to where somebody types, and no more", async () => {
    const doc = await made("sheet"), { type, view } = await open(doc);
    expect((await type("B2", "Bread")).ok).toBe(true);
    expect(await grid(doc)).toEqual(["# | A | B", "1 |  | ", "2 |  | Bread"]);
    expect(view()).toContain(`<td data-id="B2" data-edit="B2"`);
    expect(spare(view())).toContain("C3");
    await type("A3", "=1+1");
    expect((await grid(doc)).at(-1)).toBe("3 | =1+1 → 2 | ");
    await doc.sound();
  });

  it("always has something empty below and beside what is there", async () => {
    const doc = await made("sheet"), { type, view } = await open(doc);
    await type("E10", "the last one");
    expect(spare(view()).filter((id) => /^([A-Z]|\d+)$/.test(id)).sort()).toEqual(["11", "12", "F"]);
    await type("F12", "further");
    expect(spare(view()).filter((id) => /^([A-Z]|\d+)$/.test(id)).sort()).toEqual(["13", "14", "G"]);
  });

  it("has columns that people can name, also one that isn't there yet, and a name can be taken away", async () => {
    const doc = await made("sheet"), { type, view } = await open(doc);
    await type("B", "  Price ");
    expect((await grid(doc))[0]).toBe("# | A | B Price");
    expect(await said(doc)).toBe("added the column A and the column Price");
    await type("B", "Cost & more", "Price");
    expect(view()).toContain(`<span data-edit="B" data-plain>Cost &amp; more</span>`);
    await type("B", " ", "Cost & more");
    expect((await grid(doc))[0]).toBe("# | A | B");
  });

  it("never gives a name twice, and nobody brings back what was deleted by typing", async () => {
    const doc = await made("sheet"), { type, view } = await open(doc);
    await type("C3", "x");
    await doc.read("ann");
    await doc.tool("ann", "artifact_sheet_edit", { remove: ["C", "3"] });
    expect(spare(view())).toEqual(expect.arrayContaining(["D", "4"]));
    expect(spare(view())).not.toContain("C");
    expect(await type("C1", "y")).toMatchObject({ ok: false, text: expect.stringContaining("no column C") });
    expect(await type("C", "y")).toMatchObject({ ok: false });
    expect(await type("A3", "y")).toMatchObject({ ok: false, text: expect.stringContaining("no row 3") });
    await type("D4", "z");
    expect(await grid(doc)).toEqual(["# | A | B | D", "1 |  |  | ", "2 |  |  | ", "4 |  |  | z"]);
    await doc.sound();
  });

  it("refuses what is far away or no cell at all, whole", async () => {
    const doc = await made("sheet"), { type } = await open(doc), before = await doc.markup();
    for (const id of ["Z1", "A99", "ZZ99999", "AAA1", "1", "sheet", "rows", "columns", "", "A0", "A1B", "__proto__"]) expect((await type(id, "x")).ok, id).toBe(false);
    expect((await type("A1", "  ")).ok).toBe(false);
    expect(await doc.markup()).toBe(before);
  });

  it("begun in a draft and in the document at once, the two come together in a merge", async () => {
    const doc = await made("sheet");
    await doc.stub.fork(agent("ann"), "mine");
    await (await open(doc)).type("A1", "Bread");
    await (await open(doc, person("Leo"), "mine")).type("B1", "7");
    expect((await doc.stub.merge(person("Leo"), "mine", true)).ok).toBe(true);
    expect(await grid(doc)).toEqual(["# | A | B", "1 | Bread | 7"]);
    await doc.sound();
  });

  it("is taken back in one step, and can be begun again", async () => {
    const doc = await made("sheet"), { type, ask, view } = await open(doc);
    await type("B2", "Bread");
    expect((await ask({ t: "undo" })).ok).toBe(true);
    expect(await doc.markup()).not.toMatch(/<(row|col|cell)\b/);
    // From the top again, and not where the names go on that nobody can see.
    await until(() => view().includes(`data-next="A1"`));
    await type("A1", "Tart");
    expect(await grid(doc)).toEqual(["# | A", "1 | Tart"]);
    await ask({ t: "undo" });
    expect(await doc.markup()).not.toMatch(/<(row|col|cell)\b/);
    await doc.sound();
  });

  it("two people in the same empty row end up in one row", async () => {
    const doc = await made("sheet"), [mia, leo] = [await open(doc), await open(doc, person("Leo"))];
    await Promise.all([mia.type("A1", "Bread"), leo.type("B1", "7")]);
    expect(await grid(doc)).toEqual(["# | A | B", "1 | Bread | 7"]);
    await until(() => mia.view() === leo.view());
    // In the same cell the last one stays, and is told.
    expect((await mia.type("B1", "8")).text).toContain("Yours were kept");
    expect((await mia.type("B1", "9", "8")).text).not.toContain("Yours were kept");
  });

  it("what an agent adds goes on from there, and nobody has to start again to see it", async () => {
    const doc = await made("sheet"), { type, view } = await open(doc);
    await type("A1", "Bread");
    await doc.read("ann");
    await doc.tool("ann", "artifact_sheet_edit", { columns: [{ title: "Price" }], rows: [{ values: ["Tart", 4] }] });
    await until(() => view().includes("Tart"));
    expect(await grid(doc)).toEqual(["# | A | B Price", "1 | Bread | ", "2 | Tart | 4"]);
    expect(view()).not.toBe("MISSED A CHANGE");
  });

  it("a server that has slept in between still sends what fits what the page has", async () => {
    const doc = await made("sheet"), { type, view } = await open(doc);
    await type("A1", "one");
    await inside(doc.stub, (object) => object.shown.clear());
    await type("C2", "two");
    expect(view()).toContain(`data-id="C2"`);
    expect(view()).not.toBe("MISSED A CHANGE");
  });

  it("in a draft too, and comparing it marks only what somebody typed", async () => {
    const doc = await made("sheet");
    await doc.stub.fork(agent("ann"), "more");
    const { type, ask, got } = await open(doc, person("Mia"), "more");
    await type("A1", "Bread");
    await ask({ t: "compare", on: true }).catch(() => {});
    const compared = got.filter((m) => m.t === "compared").at(-1);
    expect(compared).toMatchObject({ first: true, ids: expect.arrayContaining(["A1"]) });
    expect(JSON.stringify(compared.data)).not.toContain("data-next");
    expect(await doc.markup()).not.toContain("<cell");
  });
});

describe("a diagram", () => {
  const press = (input: object) => ({ t: "command", name: "edit", input });
  const shapes = async (doc: Handle) => (await doc.markup()).split("\n").filter((l) => l.startsWith("<shape")).map(idIn);
  /** What the buttons of a view would send. */
  const buttons = (view: string) => [...view.matchAll(/<button type="button" ([^>]*?)data-command="edit" data-command-input="([^"]*)">([^<]*)/g)].map(([, more, input, label]) => ({ more: more!, label: label!, input: JSON.parse(input!.replaceAll("&quot;", '"').replaceAll("&amp;", "&")) }));

  it("begins with one button, gets shapes one after the other, and they are joined", async () => {
    const doc = await made("diagram"), { ask, type, view } = await open(doc);
    expect(buttons(view()).map((b) => b.label)).toEqual(["Add the first shape"]);
    expect((await ask(press(buttons(view())[0]!.input))).ok).toBe(true);
    const [first] = await shapes(doc);
    await type(first!, "Order");
    // The button on a shape makes the next one and the arrow to it.
    const next = buttons(view()).find((b) => b.more.includes('class="next"'))!;
    expect(next.more).toContain("after “Order”");
    await ask(press(next.input));
    const second = (await shapes(doc))[1]!;
    expect(await doc.markup()).toMatch(new RegExp(`<arrow [^>]*from="${first}" to="${second}"`));
    await ask(press(buttons(view()).find((b) => b.label === "Add a shape")!.input));
    const third = (await shapes(doc))[2]!;
    expect((await ask(press({ connect: [{ from: second, to: third }] }))).ok).toBe(true);
    expect((await doc.markup()).match(/<arrow/g)).toHaveLength(2);
    // Nothing lies over anything else, though nobody has said where it goes.
    expect((await doc.tool("ann", "artifact_diagram_edit", { add: [] })).text).not.toContain("overlap");
    await doc.sound();
  });

  it("the buttons are for the page that people look at, and joining is offered once there are two shapes", async () => {
    const doc = await made("diagram"), { ask, view } = await open(doc);
    await ask(press({ add: [{ name: "a", text: "One" }] }));
    expect(view()).not.toContain("data-command-pick");
    await ask(press({ add: [{ name: "b", text: "Two" }] }));
    expect(view()).toContain(`data-command-pick="connect.0.from connect.0.to"`);
    expect((await doc.view()).view).not.toMatch(/data-command|<button/);
  });

  it("what a shape says can't get out of the button that names it", async () => {
    const doc = await made("diagram"), { ask, view } = await open(doc);
    await ask(press({ add: [{ name: "a", text: `"><img src=x> data-command="x"` }] }));
    expect(view()).not.toContain("<img");
    expect(buttons(view()).every((b) => b.input.add)).toBe(true);
  });

  it("each step is the person's own and can be taken back. Whoever may only look can't take one", async () => {
    const doc = await made("diagram"), { ask } = await open(doc);
    await ask(press({ add: [{ name: "a", text: "One" }] }));
    expect((await doc.log()).at(-1)).toMatchObject({ name: "Mia", kind: "person", tool: "artifact_diagram_edit" });
    const reader = await open(doc, callerFor({ sub: "Kim", max: "view" }));
    for (const message of [press({ add: [{ name: "b", text: "Two" }] }), { t: "title", text: "Mine" }, { t: "begin" }]) expect((await reader.ask(message)).ok).toBe(false);
    await ask({ t: "undo" });
    expect(await shapes(doc)).toEqual([]);
  });
});

describe("an app", () => {
  it("that is empty says so, and begins with a list that works", async () => {
    const doc = await made("app"), { ask, hello, last } = await open(doc);
    expect(hello).toMatchObject({ blank: true, view: "" });
    expect((await ask({ t: "begin" })).ok).toBe(true);
    expect(last()).toMatchObject({ blank: false, restart: true, entry: { tool: "begin", kind: "person", who: "Mia" } });
    const { view, data } = await doc.view();
    expect(view).toContain("artifact.onChange");
    expect(data).toEqual({ things: [] });
    expect((await ask({ t: "command", name: "data", input: { put: [{ collection: "things", fields: { what: "Bread", done: false } }] } })).ok).toBe(true);
    expect((await doc.view()).data).toMatchObject({ things: [{ what: "Bread", done: false }] });
    await doc.sound();
  });
  it("is begun once, by people, and never over something that is there", async () => {
    const doc = await made("app"), [mia, leo, bot] = [await open(doc), await open(doc, person("Leo")), await open(doc, agent("bot"))];
    expect((await bot.ask({ t: "begin" })).ok).toBe(false);
    await mia.ask({ t: "begin" });
    const before = await doc.markup();
    expect(await leo.ask({ t: "begin" })).toMatchObject({ ok: false, text: expect.stringContaining("already") });
    expect(await doc.markup()).toBe(before);
    await mia.ask({ t: "undo" });
    expect(mia.last()).toMatchObject({ blank: true });
  });
  it("other types have nothing of the kind, unless they say so", async () => {
    for (const type of ["html", "sheet", "diagram"]) expect((await (await open(await made(type))).ask({ t: "begin" })).ok, type).toBe(false);
    const { starter } = new Types(builtInTypes).info().find((t) => t.name === "app")!;
    expect(starter).toEqual({ label: "Start with a list", about: expect.any(String) });
    expect(new Types(builtInTypes).info().find((t) => t.name === "sheet")).not.toHaveProperty("starter");
    const app = builtInTypes.find((t) => t.name === "app")!;
    for (const bad of [{ label: "x", about: "y" }, { label: " ", about: "y", fill() {} }, null]) expect(() => new Types([{ ...app, starter: bad as any }])).toThrow("its starter needs");
  });
});

describe("the title", () => {
  it.each(["html", "slides", "sheet", "diagram", "app"])("of a document of the type %s is changed by hand", async (type) => {
    const doc = await made(type), { ask, hello, last } = await open(doc);
    expect(hello.retitles).toBe(true);
    expect((await ask({ t: "title", text: `  Bread & <b>"butter"</b>\n ` })).ok).toBe(true);
    expect(last()).toMatchObject({ title: `Bread & <b>"butter"</b>`, entry: { tool: "title", who: "Mia" } });
    expect((await doc.view()).title).toBe(`Bread & <b>"butter"</b>`);
    expect((await doc.log()).at(-1)!.ops).toHaveLength(1);
    await ask({ t: "undo" });
    expect((await doc.view()).title).toBe("Untitled");
    await doc.sound();
  });
  it("is never empty or endless, and not for an agent here, who has its tools", async () => {
    const doc = await made("sheet"), { ask } = await open(doc);
    for (const text of ["", "  \n ", "x".repeat(5000)]) expect((await ask({ t: "title", text })).ok).toBe(false);
    expect((await ask({ t: "title" })).ok).toBe(false);
    expect((await (await open(doc, agent("ann"))).ask({ t: "title", text: "Mine" })).ok).toBe(false);
    expect((await doc.view()).title).toBe("Untitled");
  });
  it("of a draft is the draft's until it is merged", async () => {
    const doc = await made("diagram");
    await doc.stub.fork(agent("ann"), "other");
    await (await open(doc, person("Mia"), "other")).ask({ t: "title", text: "Another" });
    expect([(await doc.view()).title, (await doc.view("other")).title]).toEqual(["Untitled", "Another"]);
  });

  describe("of a type from a host", () => {
    const note = (more: Partial<DocType> = {}): DocType => ({
      name: "note", label: "Note", about: "One line.", guide: "## Short", schema: { root: "note", elements: { note: { children: ["line"], attribute: (name) => (name === "title" ? null : "no") }, line: { text: "plain" } } },
      start: () => `<note title="Old"><line>First</line></note>`, title: (doc) => doc.nodes.get(doc.root)!.props.title ?? "", view: () => "<p></p>", ...more,
    });
    const first = { title: (doc: any) => doc.nodes.get(doc.nodes.get(doc.root).children[0])?.props["#text"] ?? "" };
    const on = (type: DocType, run: (o: any, ask: (m: object) => any, hello: any) => unknown) => inside(fresh("host").stub, async (_o, state) => {
      const o = new (artifactWith(new Types([type])))(state, env as any) as any, sent: any[] = [];
      await o.create(agent("ann"), "x", "note", "Old");
      let n = 0;
      const socket = { deserializeAttachment: () => ({ caller: person("mia"), draft: "main", role: "edit" }), send: (m: string) => sent.push(JSON.parse(m)), close() {} };
      const ask = (m: object) => { o.webSocketMessage(socket, JSON.stringify({ command: `c${n++}`, ...m })); return sent.at(-1); };
      return run(o, ask, o.hello(person("mia"), "main", "edit"));
    });
    const title = (o: any) => o.content(person("r"), "main").title;

    it("that keeps it where most do needs nothing new", () => on(note(), (o, ask, hello) => {
      expect(hello.retitles).toBe(true);
      expect(ask({ t: "title", text: "New" }).ok).toBe(true);
      expect(title(o)).toBe("New");
    }));
    it("that takes it from what is in the document isn't offered it, and a try changes nothing", () => on(note(first), (o, ask, hello) => {
      expect(hello.retitles).toBe(false);
      expect(ask({ t: "title", text: "New" })).toMatchObject({ ok: false, text: expect.stringContaining("comes from what is in it") });
      expect(o.log(person("r"), "main")).toHaveLength(1);
    }));
    it("that has no title, or whose title fails, goes on working without", async () => {
      await on(note({ schema: { root: "note", elements: { note: { children: ["line"], attribute: () => "nothing" }, line: { text: "plain" } } }, start: () => `<note><line>First</line></note>`, title: () => "Fixed" }), (_o, _ask, hello) => { expect(hello.retitles).toBe(false); });
      await on(note({ retitle() { throw new Error("oh"); } }), (_o, ask, hello) => { expect(hello.retitles).toBe(false); expect(ask({ t: "title", text: "New" }).ok).toBe(false); });
    });
    it("whose own edit returns what it likes, and that draws in its own way, goes on as before", () => on(note({ view: (doc, from = "here") => `<p>${from}</p>`, edit: ((edit: any, id: string, value: string) => { edit.set(id, "#text", value); return "some text"; }) as any }), (o, ask, hello) => {
      expect(hello.view).toBe("<p>here</p>");
      const line = o.content(person("r"), "main").markup.match(/<line id="(\w+)"/)[1];
      const { ok, text } = ask({ t: "edit", id: line, value: "Second", base: "First" });
      expect([ok, text.split("\n").length]).toEqual([true, 1]);
    }));
    it("that says how it is changed is asked", () => on(note({ ...first, retitle: (edit, text) => edit.set(edit.node(edit.doc.root)!.children[0]!, "#text", text) }), (o, ask, hello) => {
      expect(hello.retitles).toBe(true);
      ask({ t: "title", text: "New" });
      expect(title(o)).toBe("New");
    }));
  });
});
