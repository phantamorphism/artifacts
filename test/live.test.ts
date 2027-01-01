import { beforeEach, describe, expect, it } from "vitest";
import { evictDurableObject } from "cloudflare:test";
import { applyLines, sum } from "../src/core/patch";
import { agent, callerFor, connectTo, fresh, idIn, person, until } from "./helpers";
import type { Handle } from "./helpers";

let doc: Handle;
beforeEach(async () => {
  doc = fresh("live");
  await doc.create("html", "Plan", `<article><h1>Plan</h1><p>Hosting is 10% of the <strong>whole</strong> budget.</p><p>Second.</p></article>`);
  await doc.read("ann");
});

/** A viewer's connection, with everything it received. */
async function watch(who: string, draft = "main") {
  const response = await connectTo(doc.stub, person(who), draft);
  const socket = response.webSocket!;
  const got: any[] = [];
  // Keeps the document up to date from the changes alone, as the viewer does.
  const now = { view: "", data: null as any };
  let text: string | null = null;
  const next = (had: string, c: any) => (!c ? had : c.full ?? (sum(had) === c.sum ? applyLines(had, c.patch) : "MISSED A CHANGE"));
  socket.addEventListener("message", (e) => {
    const m = JSON.parse(e.data as string);
    if (m.t === "hello") { now.view = m.view; text = m.data; }
    if (m.t === "change") { now.view = next(now.view, m.view); if (text !== null) text = next(text, m.data); }
    if (text !== null) now.data = JSON.parse(text);
    got.push(m);
  });
  socket.accept();
  await until(() => got.length > 0);
  let n = 0;
  return {
    got, socket, now,
    last: (t: string) => got.filter((m) => m.t === t).at(-1),
    async ask(message: object, command = `${who}-${n++}`) {
      socket.send(JSON.stringify({ ...message, command }));
      await until(() => got.some((m) => m.t === "done" && m.command === command));
      return got.filter((m) => m.t === "done" && m.command === command).at(-1);
    },
  };
}

describe("watching", () => {
  it("an agent's edit reaches everyone looking at that version, and only them", async () => {
    await doc.stub.fork(agent("ann"), "draft");
    const [a, b, d] = [await watch("Mia"), await watch("Leo"), await watch("Kim", "draft")];
    expect(a.got[0]).toMatchObject({ t: "hello", type: "html", title: "Plan", history: [{ who: "seed" }] });
    await doc.edit("ann", "Second.", "Third.");
    await until(() => !!a.last("change") && !!b.last("change"));
    expect(a.last("change")).toMatchObject({ entry: { who: "ann", kind: "agent", what: "1 edited", ids: [await doc.id("Third")] } });
    expect(a.now.view).toContain("Third.");
    expect(d.last("change")).toBeUndefined();
  });

  it("tells everyone what is theirs, without an ID, also after their name has changed", async () => {
    const called = (id: string, name: string) => callerFor({ sub: id, name }), typed = async (who: ReturnType<typeof callerFor>, text: string) => {
      const socket = (await connectTo(doc.stub, who, "main")).webSocket!, got: any[] = [];
      socket.addEventListener("message", (e) => { got.push(JSON.parse(e.data as string)); });
      socket.accept();
      await until(() => got.length > 0);
      if (text) { socket.send(JSON.stringify({ t: "edit", command: crypto.randomUUID(), id: await doc.id("Second"), value: text, base: "Second." })); await until(() => got.some((m) => m.t === "done")); }
      return got;
    };
    await typed(called("me", "Me"), "Second. Mine.");
    await doc.stub.edit(callerFor({ sub: "claude", name: "Claude", kind: "agent", for: { id: "me", name: "Me" } }), "main", [{ old_string: "Plan</h1>", new_string: "Plans</h1>" }]);
    const [mine] = await typed(called("me", "Mia Jansen"), ""), [other] = await typed(called("mia-2", "Mia Jansen"), "");
    expect(mine.history.map((e: any) => [e.who, e.by === mine.mine])).toEqual([["seed", false], ["Me", true], ["Claude", true]]);
    expect(other.history.map((e: any) => e.by === other.mine)).toEqual([false, false, false]);
    expect(other.history.map((e: any) => e.by)).toEqual(mine.history.map((e: any) => e.by)); // one and the same for everybody who looks
    expect(JSON.stringify([other, mine])).not.toMatch(/user\/|agent\/|mia-2/);
  });

  it("shows who is here: people while connected, agents from their calls", async () => {
    const a = await watch("Mia");
    const b = await watch("Leo");
    await doc.grep("bob", "Second");
    await until(() => a.last("presence").present.length >= 5);
    expect(a.last("presence").present.map((p: any) => `${p.kind} ${p.name}`).sort()).toEqual(["agent ann", "agent bob", "agent seed", "person Leo", "person Mia"]);
    b.socket.close();
    await until(() => !a.last("presence").present.some((p: any) => p.name === "Leo"));
    expect((await doc.read("bob")).note).toContain("Mia (a person, watching)");
  });

  it("connections survive the object going to sleep", async () => {
    const a = await watch("Mia");
    await evictDurableObject(doc.stub);
    await doc.edit("ann", "Second.", "Awake.");
    await until(() => !!a.last("change"));
    expect(a.now.view).toContain("Awake.");
  });
});

describe("a person typing", () => {
  it("changes one block, and agents hear about it like about any other change", async () => {
    const a = await watch("Mia");
    const done = await a.ask({ t: "edit", id: await doc.id("Second"), value: "Second, by <em>Mia</em>.", base: "Second." });
    expect(done.ok).toBe(true);
    expect(await doc.markup()).toContain("Second, by <em>Mia</em>.");
    expect((await doc.log()).at(-1)).toMatchObject({ who: "user/Mia", name: "Mia", kind: "person", tool: "typed" });
    const refused = await doc.edit("ann", "Second", "Third");
    expect(refused.code).toBe("stale");
    expect(refused.note).toContain("Mia: edited");
    await doc.sound();
  });

  it("two people in one sentence: both keep their words", async () => {
    const [a, b] = [await watch("Mia"), await watch("Leo")];
    const id = await doc.id("Hosting");
    const base = "Hosting is 10% of the <strong>whole</strong> budget.";
    await a.ask({ t: "edit", id, value: base.replace("10%", "12%"), base });
    await b.ask({ t: "edit", id, value: base.replace("budget", "yearly budget"), base });
    expect(await doc.markup()).toContain("Hosting is 12% of the <strong>whole</strong> yearly budget.");
  });

  it("the same words: the last one wins, and is told so", async () => {
    const [a, b] = [await watch("Mia"), await watch("Leo")];
    const id = await doc.id("Second");
    await a.ask({ t: "edit", id, value: "Mine.", base: "Second." });
    const done = await b.ask({ t: "edit", id, value: "Ours.", base: "Second." });
    expect(done.text).toContain("Yours were kept");
    expect(await doc.markup()).toContain("Ours.");
  });

  it("markup that isn't allowed is refused", async () => {
    const a = await watch("Mia");
    const id = await doc.id("Second");
    for (const value of ["<script>1</script>", `<a href="javascript:1">x</a>`, "<b onclick=1>x</b>", "</p><p>", "<b>open"]) {
      expect((await a.ask({ t: "edit", id, value, base: "Second." })).ok).toBe(false);
    }
    expect(await doc.markup()).toContain("Second.");
  });

  it("a message sent twice counts once", async () => {
    const a = await watch("Mia");
    const message = { t: "edit", id: await doc.id("Second"), value: "Once.", base: "Second." };
    await a.ask(message, "same");
    socketAgain(a.socket, message);
    await until(() => a.got.filter((m) => m.command === "same").length === 2);
    expect(a.last("done").ok).toBe(true);
    expect(await doc.log()).toHaveLength(2);
  });
});
const socketAgain = (socket: WebSocket, message: object) => socket.send(JSON.stringify({ ...message, command: "same" }));

describe("an app's own script", () => {
  beforeEach(async () => {
    doc = fresh("live-app");
    await doc.create("app", "Poll", `<app title="Poll"><collection name="o" fields="title:text votes:number"><record title="Soup" votes="0"/></collection><script>\nlet x = 1;\n</script></app>`);
    await doc.read("ann");
  });

  it("can change records, and nothing else, and the log says it was the app", async () => {
    const a = await watch("Mia");
    const id = idIn(await doc.line("<record"));
    expect((await a.ask({ t: "command", name: "data", input: { add: [{ id, field: "votes", by: 1 }] } })).ok).toBe(true);
    await until(() => !!a.last("change"));
    expect(a.now.data.o[0].votes).toBe(1);
    expect((await doc.log()).at(-1)).toMatchObject({ who: "user/Mia", kind: "app", tool: "app" });
    const script = idIn(await doc.line("<script"));
    expect((await a.ask({ t: "command", name: "data", input: { remove: [script] } })).ok).toBe(false);
    expect((await a.ask({ t: "command", name: "data", input: { put: "everything" } })).ok).toBe(false);
    expect((await a.ask({ t: "command", name: "data", input: { remove: [idIn(await doc.line("<app"))] } })).ok).toBe(false);
  });

  it("two clicks at once are two votes", async () => {
    const [a, b] = [await watch("Mia"), await watch("Leo")];
    const id = idIn(await doc.line("<record"));
    await Promise.all([a, b, a, b].map((w) => w.ask({ t: "command", name: "data", input: { add: [{ id, field: "votes", by: 1 }] } })));
    expect(((await doc.view()).data as any).o[0].votes).toBe(4);
  });

  it("a runaway script is slowed down", async () => {
    const a = await watch("Mia");
    const id = idIn(await doc.line("<record"));
    const all = await Promise.all(Array.from({ length: 60 }, () => a.ask({ t: "command", name: "data", input: { add: [{ id, field: "votes", by: 1 }] } })));
    expect(all.filter((d) => !d.ok).length).toBeGreaterThan(5);
  });

  it("what it reports reaches agents, who can't see it run", async () => {
    const a = await watch("Mia");
    a.socket.send(JSON.stringify({ t: "problem", text: "x is not defined (line 3)", command: "p" }));
    await new Promise((r) => setTimeout(r, 50));
    expect((await doc.read("ann")).note).toContain("x is not defined");
    await doc.edit("ann", "let x = 1", "let x = 2");
    expect((await doc.read("ann")).note).toContain("Nobody has had it open in a browser since");
    a.socket.send(JSON.stringify({ t: "problem", text: "", command: "q" }));
    await new Promise((r) => setTimeout(r, 50));
    expect((await doc.read("ann")).note).toContain("no errors");
  });
});

describe("artifact_wait", () => {
  it("returns as soon as someone else changes something", async () => {
    const started = Date.now();
    const waiting = doc.stub.wait(agent("ann"), "main", 20);
    await new Promise((r) => setTimeout(r, 50));
    await doc.read("bob");
    await doc.edit("bob", "Second.", "Changed.");
    const result = await waiting;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.text).toContain(`bob: edited ${await doc.id("Changed")}`);
    // Hearing about it is not reading it.
    expect((await doc.edit("ann", "Changed", "Mine")).code).toBe("stale");
  });
  it("gives up after a while and says who is around", async () => {
    await doc.read("bob");
    const { text } = await doc.stub.wait(agent("ann"), "main", 1);
    expect(text).toContain("Nobody else changed it in 1 seconds.");
    expect(text).toMatch(/bob \(last call \d s ago, no changes yet\)/);
  });
  it("two agents that are both done don't wait for each other", async () => {
    await doc.read("bob");
    const first = doc.stub.wait(agent("ann"), "main", 20, true);
    await new Promise((r) => setTimeout(r, 50));
    // The seed agent created it and never said that it was done, so in this test it says so too.
    const others = [doc.stub.wait(agent("seed"), "main", 20, true), doc.stub.wait(agent("bob"), "main", 20, true)];
    for (const result of await Promise.all([first, ...others])) expect(result.text).toContain("finished their part too");
  });
  it("waits for a document that doesn't exist yet", async () => {
    doc = fresh("later");
    const waiting = doc.stub.wait(agent("ann"), "main", 20);
    await new Promise((r) => setTimeout(r, 50));
    await doc.create("html", "Here now", undefined, "bob");
    expect((await waiting).text).toContain("bob: created it");
    expect((await fresh("never").stub.wait(agent("ann"), "main", 1)).code).toBe("no_such_artifact");
  });
  it("tells at once about a change it hasn't heard of yet", async () => {
    await doc.read("bob");
    await doc.edit("bob", "Second.", "Changed.");
    expect((await doc.stub.wait(agent("ann"), "main", 20)).text).toContain("bob: edited");
  });
});
