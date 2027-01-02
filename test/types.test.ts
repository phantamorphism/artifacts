// The contract of a document type, tried with types that the package doesn't know: the one in example/, and small ones
// made to be awkward. A new version of a type means new code, and with that a new object on the same storage. So these
// tests make the object themselves, with the types it is to know.
import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { checklist } from "../example/checklist";
import { artifactWith } from "../src/artifact";
import { command, defineType, EditError, escape, only, query } from "../src/contract";
import type { Doc, DocType, Edit } from "../src/contract";
import { ChainCheck } from "../src/core/chain";
import { readInput } from "../src/core/input";
import type { Input } from "../src/core/input";
import { applyLines, sum } from "../src/core/patch";
import { Types } from "../src/registry";
import { serveArtifacts } from "../src/serve";
import { signPass } from "../src/pass";
import { builtInTypes } from "../src/types";
import { agent, callerFor, fresh, idIn, inside, person, until } from "./helpers";
import type { Handle } from "./helpers";

type R = { ok: boolean; code: string; text: string; note: string | null };
/** Runs something on a document as a server would that knows these types. */
const on = (doc: Handle, types: DocType[], run: (o: any) => unknown) => inside(doc.stub, (_o, state) => run(new (artifactWith(new Types(types)))(state, env as any)));
const markup = (o: any, draft = "main", at?: number): string => o.content(person("reader"), draft, at).markup;
const idOf = (o: any, text: string, draft = "main") => idIn(markup(o, draft).split("\n").find((l) => l.includes(text))!);
const ann = agent("ann"), ben = agent("ben"), mia = person("mia");
const LIST = `<checklist title="Trip"><item>Socks</item><item>Torch</item></checklist>`;

/** The smallest type there can be. */
const note = (more: Partial<DocType> = {}): DocType => ({
  name: "note", label: "Note", about: "One line.", guide: "## Keep it short", schema: { root: "note", elements: { note: { children: ["line"], attribute: only({ title: null }) }, line: { text: "plain" } } },
  start: (title) => `<note title="${title}"></note>`, title: (doc) => doc.nodes.get(doc.root)!.props.title ?? "", view: (doc) => `<p>${escape(doc.nodes.get(doc.root)!.children.map((c) => doc.nodes.get(c)!.props["#text"]).join(" "))}</p>`, ...more,
});

/** A note that can be asked for a line, and told one. */
const asked = note({
  queries: { query: query({ description: "One line.", input: { type: "object", required: ["nth"], properties: { nth: { type: "integer", minimum: 0 } } }, run(doc, { nth }) {
    const id = doc.nodes.get(doc.root)!.children[nth]; if (!id) throw new EditError("no_such_node", "there is no such line"); return { text: doc.nodes.get(id)!.props["#text"]!, read: [id] };
  } }) },
  commands: { say: command({ description: "Say it otherwise.", input: { type: "object", required: ["id", "text"], properties: { id: { type: "string" }, text: { type: "string" } } }, run(edit, { id, text }) { edit.set(id, "#text", text); } }) },
});

describe("a type from outside the package", () => {
  it("answers questions, also to somebody who may only view, and what an answer shows whole counts as read", () => on(fresh("list"), [asked], async (o) => {
    await o.create(ann, "x", "note", "N", `<note title="N"><line>one</line><line>two</line></note>`);
    const viewer = callerFor({ sub: "vic", kind: "agent", share: "view" }), first = idOf(o, "one");
    expect(o.ask(ben, "main", "artifact_note_query", { nth: 1 })).toMatchObject({ ok: true, text: "two" });
    expect(o.ask(ben, "main", "artifact_note_query", { nth: 9 })).toMatchObject({ ok: false, code: "no_such_node" });
    expect(o.ask(ben, "main", "artifact_note_query", {})).toMatchObject({ ok: false, code: "bad_input" });
    expect(o.ask(ben, "main", "artifact_other_query", {})).toMatchObject({ ok: false, code: "wrong_tool" });
    // Only what the answer said it shows has been read.
    expect(o.typeTool(ben, "main", "artifact_note_say", { id: first, text: "1" })).toMatchObject({ ok: false, code: "not_read" });
    expect(o.typeTool(ben, "main", "artifact_note_say", { id: idOf(o, "two"), text: "2" })).toMatchObject({ ok: true });
    expect(o.ask(viewer, "main", "artifact_note_query", { nth: 0 }).code).toBe(o.read(viewer, "main").code);
    expect(o.log(person("reader"), "main")).toHaveLength(2);
  }));

  it("is made, read, changed by its commands, and by the tools that every type has", () => on(fresh("list"), [checklist], async (o) => {
    expect(await o.create(ann, "x", "checklist", "Trip", LIST)).toMatchObject({ ok: true });
    const added: R = o.typeTool(ann, "main", "artifact_checklist_add", { items: ["Map", "<b>Rope</b>"] });
    expect(added.text).toMatch(/New items: \w{5}, \w{5}\./);
    expect(o.typeTool(ann, "main", "artifact_checklist_tick", { id: idOf(o, "Map") }).ok).toBe(true);
    expect(o.move(ann, "main", idOf(o, "Map"), { before: idOf(o, "Socks") }).ok).toBe(true);
    expect(o.edit(ann, "main", [{ old_string: "Torch", new_string: "Two torches" }]).ok).toBe(true);
    const { html, title } = o.content(mia, "main");
    expect(title).toBe("Trip");
    expect(html).toMatch(/1 of 4 done[\s\S]*Map[\s\S]*ann[\s\S]*Socks[\s\S]*Two torches[\s\S]*&lt;b&gt;Rope/);
    expect(html).not.toContain("<b>Rope");
    expect(o.grep(ann, "main", "rope").text).toContain("&lt;b&gt;Rope");
    expect(o.sound("main")).toBe(true);
  }));

  it("gets protection against stale edits, drafts, merging and history without a word about them", () => on(fresh("list"), [checklist], async (o) => {
    await o.create(ann, "x", "checklist", "Trip", LIST);
    const socks = idOf(o, "Socks"), torch = idOf(o, "Torch");
    expect(o.typeTool(ben, "main", "artifact_checklist_tick", { id: socks })).toMatchObject({ ok: false, code: "not_read" });
    o.read(ben, "main");
    o.fork(ben, "d");
    o.typeTool(ben, "d", "artifact_checklist_tick", { id: socks });
    o.typeTool(ben, "d", "artifact_checklist_add", { items: ["Rope"] });
    o.typeTool(ann, "main", "artifact_checklist_tick", { id: torch });
    o.typeTool(ann, "main", "artifact_checklist_add", { items: ["Map"] });
    expect(o.merge(ben, "d", true)).toMatchObject({ ok: true });
    expect(markup(o).match(/done="yes"/g)).toHaveLength(2);
    expect(markup(o)).toMatch(/Rope[\s\S]*Map|Map[\s\S]*Rope/);
    o.restoreVersion(mia, "main", 1);
    expect(markup(o)).not.toMatch(/done|Rope|Map/);
    expect(o.sound("main")).toBe(true);
  }));

  it("checks what a command is given before the type sees it, and what the type did after", () => on(fresh("list"), [checklist], async (o) => {
    await o.create(ann, "x", "checklist", "Trip", LIST);
    const before = markup(o);
    for (const input of [{}, { items: [] }, { items: [""] }, { items: [5] }, { items: Array(101).fill("x") }, null, "x", []]) expect(o.typeTool(ann, "main", "artifact_checklist_add", input), JSON.stringify(input)).toMatchObject({ ok: false, code: "bad_input" });
    expect(o.typeTool(ann, "main", "artifact_checklist_tick", { id: "nope" })).toMatchObject({ code: "no_such_node" });
    for (let i = 0; i < 4; i++) o.typeTool(ann, "main", "artifact_checklist_add", { items: Array(100).fill("x") });
    expect(o.typeTool(ann, "main", "artifact_checklist_add", { items: Array(100).fill("x") })).toMatchObject({ code: "schema", text: expect.stringContaining("at most 500") });
    expect(o.typeTool(ann, "main", "artifact_sheet_edit", {})).toMatchObject({ code: "wrong_tool", text: expect.stringContaining("artifact_checklist_add") });
    o.restoreVersion(mia, "main", 1);
    expect(markup(o)).toBe(before);
  }));

  it("only its schema decides what can be in a document", () => on(fresh("list"), [checklist], async (o) => {
    for (const [i, bad] of [`<checklist><script>1</script></checklist>`, `<checklist><item onclick="x">a</item></checklist>`, `<checklist><item done="maybe">a</item></checklist>`, `<article><h1>a</h1></article>`].entries()) {
      expect(await o.create(ann, `x${i}`, "checklist", "T", bad)).toMatchObject({ ok: false, code: "schema" });
    }
    expect((await o.create(ann, "x", "checklist", "T")).ok).toBe(true);
  }));
});

describe("a new version of a type", () => {
  const upper = { text: "plain", attribute: only({ mark: /^(high|low)$/ }) } as const;
  const one = note();
  /** Lines get a mark, and there is always a last line. */
  const two = note({ version: 2, schema: { root: "note", elements: { note: { children: ["line", "end"], attribute: only({ title: null }) }, line: upper, end: { text: "plain" } } },
    check: (doc) => (doc.nodes.get(doc.root)!.children.some((c) => doc.nodes.get(c)!.kind === "end") ? null : "it needs an <end>"),
    start: (title) => `<note title="${title}"><end></end></note>`,
    upgrades: { 2: (edit) => { for (const n of [...edit.doc.nodes.values()]) if (n.kind === "line") edit.set(n.id, "mark", "low"); edit.insert(edit.last(edit.doc.root), "end", { "#text": "The end" }); } } });
  const three = { ...two, version: 3, upgrades: { ...two.upgrades, 3: (edit: any) => { for (const n of [...edit.doc.nodes.values()]) if (n.props.mark) edit.set(n.id, "mark", "high"); } } };

  it("reaches a document when it is next opened, as one change in its history, and is not done twice", async () => {
    const doc = fresh("note");
    await on(doc, [one], async (o) => { await o.create(ann, doc.name, "note", "N", `<note title="N"><line>a</line></note>`); });
    for (let i = 0; i < 2; i++) await on(doc, [three], (o) => {
      expect(markup(o)).toMatch(/<line id="\w+" mark="high">a<\/line>\n<end id="\w+">The end<\/end>/);
      expect(o.log(mia, "main")).toMatchObject([{ tool: "artifact_create" }, { tool: "artifact_upgrade", name: "Server" }]);
      expect(o.history(ann, "main").text).toContain("brought it up to version 3 of its type");
      expect(o.sound("main")).toBe(true);
    });
  });

  it("a draft made before it still merges cleanly, and what a step put in is one thing on both sides", async () => {
    const doc = fresh("note");
    await on(doc, [one], async (o) => {
      await o.create(ann, doc.name, "note", "N", `<note title="N"><line>a</line><line>b</line></note>`);
      o.fork(ann, "d");
      o.edit(ann, "d", [{ old_string: ">a<", new_string: ">A<" }]);
      o.read(ann, "main");
      o.edit(ann, "main", [{ old_string: ">b<", new_string: ">B<" }]);
    });
    await on(doc, [three], (o) => {
      expect(markup(o, "d")).toContain(">A<");
      const end = idOf(o, "The end");
      expect(idOf(o, "The end", "d")).toBe(end);
      expect(o.merge(ann, "d", true)).toMatchObject({ ok: true });
      expect(markup(o)).toMatch(/high">A<[\s\S]*high">B</);
      expect(markup(o).match(/<end /g)).toHaveLength(1);
      expect(o.sound("main")).toBe(true);
    });
  });

  it("an agent may still settle a conflict afterwards, because what the server did is nobody's change", async () => {
    const doc = fresh("note");
    await on(doc, [one], async (o) => {
      await o.create(ann, doc.name, "note", "N", `<note title="N"><line>a</line></note>`);
      o.fork(ann, "d");
      o.edit(ann, "d", [{ old_string: ">a<", new_string: ">x<" }]);
      o.read(ann, "main");
      o.edit(ann, "main", [{ old_string: ">a<", new_string: ">y<" }]);
    });
    await on(doc, [two], (o) => {
      const { merge } = o.merge(ann, "d", false);
      expect([merge.conflicts.length, merge.people]).toEqual([1, []]);
      expect(o.merge(ann, "d", true, { [merge.conflicts[0].key]: "draft" })).toMatchObject({ ok: true });
    });
  });

  it("earlier versions can be looked at and brought back, in the shape they would have now", async () => {
    const doc = fresh("note");
    await on(doc, [one], async (o) => {
      await o.create(ann, doc.name, "note", "N", `<note title="N"><line>first</line></note>`);
      o.edit(ann, "main", [{ old_string: "first", new_string: "second" }]);
    });
    await on(doc, [two], (o) => {
      expect(markup(o, "main", 1)).toMatch(/mark="low">first<[\s\S]*The end/);
      const end = idOf(o, "The end");
      expect(o.restoreVersion(mia, "main", 1)).toMatchObject({ ok: true });
      expect(markup(o)).toMatch(/mark="low">first</);
      expect(idOf(o, "The end")).toBe(end);
      expect(o.log(mia, "main").at(-1).ops).toHaveLength(1);
    });
  });

  describe("when a step replaces or adds many", () => {
    const old = note({ schema: { root: "note", elements: { note: { children: ["line"], attribute: only({ title: null }) }, line: { text: "plain", attribute: only({ done: /^yes$/ }) } } } });
    const now = (step: (edit: Edit) => void) => note({ version: 2, upgrades: { 2: step }, schema: { root: "note", elements: { note: { children: ["task", "row"], attribute: only({ title: null }) }, row: { children: ["task"] }, task: { text: "plain", attribute: only({ done: /^yes$/ }) } } } });
    const lines = (edit: Edit) => [...edit.doc.nodes.values()].filter((n) => n.kind === "line");
    const start = async (o: any, name: string) => {
      await o.create(ann, name, "note", "N", `<note title="N"><line>Rent</line><line>Call</line></note>`);
      o.fork(ann, "d");
      o.edit(ann, "d", [{ old_string: `>Call`, new_string: ` done="yes">Call` }]);
      o.read(ann, "main");
      o.edit(ann, "main", [{ old_string: `<line id="${idOf(o, "Rent")}">`, new_string: `<line>Flights</line><line id="${idOf(o, "Rent")}">` }]);
    };
    it("a draft's change stays with the thing it was made to", async () => {
      for (const step of [
        (edit: Edit) => { for (const n of lines(edit)) edit.rename(n.id, "task"); },
        (edit: Edit) => { for (const n of lines(edit)) { edit.rename(n.id, "task"); const row = edit.insert({ parent: n.parent, after: n.id }, "row", {}, `row-${n.id}`); edit.move(n.id, { parent: row, after: null }); } },
        (edit: Edit) => { for (const n of lines(edit)) { edit.insert({ parent: n.parent, after: n.id }, "task", { ...n.props }, `t-${n.id}`); edit.remove(n.id); } },
      ]) {
        const doc = fresh("many");
        await on(doc, [old], (o) => start(o, doc.name));
        await on(doc, [now(step)], (o) => {
          expect(o.merge(ann, "d", true)).toMatchObject({ ok: true });
          expect(markup(o)).toMatch(/done="yes">Call/);
          expect(markup(o).match(/done/g)).toHaveLength(1);
          expect(o.sound("main")).toBe(true);
        });
      }
    });
    it("a step that leaves open which is which is refused, instead of mixing things up later", async () => {
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      const doc = fresh("many");
      await on(doc, [old], (o) => start(o, doc.name));
      await on(doc, [now((edit) => { for (const n of lines(edit)) { edit.insert({ parent: n.parent, after: n.id }, "task", { ...n.props }); edit.remove(n.id); } })], (o) => {
        expect(o.read(ann, "main")).toMatchObject({ code: "type_failed", text: expect.stringContaining("more than one <task>") });
      });
      quiet.mockRestore();
    });
    it("a person's words in a conflict are still theirs after the step has replaced what holds them", async () => {
      const doc = fresh("many");
      await on(doc, [old], async (o) => {
        await o.create(ann, doc.name, "note", "N", `<note title="N"><line>a</line></note>`);
        o.fork(ann, "d");
        o.edit(ann, "d", [{ old_string: ">a<", new_string: ">agent words<" }]);
        o.typed(mia, "main", idOf(o, ">a<"), "person words", null, "c1");
      });
      await on(doc, [now((edit) => { for (const n of lines(edit)) { edit.insert({ parent: n.parent, after: n.id }, "task", { ...n.props }, `t-${n.id}`); edit.remove(n.id); } })], (o) => {
        const { merge } = o.merge(ann, "d", false);
        expect(merge.people).toHaveLength(1);
        expect(o.merge(ann, "d", true, { [merge.people[0]]: "draft" })).toMatchObject({ ok: false, code: "not_allowed" });
      });
    });
    it("a large document takes the step in several changes, and every version of it can still be shown", async () => {
      const doc = fresh("many");
      await on(doc, [old], async (o) => { await o.create(ann, doc.name, "note", "N", `<note title="N">${`<line>${"x".repeat(1000)}</line>`.repeat(1000)}</note>`); });
      await on(doc, [now((edit) => { for (const n of lines(edit)) { edit.insert({ parent: n.parent, after: n.id }, "task", { ...n.props }, `t-${n.id}`); edit.remove(n.id); } })], (o) => {
        const log = o.log(mia, "main");
        expect(log.length).toBeGreaterThan(2);
        const whole = markup(o);
        expect(whole.match(/<task /g)).toHaveLength(1000);
        for (let at = 1; at <= log.length; at++) expect(markup(o, "main", at) === whole, String(at)).toBe(true);
        expect(o.sound("main")).toBe(true);
      });
    });
  });

  it("a name can be used again after a document that got stuck was removed for good", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const doc = fresh("note");
    await on(doc, [one], async (o) => { await o.create(ann, doc.name, "note", "N"); });
    await on(doc, [{ ...two, upgrades: { 2: () => { throw new Error("oops"); } } }], async (o) => {
      expect(await o.destroy(mia)).toMatchObject({ ok: true });
      expect(await o.create(ann, doc.name, "note", "Again")).toMatchObject({ ok: true });
      expect(o.read(ann, "main")).toMatchObject({ ok: true });
    });
    quiet.mockRestore();
  });

  it("somebody can take back what they did before the step, and it comes back in its present shape", async () => {
    const doc = fresh("note");
    await on(doc, [one], async (o) => {
      await o.create(ann, doc.name, "note", "N", `<note title="N"><line>a</line><line>b</line></note>`);
      const line = markup(o).split("\n").find((l: string) => l.includes(">b<"))!;
      expect(o.edit(ann, "main", [{ old_string: line, new_string: "" }])).toMatchObject({ ok: true });
    });
    await on(doc, [two], (o) => {
      expect(markup(o)).not.toContain(">b<");
      expect(o.undo(ann, "main")).toMatchObject({ ok: true });
      expect(markup(o)).toMatch(/<line [^>]*mark="low"[^>]*>b</);
      expect(markup(o).match(/The end/g)).toHaveLength(1);
      expect(o.sound("main")).toBe(true);
    });
  });

  it("a deleted draft takes the steps when it comes back", async () => {
    const doc = fresh("note");
    await on(doc, [one], async (o) => { await o.create(ann, doc.name, "note", "N", `<note title="N"><line>a</line></note>`); o.fork(ann, "d"); await o.remove(mia, "d"); });
    await on(doc, [two], async (o) => {
      expect(await o.bringBack(mia, "d")).toMatchObject({ ok: true });
      expect(markup(o, "d")).toContain("The end");
    });
  });

  it("a step that fails or leaves something invalid changes nothing, says why, and the document can still be deleted", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const doc = fresh("note");
    await on(doc, [one], async (o) => { await o.create(ann, doc.name, "note", "Kept title", `<note title="Kept title"><line>a</line></note>`); });
    for (const [step, why] of [[() => { throw new Error("oops"); }, "oops"], [(edit: any) => { edit.set(edit.doc.root, "title", "changed"); }, "needs an <end>"]] as const) {
      await on(doc, [{ ...two, upgrades: { 2: step } }], async (o) => {
        const refused = o.read(ann, "main");
        expect(refused).toMatchObject({ ok: false, code: "type_failed" });
        expect(refused.text).toContain(why);
        expect(o.content(mia, "main")).toMatchObject({ refused: { code: "type_failed" } });
        expect(o.info(mia)).toMatchObject({ title: "Kept title", seq: 1 });
      });
    }
    await on(doc, [two], async (o) => { expect(markup(o)).toContain("The end"); expect(await o.remove(mia, "main")).toMatchObject({ ok: true }); });
    quiet.mockRestore();
  });

  it("a server with an older version leaves a newer document alone", async () => {
    const doc = fresh("note");
    await on(doc, [two], async (o) => { await o.create(ann, doc.name, "note", "N"); });
    await on(doc, [one], (o) => { expect(o.edit(ann, "main", [{ old_string: "N", new_string: "M" }])).toMatchObject({ ok: false, text: expect.stringContaining("version 2") }); });
    await on(doc, [two], (o) => { expect(o.log(mia, "main")).toHaveLength(1); });
  });
});

describe("a document whose type isn't there", () => {
  it("says so, keeps everything, can be deleted and brought back, and opens again with the type", async () => {
    const doc = fresh("gone");
    await on(doc, [checklist], async (o) => { await o.create(ann, doc.name, "checklist", "Trip", LIST); });
    await on(doc, builtInTypes, async (o) => {
      for (const refused of [o.read(ann, "main"), o.edit(ann, "main", [{ old_string: "a", new_string: "b" }]), o.typeTool(ann, "main", "artifact_checklist_add", { items: ["x"] })]) expect(refused).toMatchObject({ ok: false, code: "no_such_type" });
      expect(o.content(mia, "main")).toMatchObject({ refused: { code: "no_such_type" } });
      expect(o.info(mia)).toMatchObject({ type: "checklist", title: "Trip" });
      expect(o.log(mia, "main")).toHaveLength(1);
      expect(await o.remove(mia, "main")).toMatchObject({ ok: true });
      expect(await o.bringBack(mia, "main")).toMatchObject({ ok: true });
      // A viewer hears it too, instead of waiting for ever.
      const socket: WebSocket = (await o.fetch(new Request("http://x/?draft=main", { headers: { upgrade: "websocket", "x-artifact-caller": JSON.stringify(mia) } }))).webSocket;
      const got: any[] = [];
      socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
      socket.accept();
      await until(() => got.length > 0);
      expect(got[0]).toMatchObject({ t: "bye", code: 4404, reason: expect.stringContaining('"checklist"') });
    });
    await on(doc, [...builtInTypes, checklist], (o) => { expect(markup(o)).toContain("Socks"); });
  });
});

describe("a type with a mistake in it", () => {
  it("is a refused call and not a broken server: nothing is written, whichever part fails", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = () => { throw new TypeError("undefined is not a document"); };
    const run = { bang: command({ description: "x", input: { type: "object" }, run(edit) { edit.set(edit.doc.root, "title", "half done"); boom(); } }), say: command({ description: "x", input: { type: "object" }, run(edit) { edit.insert(edit.last(edit.doc.root), "line", { "#text": "x" }); } }) };
    const doc = fresh("bug");
    await on(doc, [note({ commands: run })], async (o) => {
      await o.create(ann, doc.name, "note", "N");
      expect(o.typeTool(ann, "main", "artifact_note_bang", {})).toMatchObject({ ok: false, code: "type_failed", text: expect.stringContaining("undefined is not a document") });
      expect(o.log(mia, "main")).toHaveLength(1);
      expect(markup(o)).not.toContain("half done");
    });
    for (const broken of [{ check: boom }, { follow: boom }]) await on(doc, [note({ commands: run, ...broken })], (o) => { expect(o.typeTool(ann, "main", "artifact_note_say", {})).toMatchObject({ code: "type_failed" }); expect(o.log(mia, "main")).toHaveLength(1); });
    await on(doc, [note({ commands: run, view: boom })], (o) => { expect(o.read(ann, "main").ok).toBe(true); expect(o.content(mia, "main")).toMatchObject({ refused: { code: "type_failed" } }); });
    await on(doc, [note({ commands: run, title: boom })], (o) => { expect(o.info(mia).title).toBe("N"); });
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
  it("also in what its schema allows, and also while a document takes a step", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const doc = fresh("bug");
    const schema = (attribute: () => null): DocType["schema"] => ({ root: "note", elements: { note: { children: ["line"], attribute: only({ title: null }) }, line: { text: "plain", attribute } } });
    await on(doc, [note({ schema: schema(() => null) })], async (o) => { await o.create(ann, doc.name, "note", "N", `<note title="N"><line a="1">x</line></note>`); });
    const bad = schema(() => { throw new SyntaxError("odd"); });
    await on(doc, [note({ schema: bad })], (o) => { expect(o.edit(ann, "main", [{ old_string: ">x<", new_string: ">y<" }])).toMatchObject({ code: "type_failed" }); });
    await on(doc, [note({ schema: bad, version: 2, upgrades: { 2: () => {} } })], async (o) => { expect(o.info(mia)).toMatchObject({ title: "N" }); expect(await o.remove(mia, "main")).toMatchObject({ ok: true }); });
    quiet.mockRestore();
  });
  it("a refusal it meant is passed on as it is, also from a copy of the package's own class", () => on(fresh("own"), [note({ commands: { no: command({ description: "x", input: { type: "object" }, run() { throw new EditError("bad_input", "not today"); } }), foreign: command({ description: "x", input: { type: "object" }, run() { throw Object.assign(new Error("nor tomorrow"), { [Symbol.for("artifacts.EditError")]: true, code: "bad_input" }); } }) } })], async (o) => {
    await o.create(ann, "x", "note", "N");
    expect(o.typeTool(ann, "main", "artifact_note_no", {})).toEqual({ ok: false, code: "bad_input", text: "not today", note: null });
    expect(o.typeTool(ann, "main", "artifact_note_foreign", {})).toMatchObject({ code: "bad_input", text: "nor tomorrow" });
  }));
});

it("a type's own tools count as work, whatever they are called: whoever adds to a checklist isn't done", () => on(fresh("list"), [checklist], async (o) => {
  await o.create(ann, "x", "checklist", "Trip", LIST);
  await o.wait(ann, "main", 0, true);
  o.read(ben, "main");
  expect(o.read(ben, "main").note).toContain("says its part is done");
  o.typeTool(ann, "main", "artifact_checklist_add", { items: ["Map"] });
  expect(o.read(ben, "main").note).not.toContain("done");
}));

describe("commands from inside the document", () => {
  const open = async (o: any, caller = mia) => {
    const sent: any[] = [];
    // As the runtime hands messages over, without a network between.
    const socket = { deserializeAttachment: () => ({ caller, draft: "main", role: "edit" }), send: (m: string) => sent.push(JSON.parse(m)), close: () => {} };
    let n = 0;
    return (message: object) => { o.webSocketMessage(socket, JSON.stringify({ command: `c${n++}-${Math.random()}`, ...message })); return sent.at(-1); };
  };

  it("run in the reader's name, and only those that the type allows there", () => on(fresh("click"), [checklist], async (o) => {
    await o.create(ann, "x", "checklist", "Trip", LIST);
    const ask = await open(o);
    expect(ask({ t: "command", name: "tick", input: { id: idOf(o, "Socks") } })).toMatchObject({ t: "done", ok: true });
    expect(o.log(mia, "main").at(-1)).toMatchObject({ name: "mia", kind: "person", tool: "artifact_checklist_tick" });
    const before = markup(o);
    for (const name of ["clear", "nope", "constructor", "__proto__", "toString", "", "edit"]) expect(ask({ t: "command", name, input: {} }), name).toMatchObject({ ok: false });
    for (const input of [{ id: 5 }, { id: "nope" }, null, [], "x"]) expect(ask({ t: "command", name: "tick", input })).toMatchObject({ ok: false });
    expect(markup(o)).toBe(before);
  }));
  it("are refused for somebody who may only read, and an agent there has to have read what it changes", () => on(fresh("click"), [checklist], async (o) => {
    await o.create(ann, "x", "checklist", "Trip", LIST);
    const id = idOf(o, "Socks");
    expect((await open(o, callerFor({ sub: "kim", max: "view" })))({ t: "command", name: "tick", input: { id } })).toMatchObject({ ok: false, text: expect.stringContaining("not change it") });
    expect((await open(o, ben))({ t: "command", name: "tick", input: { id } })).toMatchObject({ ok: false, text: expect.stringContaining("haven't read") });
    expect(o.log(mia, "main")).toHaveLength(1);
  }));
  it("text in a written document can't pose as one", async () => {
    const doc = fresh("pose");
    for (const attribute of ["data-command", "data-command-input", "data-command-value", "data-edit", "data-id"]) expect(await doc.create("html", "T", `<article><h1>T</h1><p ${attribute}="tick">x</p></article>`), attribute).toMatchObject({ ok: false, code: "schema" });
  });
});

describe("the server around it", () => {
  const base = "https://x.example/docs";
  const served = serveArtifacts({ path: "/docs", types: [...builtInTypes, checklist] });
  const get = async (path: string, init: RequestInit = {}) => served.fetch(new Request(base + path, { ...init, headers: { authorization: `Bearer ${await signPass(env.ARTIFACTS_SECRET, { space: "test", sub: "mia", kind: "person" } as any, 60)}` } }), env as any);

  it("offers its commands as tools, its guide, its frame and its contract", async () => {
    const { tools, reads } = await (await get("/v1/tools")).json() as { tools: { name: string; input_schema: any; description: string }[]; reads: string[] };
    expect(["artifact_read", "artifact_edit", "artifact_checklist_add"].map((name) => reads.includes(name))).toEqual([true, false, false]);
    const add = tools.find((t) => t.name === "artifact_checklist_add")!;
    expect(add.input_schema).toMatchObject({ type: "object", required: ["artifact", "items"], properties: { artifact: { type: "string" } } });
    expect(tools.map((t) => t.name)).toContain("artifact_sheet_edit");
    expect(tools.find((t) => t.name === "artifact_create")!.input_schema.properties.type.enum).toEqual(["html", "slides", "sheet", "diagram", "app", "checklist"]);
    const guide = await (await get("/v1/tools/artifact_guide", { method: "POST", body: `{"type":"checklist"}` })).json() as R;
    expect(guide.text).toContain("## A good checklist");
    const frame = await get("/frame/checklist");
    expect(await frame.text()).toContain("[aria-checked=true]");
    expect(frame.headers.get("content-security-policy")).toMatch(/script-src 'sha256-/);
    const { types } = await (await get("/v1/types")).json() as { types: any[] };
    expect(types.at(-1)).toMatchObject({ name: "checklist", version: 1, root: "checklist", markup: { create: true, edit: true }, commands: [{ name: "add", tool: "artifact_checklist_add", inView: true }, { name: "tick" }, { name: "clear", inView: false }] });
    expect(JSON.stringify(types)).not.toContain("=>");
  });
  it("tells the viewer about the types without letting their words out of the attribute", async () => {
    const odd = serveArtifacts({ types: [note({ label: `"><script>alert(1)</script>`, about: "50% $& %BASE%" })] });
    const page = await (await odd.fetch(new Request("https://x.example/view"), env as any)).text();
    expect(page).not.toContain("<script>alert");
    expect(page).toContain("50% $&amp; %BASE%");
  });
  it("without its own classes, says what is missing", async () => {
    const response = await get("/v1/documents", { method: "POST", body: JSON.stringify({ name: "mismatch", type: "checklist", title: "T" }) });
    expect(response.status).toBe(409);
    expect((await response.json() as R).text).toContain("export class Artifact extends documents.Artifact {}");
    expect((await get("/v1/documents", { method: "POST", body: JSON.stringify({ name: "mismatch", type: "nope", title: "T" }) })).status).toBe(400);
  });
});

describe("a type's own viewer", () => {
  const base = "https://x.example/docs";
  const lines = (doc: Doc) => doc.nodes.get(doc.root)!.children.map((id) => ({ id, text: doc.nodes.get(id)!.props["#text"]! }));
  const drawn = (script: string, more: Partial<DocType> = {}) => note({ viewer: { script, data: (doc) => ({ lines: lines(doc) }) }, ...more });
  const serve = (type: DocType) => { const served = serveArtifacts({ path: "/docs", types: [...builtInTypes, type] }); return (path: string) => served.fetch(new Request(base + path), env as any); };
  const policyOf = (r: Response) => Object.fromEntries(r.headers.get("content-security-policy")!.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));
  const print = async (text: string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))));
  const script = "artifact.viewer(() => {}); // </script><!--<script> é";

  it("is the only script that the frame lets in besides our own, by its exact address, and it gets nothing else", async () => {
    const get = serve(drawn(script));
    const frame = await get("/frame/note"), policy = policyOf(frame), page = await frame.text();
    const own = /<script>([\s\S]*?)<\/script>/.exec(page)![1]!;
    const [, src, integrity] = /<script defer src="([^"]+)" integrity="([^"]+)" crossorigin="anonymous"><\/script>/.exec(page)!;
    const address = new URL(src!, `${base}/frame/note`).href;
    expect(policy["script-src"]).toEqual([`'sha256-${await print(own)}'`, address]);
    expect(integrity).toBe(`sha256-${await print(script)}`);
    expect(new URL(address).pathname).toMatch(/^\/docs\/frame\/note\/[\w-]{43}\.js$/); // not a folder, which would let in all that is under it
    // Everything else is as strict as for a type without one.
    const { "script-src": _, ...rest } = policy, { "script-src": __, ...plain } = policyOf(await get("/frame/html"));
    expect(rest).toEqual(plain);
    expect(JSON.stringify(policy)).not.toMatch(/unsafe-inline'[^\]]*sha|unsafe-eval|strict-dynamic|same-origin/);
    expect(policy["script-src"]).not.toContain("'unsafe-inline'");
  });

  it("comes from that address as it is, to be kept for good, and nothing comes from any other", async () => {
    const large = `${script}\n${"x".repeat(1_500_000)}`;
    for (const text of [script, large]) {
      const get = serve(drawn(text));
      const src = /<script defer src="([^"]+)"/.exec(await (await get("/frame/note")).text())![1]!;
      const response = await get(`/frame/${src}`);
      expect(await response.text() === text).toBe(true);
      expect(Object.fromEntries(response.headers)).toMatchObject({ "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "access-control-allow-origin": "*", "cache-control": expect.stringContaining("immutable") });
      for (const other of ["/frame/note/x.js", "/frame/note/", `/frame/${src}/x`, `/frame/${src.replace("note", "html")}`, `/frame/${src.replace("note", "nope")}`, "/frame/html/viewer.js"]) {
        const refused = await get(other);
        expect([other, refused.status, refused.headers.get("cache-control")]).toEqual([other, 404, null]);
      }
    }
    const [a, b] = await Promise.all(["1", "2"].map(async (text) => /src="([^"]+)"/.exec(await (await serve(drawn(text))("/frame/note")).text())![1]));
    expect(a).not.toBe(b);
  });

  it("comes inside the page where nothing without a cookie gets through, as the only other script, whatever is in it", async () => {
    // Each means the same once it is written in another way, and the code around them stays as it is.
    const tricky = `const kept = ["</script>", \`<!-- \${1 < 2}\`, /<\\/SCRIPT>/.test("</SCRIPT>"), 1<script]; // </script><!--<script> é\r\nartifact.viewer(() => {});`;
    const inline = serveArtifacts({ path: "/docs", types: [...builtInTypes, drawn(tricky)], viewers: "inline" });
    const get = (path: string) => inline.fetch(new Request(base + path), env as any);
    const frame = await get("/frame/note"), policy = policyOf(frame), page = await frame.text();
    const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    expect(scripts).toHaveLength(2);
    expect(policy["script-src"]).toEqual(await Promise.all(scripts.map(async (text) => `'sha256-${await print(text)}'`)));
    expect(page).not.toMatch(/<script[^>]* src=|<!--/);
    expect(page.match(/<\/script/gi)).toHaveLength(2);
    expect(page.slice(page.lastIndexOf("</script>"))).toBe("</script></body></html>");
    expect(scripts[1]).toContain("1<script];");
    expect(page).toContain(" data-viewer");
    // The rest of the policy is the same, and types without a viewer are as they were.
    const { "script-src": _, ...rest } = policy, { "script-src": __, ...usual } = policyOf(await serve(drawn(tricky))("/frame/note"));
    expect(rest).toEqual(usual);
    expect(await (await get("/frame/html")).text()).toBe(await (await serve(drawn(tricky))("/frame/html")).text());
  });

  /** What a viewer is sent, as text, by a document that is open in it. */
  const watch = async (o: any, draft = "main") => {
    const socket: WebSocket = (await o.fetch(new Request(`http://x/?draft=${draft}`, { headers: { upgrade: "websocket", "x-artifact-caller": JSON.stringify(mia) } }))).webSocket;
    const got: any[] = [];
    socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
    socket.accept();
    await until(() => got.length > 0);
    return got;
  };

  it("gets its data when a document is opened, then what changed, and an earlier version or a draft as that was", () => on(fresh("drawn"), [drawn(script)], async (o) => {
    const evil = "</script><img src=x onerror=alert(1)>";
    await o.create(ann, "x", "note", "N", `<note title="N">${Array.from({ length: 200 }, (_, i) => `<line>line ${i}</line>`).join("")}<line>${escape(evil)}</line></note>`);
    const got = await watch(o);
    expect(got[0]).toMatchObject({ t: "hello", viewer: expect.any(String) });
    const { lines: all } = JSON.parse(got[0].data);
    expect([all.length, all[200].text]).toEqual([201, evil]); // as it is: nothing in the script may take it for markup
    expect(got[0].view).not.toContain("<img");
    o.edit(ann, "main", [{ old_string: ">line 7<", new_string: ">line seven<" }]);
    await until(() => got.some((m) => m.t === "change"));
    const { data, restart } = got.find((m) => m.t === "change");
    expect(restart).toBe(false);
    expect(JSON.parse(applyLines(got[0].data, data.patch)).lines[7].text).toBe("line seven");
    expect(JSON.stringify(data).length).toBeLessThan(150);
    expect(JSON.parse(o.version("main", 1).data).lines[7].text).toBe("line 7");
    o.fork(ann, "d");
    o.read(ann, "d");
    o.edit(ann, "d", [{ old_string: ">line 8<", new_string: ">draft<" }]);
    expect(JSON.parse((await watch(o, "d"))[0].data).lines[8].text).toBe("draft");
    expect((await watch(o))[0].data).not.toContain("draft");
  }));

  it("says when its script is another one, and that a type without one has none", async () => {
    const doc = fresh("drawn"), seen: unknown[] = [];
    for (const type of [drawn("1"), drawn("1"), drawn("2"), note()]) await on(doc, [type], async (o) => { await o.create(ann, doc.name, "note", "N"); seen.push((await watch(o))[0].viewer); });
    expect(seen).toEqual([seen[0], seen[0], expect.any(String), null]);
    expect(seen[2]).not.toBe(seen[0]);
  });

  describe("shows what a draft changes", () => {
    const both = (more: Partial<DocType> = {}, data = (doc: Doc): unknown => ({ lines: lines(doc) })) => note({ viewer: { script, data, compares: true }, ...more });
    const text = (json: string) => JSON.parse(json).lines.map((l: { text: string }) => l.text);
    const change = (o: any, was: string, now: string, draft = "main") => { o.read(ann, draft); const done: R = o.edit(ann, draft, [{ old_string: `>${was}<`, new_string: `>${now}<` }]); expect(done.text).toContain("Applied"); };
    const add = (o: any, line: string, draft = "main") => { o.read(ann, draft); expect((o.edit(ann, draft, [{ old_string: "</note>", new_string: `<line>${line}</line></note>` }]) as R).ok).toBe(true); };
    const start = async (o: any, names = ["one", "two", "three"]) => { await o.create(ann, "x", "note", "N", `<note title="N">${names.map((n) => `<line>${n}</line>`).join("")}</note>`); o.fork(ann, "d"); };
    /** Somebody who looks at a draft, and follows the messages as the page does. ask goes to the object that this test made. */
    const look = async (o: any, draft = "d") => {
      const known = new Set(o.ctx.getWebSockets());
      const got = await watch(o, draft);
      const socket = o.ctx.getWebSockets().find((s: WebSocket) => !known.has(s));
      let n = 0;
      return {
        got, all: (t: string) => got.filter((m) => m.t === t),
        ask: (message: object, to = o) => to.webSocketMessage(socket, JSON.stringify({ command: `look-${++n}`, ...message })),
        /** Waits for so many answers, and says what is on show after the last. */
        async sees(answers: number) {
          await until(() => got.filter((m) => m.t === "compared").length >= answers);
          let own = "", now: { before: string; data: string } | null = null;
          const next = (had: string, c: any) => { if (!c) return had; if (c.full !== undefined) return c.full; expect(sum(had)).toBe(c.sum); return applyLines(had, c.patch); };
          for (const m of got) {
            if (m.t === "hello") own = m.data;
            if (m.t === "change") own = next(own, m.data);
            if (m.t !== "compared") continue;
            if (m.why) { now = null; continue; }
            const had: { before: string; data: string } = m.first ? { before: own, data: own } : now!;
            now = { before: next(had.before, m.before), data: next(had.data, m.data) };
          }
          return now && { before: text(now.before), data: text(now.data) };
        },
      };
    };

    it("against main as it is now, and as it would be after the merge, which is what the merge then does", () => on(fresh("both"), [both()], async (o) => {
      await start(o);
      change(o, "one", "ONE", "d"); add(o, "from the draft", "d");
      change(o, "three", "THREE"); // main has gone on
      const v = await look(o);
      v.ask({ t: "compare", on: true });
      const seen = (await v.sees(1))!;
      expect(seen).toEqual({ before: ["one", "two", "THREE"], data: ["ONE", "two", "THREE", "from the draft"] });
      expect(v.all("compared")[0]).toMatchObject({ first: true, conflicts: 0, problem: null, changes: { set: 1, insert: 1, move: 0, delete: 0 } });
      expect(o.merge(ann, "d", true).ok).toBe(true);
      expect(text(o.version("main", o.store.seq).data)).toEqual(seen.data);
      change(o, "two", "TWO"); // it is merged, so there is nothing more to say
      await until(() => v.all("drafts").some((m) => m.drafts[0].merged));
      expect(v.all("compared")).toHaveLength(1);
    }));

    it("a type without a viewer is compared by its view, and says which parts changed and what would go", () => on(fresh("both"), [note({ compares: true })], async (o) => {
      await start(o);
      change(o, "one", "ONE", "d"); add(o, "from the draft", "d");
      o.read(ann, "d");
      const gone = (o.content(ann, "d").markup as string).split("\n").find((l) => l.includes(">two<"))!;
      expect((o.edit(ann, "d", [{ old_string: `${gone}\n`, new_string: "" }]) as R).ok).toBe(true);
      change(o, "three", "THREE");
      const v = await look(o);
      v.ask({ t: "compare", on: true });
      await until(() => v.all("compared").length > 0);
      const [m] = v.all("compared"), own = o.content(ann, "d").html, seen = (c: any, had = own) => (!c ? had : c.full ?? applyLines(had, c.patch));
      expect(seen(m.before)).toBe(o.content(ann, "main").html);
      expect(seen(m.data)).toContain("ONE"); expect(seen(m.data)).toContain("THREE"); expect(seen(m.data)).not.toContain("two");
      expect(m).toMatchObject({ first: true, ids: [expect.any(String), expect.any(String)], gone: "“two”", changes: { set: 1, insert: 1, delete: 1 } });
      expect(JSON.stringify(v.got)).not.toContain('"viewer":"');
      // An earlier version comes with what it was before. The first, and the one a draft starts from, have none.
      const at = (draft: string, seq: number) => { const { view, was } = o.version(draft, seq); return was === undefined ? undefined : seen(was, view); };
      expect([at("main", 1), at("d", o.store.line("d").forked)]).toEqual([undefined, undefined]);
      expect(at("d", o.store.recent("d", 1)[0].seq)).toContain("two");
      expect(at("main", o.store.recent("main", 1)[0].seq)).toContain("three");
    }));

    it("follows both, sends only the lines that changed, and nothing to or because of whoever doesn't ask", () => {
      const made = { n: 0 };
      return on(fresh("both"), [both({}, (doc) => { made.n++; return { lines: lines(doc) }; })], async (o) => {
        await start(o, Array.from({ length: 400 }, (_, i) => `line ${i}`));
        const [a, b, c] = [await look(o), await look(o), await look(o, "main")];
        const cost = (run: () => void) => { const n = made.n; run(); return made.n - n; };
        const alone = cost(() => change(o, "line 1", "first", "d"));
        a.ask({ t: "compare", on: true });
        await a.sees(1);
        change(o, "line 2", "second", "d");
        change(o, "line 300", "main's");
        const seen = (await a.sees(3))!;
        expect([seen.before[1], seen.data[1], seen.before[2], seen.data[2], seen.before[300], seen.data[300]]).toEqual(["line 1", "first", "line 2", "second", "main's", "main's"]);
        for (const m of a.all("compared")) expect(JSON.stringify(m).length).toBeLessThan(450);
        expect(a.all("compared").at(-1).entry).toMatchObject({ who: "ann", ids: [expect.any(String)] });
        expect([b, c].map((v) => v.all("compared").length)).toEqual([0, 0]);
        a.ask({ t: "compare", on: false });
        expect(cost(() => change(o, "line 3", "third", "d"))).toBe(alone);
        await until(() => b.all("change").length === 3);
        expect(a.all("compared")).toHaveLength(3);
      });
    });

    it("what both changed is shown as in main and counted, and a result that wouldn't be valid says why", () => on(fresh("both"), [both({ check: (doc) => (doc.nodes.size > 5 ? "a note has four lines at most" : null) })], async (o) => {
      await start(o);
      change(o, "one", "the draft's", "d"); change(o, "one", "main's own"); change(o, "two", "2", "d");
      const v = await look(o);
      v.ask({ t: "compare", on: true });
      expect(await v.sees(1)).toEqual({ before: ["main's own", "two", "three"], data: ["main's own", "2", "three"] });
      expect(v.all("compared")[0]).toMatchObject({ conflicts: 1, problem: null });
      change(o, "main's own", "one");
      add(o, "four"); add(o, "for", "d");
      expect((await v.sees(4))!.data).toEqual(expect.arrayContaining(["the draft's", "2", "three", "four", "for"]));
      expect(v.all("compared").slice(1).map((m) => [m.conflicts, m.problem])).toEqual([[0, null], [0, null], [0, "a note has four lines at most"]]);
    }));

    it("there is nothing to compare in main, in a merged draft, or for a viewer that doesn't say it can", async () => {
      const refused = async (o: any, draft: string) => { const v = await look(o, draft); v.ask({ t: "compare", on: true }); await until(() => v.all("done").length > 0); change(o, "two", "TWO"); expect([v.all("done")[0].ok, v.all("compared")]).toEqual([false, []]); };
      await on(fresh("both"), [both()], async (o) => { await start(o); await refused(o, "main"); });
      await on(fresh("both"), [both()], async (o) => { await start(o); change(o, "one", "1", "d"); o.merge(ann, "d", true); await refused(o, "d"); });
      await on(fresh("both"), [drawn(script)], async (o) => { await start(o); await refused(o, "d"); });
    });

    it("goes on after the object has slept, for whoever may only view too, and ends with their access", () => on(fresh("both"), [both()], async (o) => {
      await start(o);
      change(o, "one", "1", "d");
      const v = await look(o);
      v.ask({ t: "compare", on: true });
      await v.sees(1);
      const awake: any = new (artifactWith(new Types([both()])))(o.ctx, env as any); // knows only what is stored
      change(awake, "two", "2");
      expect(await v.sees(2)).toEqual({ before: ["one", "2", "three"], data: ["1", "2", "three"] });
      expect(v.all("compared").at(-1).first).toBe(true);
      await awake.share(callerFor({ sub: "host", kind: "system" }), { everyone: "view" });
      change(awake, "three", "3", "d");
      expect(await v.sees(3)).toEqual({ before: ["one", "2", "three"], data: ["1", "2", "3"] });
      await awake.share(callerFor({ sub: "host", kind: "system" }), { everyone: null });
      await until(() => v.all("bye").length > 0);
      change(awake, "2", "secret"); change(awake, "1", "secret", "d");
      v.ask({ t: "compare", on: true }, awake);
      await new Promise((r) => setTimeout(r, 50));
      expect(JSON.stringify(v.got)).not.toContain("secret");
    }));

    it("stays right when somebody takes a change back, on either side, and so do the undo and the chain of hashes", () => on(fresh("both"), [both()], async (o) => {
      const undo = (who: typeof ann, draft: string) => expect(o.undo(who, draft)).toMatchObject({ ok: true });
      await start(o);
      const v = await look(o);
      v.ask({ t: "compare", on: true });
      change(o, "one", "1", "d"); add(o, "four", "d");
      o.read(ben, "main"); expect(o.edit(ben, "main", [{ old_string: ">three<", new_string: ">3<" }])).toMatchObject({ ok: true });
      expect(await v.sees(4)).toEqual({ before: ["one", "two", "3"], data: ["1", "two", "3", "four"] });
      undo(ann, "d");
      expect(await v.sees(5)).toEqual({ before: ["one", "two", "3"], data: ["1", "two", "3"] });
      undo(ben, "main");
      expect(await v.sees(6)).toEqual({ before: ["one", "two", "three"], data: ["1", "two", "three"] });
      undo(ann, "d");
      expect(await v.sees(7)).toEqual({ before: ["one", "two", "three"], data: ["one", "two", "three"] });
      expect(v.all("compared").at(-1).changes).toEqual({ set: 0, insert: 0, move: 0, delete: 0 });
      expect(o.undo(ann, "d")).toMatchObject({ ok: false, code: "no_change" });
      change(o, "two", "2", "d");
      const { data } = (await v.sees(8))!;
      expect(o.merge(ann, "d", true)).toMatchObject({ ok: true });
      expect(text(o.version("main", o.store.seq).data)).toEqual(data);
      undo(ann, "main"); // the merge
      expect(text(o.version("main", o.store.seq).data)).toEqual(["one", "two", "three"]);
      const chain = new ChainCheck();
      for (const link of o.log(callerFor({ sub: "system", kind: "system" }), "main", 0, true)) chain.add(link);
      expect([chain.problem, chain.changes, o.sound("main"), o.sound("d")]).toEqual([null, o.store.seq, true, true]);
    }));

    it("a viewer's data that fails for the result is said to whoever compares, and stops nobody's change", async () => {
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      await on(fresh("both"), [both({}, (doc) => { const all = lines(doc); if (all.some((l) => l.text === "1") && all.some((l) => l.text === "2")) throw new Error("oops"); return { lines: all }; })], async (o) => {
        await start(o);
        change(o, "one", "1", "d");
        const v = await look(o);
        v.ask({ t: "compare", on: true });
        await v.sees(1);
        change(o, "two", "2");
        expect(await v.sees(2)).toBeNull();
        expect(v.all("compared").at(-1).why).toContain("oops");
        change(o, "2", "two again");
        expect(await v.sees(3)).toEqual({ before: ["one", "two again", "three"], data: ["1", "two again", "three"] });
      });
      quiet.mockRestore();
    });
  });

  it("its data goes wrong like anything else of a type: refused, with the reason, and nothing is written", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const doc = fresh("drawn");
    await on(doc, [drawn(script)], async (o) => { await o.create(ann, doc.name, "note", "N", `<note title="N"><line>a</line></note>`); });
    const round: any = {}; round.round = round;
    for (const [data, why] of [[() => { throw new Error("oops"); }, "oops"], [() => round, "isn't JSON"], [() => ({ n: 1n }), "isn't JSON"]] as const) await on(doc, [note({ viewer: { script, data } })], async (o) => {
      expect((await watch(o))[0]).toMatchObject({ t: "bye", code: 4404, reason: expect.stringContaining(why) });
      expect(o.read(ann, "main").ok).toBe(true);
    });
    let broken = false;
    await on(doc, [note({ viewer: { script, data: () => { if (broken) throw new Error("oops"); return 1; } } })], async (o) => {
      await watch(o);
      broken = true;
      expect(o.edit(ann, "main", [{ old_string: ">a<", new_string: ">b<" }])).toMatchObject({ ok: false, code: "type_failed" });
      expect(markup(o)).toContain(">a<");
      expect(o.log(mia, "main")).toHaveLength(1);
    });
    quiet.mockRestore();
  });
});

describe("what a contract has to be", () => {
  const say = command({ description: "x", input: { type: "object" }, run() {} });
  it.each<[string, Partial<DocType>, string]>([
    ["a name with a hyphen", { name: "check-list" }, "lower case"], ["a name with _", { name: "check_list" }, "lower case"], ["no guide", { guide: " " }, "no guide"], ["both start and build", { build() {} }, "either start or build"], ["neither", { start: undefined }, "either start or build"],
    ["css that ends its element", { css: "</style><script>" }, "closes the style"], ["an icon that isn't one", { icon: `"><img src=x>` }, "SVG"],
    ["a preview with nothing in it", { preview: [] }, "1 to 20 parts"], ["a preview that isn't paths", { preview: [{ as: "line", d: `M0 0"><img src=x>` }] }, "SVG"], ["a preview drawn in a way there isn't", { preview: [{ as: "red", d: "M0 0h9" } as any] }, "heading, text, line, panel or ink"],
    ["a root that isn't there", { schema: { root: "x", elements: {} } }, "root"], ["a child that isn't there", { schema: { root: "note", elements: { note: { children: ["x"] } } } }, "<x>"], ["children and text", { schema: { root: "note", elements: { note: { children: [], text: "plain" } } } }, "both"],
    ["a version without its step", { version: 2 }, "no step to version 2"], ["a step too many", { upgrades: { 2: () => {} } }, "step to version 2"], ["half a version", { version: 1.5 }, "whole number"],
    ["read without commands", { read: () => "" }, "no commands"], ["a command's name", { commands: { "do-it": say } }, "not a name for a command"], ["a command that takes artifact", { commands: { go: { ...say, input: { type: "object", properties: { artifact: { type: "string" } } } } } }, "artifact"],
    ["a viewer without its script", { viewer: { script: " ", data: () => 1 } }, "no script"], ["a function in place of the script", { viewer: { script: (() => {}) as never, data: () => 1 } }, "not a function"], ["a viewer without data", { viewer: { script: "1" } as never }, "no data"],
    ["a compares that isn't yes or no", { compares: "yes" as never }, "neither true nor false"], ["compares beside a viewer", { compares: true, viewer: { script: "1", data: () => 1 } }, "it is the viewer that says"], ["compares for documents that draw themselves", { compares: true, data: () => ({}) }, "draw themselves"],
    ["a viewer that may compare", { viewer: { script: "1", data: () => 1, compares: "yes" as never } }, "neither true nor false"], ["a viewer beside documents that bring scripts", { viewer: { script: "1", data: () => 1 }, data: () => ({}) }, "both data and a viewer"], ["a viewer beside presents", { viewer: { script: "1", data: () => 1 }, presents: true }, "both presents and a viewer"],
    ["a rule that nothing checks", { commands: { go: { ...say, input: { type: "object", properties: { x: { type: "string", format: "email" } as Input } } } } }, `"format"`], ["input that isn't an object", { commands: { go: { ...say, input: { type: "string" } as never } } }, `type "object"`],
    ["a rule beside anyOf", { commands: { go: { ...say, input: { type: "object", properties: {}, anyOf: [{ type: "object" }] } } } }, "beside anyOf"], ["a rule with a value that means nothing", { commands: { go: { ...say, input: { type: "object", properties: { x: { type: "number", minimum: "3" } as never } } } } }, `"minimum"`],
    ["a pattern that isn't one", { commands: { go: { ...say, input: { type: "object", properties: { x: { type: "string", pattern: "(" } } } } } }, "regular expression"],
  ])("%s is refused when the server starts", (_what, more, why) => {
    expect(() => defineType(note(more))).toThrow(why);
    expect(() => serveArtifacts({ types: [note(more)] })).toThrow(why);
  });
  it("and there is one type to a name", () => {
    expect(() => serveArtifacts({ types: [note(), note()] })).toThrow("Two document types");
    expect(() => serveArtifacts({ types: [] })).toThrow("at least one");
  });
});

describe("reading an input", () => {
  const shape = { type: "object", required: ["a"], properties: { a: { type: "integer", minimum: 1, maximum: 3 }, b: { type: "string", enum: ["x", "y"] }, c: { type: "array", items: { type: ["string", "null"] }, maxItems: 2 }, d: { type: "object", additionalProperties: { type: "number" } } } } as const satisfies Input;
  it("keeps what the schema names and drops the rest", () => {
    expect(readInput(shape, { a: 2, b: "x", c: ["q", null], d: { k: 1 }, extra: 1 })).toEqual({ a: 2, b: "x", c: ["q", null], d: { k: 1 } });
    expect(readInput({ ...shape, additionalProperties: true }, { a: 1, extra: 1 })).toEqual({ a: 1, extra: 1 });
    expect(() => readInput({ ...shape, additionalProperties: false }, { a: 1, extra: 1 })).toThrow("extra");
  });
  it.each([[{}, "input.a is missing"], [{ a: 0 }, "at least 1"], [{ a: 1.5 }, "an integer"], [{ a: "1" }, "an integer"], [{ a: NaN }, "an integer"], [{ a: 1, b: "z" }, `"x", "y"`], [{ a: 1, c: ["", "", ""] }, "at most 2"], [{ a: 1, c: [1] }, "input.c[0] must be a string or null"], [{ a: 1, d: { k: "v" } }, "input.d.k must be a number"], [[], "an object"]])("refuses %j", (value, why) => {
    expect(() => readInput(shape, value)).toThrow(why);
  });
  it("a name that means something to JavaScript gets no further than being a name", () => {
    expect(() => readInput(shape, JSON.parse(`{"a":1,"d":{"__proto__":1}}`))).toThrow("__proto__");
    const read = readInput(shape, JSON.parse(`{"a":1,"__proto__":{"x":1},"d":{"constructor":2}}`)) as any;
    expect(Object.getPrototypeOf(read)).toBe(Object.prototype);
    expect(read.x).toBeUndefined();
    expect(Object.hasOwn(read.d, "constructor")).toBe(true);
  });
});
