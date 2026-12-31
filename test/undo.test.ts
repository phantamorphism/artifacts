// Undo: one's own last change, on top of whatever others have done since.
import { evictDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { checklist } from "../example/checklist";
import type { Caller } from "../src/access";
import { artifactWith } from "../src/artifact";
import type { MergeReport } from "../src/artifact";
import { Types } from "../src/registry";
import { agent, callerFor, connectTo, fresh, idIn, inside, person, until } from "./helpers";
import type { Handle } from "./helpers";

type R = { ok: boolean; code: string; text: string; note: string | null };
const HTML = `<article>
<h1>Plan</h1>
<section>
<h2>Costs</h2>
<p>Costs rise by ten percent this year.</p>
<p>Clients pay monthly.</p>
</section>
<section>
<h2>Risks</h2>
<p>Late</p>
</section>
</article>`;
let doc: Handle;
let start: string;
const undo = async (who: string, change?: number, draft = "main") => (await doc.stub.undo(agent(who), draft, change)) as R;
const ok = (result: { ok: boolean; text: string }) => expect(result.ok, result.text).toBe(true);
const edit = async (who: string, from: string, to: string, draft = "main") => { await doc.read(who, undefined, draft); ok(await doc.edit(who, from, to, undefined, draft)); };

beforeEach(async () => { doc = fresh("undo"); ok(await doc.create("html", "Plan", HTML)); start = await doc.markup(); });

describe("one's own last change", () => {
  it("goes, and the next undo takes the one before it. The history keeps all of it", async () => {
    await edit("ann", "Late", "Very late");
    await edit("ann", "monthly", "weekly");
    ok(await undo("ann"));
    expect(await doc.markup()).toContain("monthly");
    expect(await doc.markup()).toContain("Very late");
    ok(await undo("ann"));
    expect(await doc.markup()).toBe(start);
    expect(await undo("ann")).toMatchObject({ ok: false, code: "no_change", text: "You have nothing left to take back here." });
    expect((await doc.log()).map((c) => c.tool)).toEqual(["artifact_create", "artifact_edit", "artifact_edit", "artifact_undo", "artifact_undo"]);
    expect((await doc.stub.history(agent("ann"), "main")).text).toMatch(/took back change 2: 1 edited\n.*took back change 3: 1 edited/);
    await doc.sound();
  });
  it("whatever it was: added, deleted with everything in it, moved, and all of these at once", async () => {
    const [costs, risks] = start.split("\n").filter((l) => l.startsWith("<section")).map(idIn);
    await doc.read("ann");
    ok(await doc.move("ann", risks!, { before: costs! }));
    await edit("ann", "</article>", "<p>New</p>\n</article>");
    const now = await doc.markup();
    await edit("ann", now.slice(now.indexOf(`<section id="${costs}"`), now.indexOf("</section>", now.indexOf(`<section id="${costs}"`)) + 10), "");
    expect(await doc.markup()).not.toContain("Costs");
    for (let i = 0; i < 3; i++) ok(await undo("ann"));
    expect(await doc.markup()).toBe(start);
    await doc.sound();
  });
  it("also the change that put back an earlier version, which brings back what others had done", async () => {
    await edit("ben", "Late", "Very late");
    ok(await doc.stub.restoreVersion(person("mia"), "main", 1) as R);
    ok(await doc.stub.undo(person("mia"), "main") as R);
    expect(await doc.markup()).toContain("Very late");
  });
  it("never anybody else's, not even another run of the same agent", async () => {
    await edit("ben", "Late", "Very late");
    expect(await undo("ann")).toMatchObject({ code: "no_change" });
    expect(await undo("ann", 2)).toMatchObject({ code: "not_allowed", text: expect.stringContaining("ben's") });
    const [one, two] = ["one", "two"].map((session) => callerFor({ sub: "claude", kind: "agent", for: { id: "mia" } }, session));
    await doc.stub.read(one!, "main");
    ok(await doc.stub.edit(one!, "main", [{ old_string: "monthly", new_string: "weekly" }]) as R);
    expect(await doc.stub.undo(two!, "main")).toMatchObject({ code: "no_change" });
    expect(await doc.stub.undo(person("mia"), "main")).toMatchObject({ code: "no_change" });
    ok(await doc.stub.undo(one!, "main") as R);
    expect(await doc.markup()).toContain("monthly");
  });
  it("sent twice, it happens once", async () => {
    await edit("ann", "Late", "Very late");
    await edit("ann", "monthly", "weekly");
    for (const code of ["ok", "replayed"]) expect(await doc.stub.undo(agent("ann"), "main", undefined, "same")).toMatchObject({ code });
    expect(await doc.markup()).toContain("Very late");
  });
  it("is still there after a restart", async () => {
    await edit("ann", "Late", "Very late");
    await evictDurableObject(doc.stub);
    ok(await undo("ann"));
    expect(await doc.markup()).toBe(start);
  });
});

describe("when others have gone on since", () => {
  it("what they did elsewhere stays, and so do their words in the same sentence", async () => {
    await edit("ann", "ten percent", "12%");
    await edit("ben", "this year", "next year");
    await edit("ben", "Late", "Very late");
    ok(await undo("ann"));
    expect(await doc.markup()).toContain("Costs rise by ten percent next year.");
    expect(await doc.markup()).toContain("Very late");
    await doc.sound();
  });
  it("the same words: theirs stay, nothing is written, and an earlier change can still be named", async () => {
    await edit("ann", "Late", "Very late");
    await edit("ann", "monthly", "weekly");
    await edit("ben", "weekly", "daily");
    const before = await doc.log();
    const refused = await undo("ann");
    expect(refused).toMatchObject({ code: "conflicts", text: expect.stringMatching(/^nothing was taken back: ben has changed the same thing since \(\w+\)\. An earlier change/) });
    expect((await doc.stub.undo(person("mia"), "main") as R).code).toBe("no_change");
    expect(await doc.log()).toEqual(before);
    ok(await undo("ann", 2));
    expect(await doc.markup()).toContain("<p");
    expect(await doc.markup()).not.toContain("Very late");
    expect(await doc.markup()).toContain("daily");
    expect(await undo("ann", 2)).toMatchObject({ code: "no_change", text: expect.stringContaining("already") });
  });
  it("part of it: the rest goes, and the answer says whose work stayed. To a person without IDs", async () => {
    for (const who of ["ann", "mia"]) {
      doc = fresh("part"); await doc.create("html", "Plan", HTML);
      const caller = who === "mia" ? person("mia") : agent("ann");
      await doc.stub.read(caller, "main");
      ok(await doc.stub.edit(caller, "main", [{ old_string: "Late", new_string: "Very late" }, { old_string: "monthly", new_string: "weekly" }]) as R);
      await edit("ben", "weekly", "daily");
      const { ok: done, text } = await doc.stub.undo(caller, "main") as R;
      expect(done).toBe(true);
      expect(text.split("\n").at(-1)).toMatch(who === "mia" ? /^Taken back, except for what ben has changed since\.$/ : /^Taken back, except for what ben has changed since \(\w+\)\.$/);
      expect(await doc.markup()).toContain("daily");
      expect(await doc.markup()).not.toContain("Very late");
      await doc.sound();
    }
  });
  it("something I added and they went on writing in stays", async () => {
    await edit("ann", "</article>", "<section>\n<h2>Mine</h2>\n</section>\n</article>");
    const mine = await doc.line("Mine");
    await edit("ben", mine, `${mine}\n<p>Ben's</p>`);
    expect(await undo("ann")).toMatchObject({ code: "conflicts" });
    expect(await doc.markup()).toContain("Ben's");
  });
  it("something I deleted comes back, unless the place it was in is gone", async () => {
    const late = await doc.line("Late");
    await edit("ann", late, "");
    await edit("ben", "Risks", "Dangers");
    ok(await undo("ann"));
    expect(await doc.markup()).toContain(late);
    await edit("ann", late, "");
    const now = await doc.markup();
    await edit("ben", now.slice(now.lastIndexOf("<section"), now.lastIndexOf("</section>") + 10), "");
    expect(await undo("ann")).toMatchObject({ code: "conflicts", text: expect.stringContaining("ben has") });
  });
  it("what somebody has already put back is stepped over", async () => {
    await edit("ann", "Late", "Very late");
    await edit("ann", "monthly", "weekly");
    await edit("ben", "weekly", "monthly");
    ok(await undo("ann"));
    expect(await doc.markup()).toBe(start);
  });
  it("my own later change to the same thing stands in the way of an earlier one, until it is taken back", async () => {
    await edit("ann", "Late", "Later");
    await edit("ann", "Later", "Latest");
    expect(await undo("ann", 2)).toMatchObject({ code: "conflicts", text: expect.stringContaining("you have changed") });
    ok(await undo("ann"));
    ok(await undo("ann", 2));
    expect(await doc.markup()).toBe(start);
  });
  it("an agent may go on with what it took back, but has to read what others did", async () => {
    await edit("ann", "Late", "Very late");
    ok(await undo("ann"));
    ok(await doc.edit("ann", "Late", "Soon"));
    await doc.read("ann");
    ok(await doc.edit("ann", "ten percent", "12%"));
    await edit("ben", "this year", "next year");
    ok(await undo("ann"));
    expect(await doc.edit("ann", "Costs rise", "Costs go up")).toMatchObject({ code: "stale" });
  });
});

describe("drafts and merging", () => {
  const fork = async (who = "ann") => { ok(await doc.stub.fork(agent(who), "d") as R); await doc.read(who, undefined, "d"); };
  const merge = async (who: string) => (await doc.stub.merge(agent(who), "d", true)) as unknown as R & { merge: MergeReport };

  it("in a draft it takes back what was done in the draft, and nothing from before", async () => {
    await edit("ann", "Late", "Very late");
    await fork();
    await edit("ann", "monthly", "weekly", "d");
    ok(await undo("ann", undefined, "d"));
    expect(await undo("ann", undefined, "d")).toMatchObject({ code: "no_change" });
    expect(await undo("ann", 2, "d")).toMatchObject({ code: "bad_input" });
    expect(await doc.markup("d")).toBe(await doc.markup());
    await doc.sound("d");
  });
  it("after a merge, what I did in main before it can still go, and the draft is closed", async () => {
    await edit("ann", "Late", "Very late");
    await fork("ben");
    await edit("ben", "monthly", "weekly", "d");
    ok(await merge("ben"));
    ok(await undo("ann"));
    expect(await doc.markup()).toContain("weekly");
    expect(await doc.markup()).not.toContain("Very late");
    expect(await undo("ben", undefined, "d")).toMatchObject({ code: "closed" });
    await doc.sound();
  });
  it("a merge goes as one change when all of the draft was mine", async () => {
    await fork();
    await edit("ann", "monthly", "weekly", "d");
    await edit("ann", "Late", "Very late", "d");
    ok(await merge("ann"));
    ok(await undo("ann"));
    expect(await doc.markup()).toBe(start);
    await doc.sound();
  });
  it("a merge with somebody else's work in it doesn't, and isn't stepped over", async () => {
    await edit("ann", "Late", "Very late");
    await fork();
    await edit("ben", "monthly", "weekly", "d");
    ok(await merge("ann"));
    expect(await undo("ann")).toMatchObject({ code: "not_allowed", text: expect.stringContaining("changes by others") });
    ok(await undo("ann", 2));
    expect(await doc.markup()).toContain("weekly");
  });
  it("a replacement that was taken back in the draft isn't asked about at the merge", async () => {
    await fork();
    ok(await doc.edits("ann", [{ old_string: "Costs", new_string: "Prices", replace_all: true }], undefined, "d"));
    ok(await undo("ann", undefined, "d"));
    expect((await doc.stub.merge(agent("ann"), "d", false) as unknown as { merge: MergeReport }).merge.recheck).toEqual([]);
  });
});

describe("what the viewer's chat did for somebody", () => {
  const mia = person("mia");
  /** A run of the chat for somebody, as src/chat.ts makes one. */
  const chat = (who: string, run: string, sub = "chat") => callerFor({ kind: "agent", sub, name: "Claude Code", for: { id: who, name: who } }, run);
  const does = async (caller: Caller, from: string, to: string) => { await doc.stub.read(caller, "main"); return (await doc.stub.edit(caller, "main", [{ old_string: from, new_string: to }])) as R; };
  it("counts as theirs, whichever run it was, and the next undo takes what they did themselves", async () => {
    ok(await does(mia, "Late", "Very late"));
    ok(await does(chat("mia", "r1"), "monthly", "weekly"));
    ok(await does(chat("mia", "r2"), "ten percent", "a third"));
    ok(await doc.stub.undo(mia, "main") as R);
    expect(await doc.markup()).toContain("ten percent");
    ok(await doc.stub.undo(mia, "main") as R);
    expect(await doc.markup()).toContain("monthly");
    ok(await doc.stub.undo(mia, "main") as R);
    expect(await doc.markup()).toBe(start);
    expect((await doc.stub.undo(mia, "main") as R).code).toBe("no_change");
    await doc.sound();
  });
  it("the chat takes back what it did for them before, and never what they typed", async () => {
    ok(await does(chat("mia", "r1"), "monthly", "weekly"));
    ok(await does(mia, "Late", "Very late"));
    ok(await doc.stub.undo(chat("mia", "r2"), "main") as R);
    expect(await doc.markup()).toContain("monthly");
    expect(await doc.markup()).toContain("Very late");
    expect((await doc.stub.undo(chat("mia", "r2"), "main") as R).code).toBe("no_change");
  });
  it("isn't anybody else's, and other agents of theirs aren't the chat", async () => {
    ok(await does(chat("mia", "r1"), "monthly", "weekly"));
    for (const other of [person("mia2"), person("mi"), chat("mia2", "r1"), chat("mia", "r1", "writer")]) expect((await doc.stub.undo(other, "main") as R).code).toBe("no_change");
    ok(await does(chat("mia", "r1", "writer"), "Late", "Very late"));
    ok(await doc.stub.undo(mia, "main") as R);
    expect(await doc.markup()).toContain("Very late");
    expect((await doc.stub.undo(mia, "main", 3) as R).code).toBe("not_allowed");
  });
});

describe("other types", () => {
  it("a sheet's cells, rows and the formulas that follow them", async () => {
    doc = fresh("sheet");
    await doc.create("sheet", "S");
    const TOOL = "artifact_sheet_edit";
    ok(await doc.tool("ann", TOOL, { columns: [{ title: "N" }], rows: [{ values: [1] }, { values: [2] }, { values: ["=SUM(A1:A2)"] }] }));
    const before = await doc.markup();
    ok(await doc.tool("ann", TOOL, { cells: { A1: 10 } }));
    ok(await undo("ann"));
    expect(await doc.markup()).toBe(before);
    ok(await doc.tool("ann", TOOL, { remove: ["2"] }));
    ok(await undo("ann"));
    expect(await doc.markup()).toBe(before);
    ok(await doc.tool("ann", TOOL, { cells: { A1: 10, A2: 20 } }));
    await doc.read("ben");
    ok(await doc.tool("ben", TOOL, { cells: { A2: 30 } }));
    expect((await undo("ann")).text).toContain("except for what ben has changed since (A2)");
    expect((await doc.read("ben")).text).toMatch(/31/);
    await doc.sound();
  });
  it("a shape with its arrows", async () => {
    doc = fresh("diagram");
    await doc.create("diagram", "D");
    ok(await doc.tool("ann", "artifact_diagram_edit", { add: [{ name: "a", text: "A" }, { name: "b", text: "B" }], connect: [{ from: "a", to: "b" }] }));
    const before = (await doc.markup()).split("\n").sort();
    ok(await doc.tool("ann", "artifact_diagram_edit", { remove: [idIn(await doc.line(">A<"))] }));
    ok(await undo("ann"));
    expect((await doc.markup()).split("\n").sort()).toEqual(before);
    await doc.sound();
  });
  it("one that knows nothing of undo", () => inside(fresh("list").stub, async (_o, state) => {
    const o = new (artifactWith(new Types([checklist])))(state, { ARTIFACT_INDEX: { getByName: () => ({ touch: async () => {} }) } } as never) as any;
    await o.create(agent("ann"), "x", "checklist", "Trip", `<checklist title="Trip"><item>Socks</item></checklist>`);
    const before = o.content(person("mia"), "main").markup;
    expect(o.typeTool(agent("ann"), "main", "artifact_checklist_add", { items: ["Map"] })).toMatchObject({ ok: true });
    expect(o.undo(agent("ann"), "main")).toMatchObject({ ok: true });
    expect(o.content(person("mia"), "main").markup).toBe(before);
    expect(o.sound("main")).toBe(true);
  }));
});

it("in the viewer: what I typed goes, somebody who may only read can't, and nonsense does nothing", async () => {
  const id = await doc.id("Late");
  const got: any[] = [];
  const open = async (caller = person("mia")) => { const socket = (await connectTo(doc.stub, caller)).webSocket!; socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string))); socket.accept(); return socket; };
  const mia = await open();
  const send = async (socket: WebSocket, message: object, command = crypto.randomUUID()) => { socket.send(JSON.stringify({ ...message, command })); await until(() => got.some((m) => m.command === command)); return got.find((m) => m.command === command); };
  expect(await send(mia, { t: "edit", id, value: "Never", base: "Late" })).toMatchObject({ ok: true });
  expect(await send(mia, { t: "undo", at: "2" })).toMatchObject({ ok: false });
  expect(await send(mia, { t: "undo" })).toMatchObject({ ok: true, text: expect.stringMatching(/Taken back: change 2\.$/) });
  expect(await doc.markup()).toBe(start);
  expect(got.filter((m) => m.t === "change").at(-1).entry).toMatchObject({ tool: "artifact_undo", undone: 2 });
  await doc.stub.share(callerFor({ sub: "system", kind: "system" }), { everyone: "view" });
  const reader = await open(callerFor({ sub: "leo" }));
  expect(await send(reader, { t: "undo" })).toMatchObject({ ok: false, text: expect.stringContaining("may read") });
});

it("two people in turn, each in their own part: taking back all of one's changes leaves exactly the other's", async () => {
  let seed = 7;
  const next = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
  const section = (name: string) => `<section>\n<h2>${name}</h2>\n<p>${name} one</p>\n<p>${name} two</p>\n<p>${name} three</p>\n</section>`;
  for (let run = 0; run < 6; run++) {
    doc = fresh("turns");
    await doc.create("html", "T", `<article>\n<h1>T</h1>\n${section("ann")}\n${section("ben")}\n</article>`);
    const part = async (who: string) => { const text = await doc.markup(); const from = text.lastIndexOf("<section", text.indexOf(`>${who}<`)); return text.slice(from, text.indexOf("</section>", from) + 10); };
    const before = { ann: await part("ann"), ben: await part("ben") };
    const made = { ann: 0, ben: 0 };
    for (let step = 0; step < 20; step++) {
      const who = next(2) ? "ann" : "ben";
      await doc.read(who);
      const lines = (await part(who)).split("\n").filter((l) => l.startsWith("<p"));
      const line = lines[next(lines.length)];
      const kind = next(4);
      const result = !line || kind === 0 ? await doc.edit(who, `>${who}</h2>`, `>${who}</h2>\n<p>new ${step}</p>`)
        : kind === 1 ? await doc.edit(who, line, "") : kind === 2 ? await doc.edit(who, line, line.replace("</p>", ` ${step}</p>`))
        : lines.length > 1 ? await doc.move(who, idIn(line), { after: idIn(lines[(lines.indexOf(line) + 1) % lines.length]!) }) : { ok: false };
      if (result.ok) made[who]++;
    }
    const bens = await part("ben");
    for (let i = 0; i < made.ann; i++) ok(await undo("ann"));
    expect(await undo("ann")).toMatchObject({ code: "no_change" });
    expect(await part("ann")).toBe(before.ann);
    expect(await part("ben")).toBe(bens);
    for (let i = 0; i < made.ben; i++) ok(await undo("ben"));
    expect(await part("ben")).toBe(before.ben);
    await doc.sound();
  }
}, 60_000);
