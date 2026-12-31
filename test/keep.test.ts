// Pictures, deleting, restoring, and tables from an older version.
import { env, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Caller } from "../src/access";
import { ARTIFACT_STEPS } from "../src/schema-steps";
import { agent, callerFor, connectTo, fresh, idIn, person, until } from "./helpers";
import type { Handle } from "./helpers";

type R = { ok: boolean; code: string; text: string; ticket?: string };
const DAY = 86_400_000;
const base = "http://localhost:8799";
let doc: Handle;
beforeEach(async () => { doc = fresh("keep"); await doc.create("html", "Plan", "<article><h1>Plan</h1><p>One.</p><p>Two.</p></article>"); await doc.read("ann"); });
const list = async (query = {}, caller: Caller = person("mia")) => (await env.ARTIFACT_INDEX.getByName("test").list(caller, query)).map((d) => d.name);
const manager = callerFor({ sub: "boss", kind: "agent", max: "manage" });

describe("an earlier version", () => {
  it("comes back as a new change, with the same IDs, and that can be undone too", async () => {
    const one = await doc.line("One.");
    await doc.edit("ann", one, "");
    await doc.edit("ann", "Two.", "Three.");
    const back = await doc.stub.restoreVersion(person("mia"), "main", 1) as R;
    expect(back.ok, back.text).toBe(true);
    expect(await doc.line("One.")).toBe(one);
    expect(await doc.line("Two.")).toBeTruthy();
    expect((await doc.log()).at(-1)).toMatchObject({ seq: 4, tool: "artifact_restore", name: "mia" });
    expect((await doc.stub.restoreVersion(person("mia"), "main", 3) as R).ok).toBe(true);
    expect(await doc.line("Three.")).toBeTruthy();
    await doc.sound();
  });
  it("of every type", async () => {
    const sheet = fresh("sheet");
    await sheet.create("sheet", "S");
    await sheet.tool("ann", "artifact_sheet_edit", { columns: [{ title: "N" }], rows: [{ values: [1] }, { values: [2] }, { values: ["=SUM(A1:A2)"] }] });
    const before = await sheet.markup();
    await sheet.tool("ann", "artifact_sheet_edit", { remove: ["2"], cells: { A1: 10 } });
    expect((await sheet.stub.restoreVersion(person("mia"), "main", 2) as R).ok).toBe(true);
    expect(await sheet.markup()).toBe(before);
    const diagram = fresh("diagram");
    await diagram.create("diagram", "D");
    await diagram.tool("ann", "artifact_diagram_edit", { add: [{ name: "a", text: "A" }, { name: "b", text: "B" }], connect: [{ from: "a", to: "b" }] });
    const shapes = await diagram.markup();
    await diagram.tool("ann", "artifact_diagram_edit", { remove: [idIn(await diagram.line(">A<"))] });
    expect((await diagram.stub.restoreVersion(person("mia"), "main", 2) as R).ok).toBe(true);
    expect((await diagram.markup()).split("\n").sort()).toEqual(shapes.split("\n").sort());
  });
  it("an agent must have read what it would undo", async () => {
    await doc.stub.read(agent("ben"), "main");
    await doc.edit("ann", "One.", "Uno.");
    expect(await doc.stub.restoreVersion(agent("ben"), "main", 1)).toMatchObject({ code: "stale" });
    await doc.read("ben");
    expect((await doc.stub.restoreVersion(agent("ben"), "main", 1) as R).ok).toBe(true);
  });
  it("numbers that don't exist are refused, and a draft goes back only as far as its start", async () => {
    for (const at of [0, -1, 99, 1.5, NaN]) expect(await doc.stub.restoreVersion(person("mia"), "main", at)).toMatchObject({ code: "bad_input" });
    await doc.edit("ann", "One.", "Uno.");
    await doc.stub.fork(agent("ann"), "d");
    await doc.read("ann", undefined, "d");
    await doc.edit("ann", "Two.", "Dos.", undefined, "d");
    expect(await doc.stub.restoreVersion(person("mia"), "d", 1)).toMatchObject({ code: "bad_input" });
    expect((await doc.stub.restoreVersion(person("mia"), "d", 2) as R).ok).toBe(true);
    expect(await doc.markup("d")).toContain("Two.");
  });
});

describe("deleting", () => {
  it("a document disappears for everybody, and its managers can bring it back as it was", async () => {
    const before = await doc.markup();
    const socket = (await connectTo(doc.stub, person("mia"))).webSocket!;
    let code = 0;
    socket.addEventListener("close", (e) => { code = e.code; });
    socket.accept();
    expect((await doc.stub.remove(manager, "main") as R).ok).toBe(true);
    await until(() => code === 4404);
    expect(await list()).not.toContain(doc.name);
    expect(await list({ deleted: true })).toContain(doc.name);
    expect(await list({ deleted: true }, callerFor({ sub: "x", max: "edit" }))).not.toContain(doc.name);
    for (const refused of [await doc.read("ann"), await doc.edit("ann", "One.", "x"), await doc.stub.fork(agent("ann"), "x"), await doc.create("html", "Again")]) expect(refused).toMatchObject({ ok: false });
    expect((await doc.read("ann")).text).toContain("was deleted by boss");
    expect((await doc.stub.bringBack(manager, "main") as R).ok).toBe(true);
    expect(await doc.markup()).toBe(before);
    expect(await list()).toContain(doc.name);
    await doc.sound();
  });
  it("after 30 days it is gone, and the name is free", async () => {
    await doc.stub.remove(manager, "main");
    expect(await runDurableObjectAlarm(doc.stub)).toBe(true);
    expect(await list({ deleted: true })).toContain(doc.name); // too early
    await runInDurableObject(doc.stub, (_o, state) => { state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'deleted'", String(Date.now() - 31 * DAY)); });
    await runDurableObjectAlarm(doc.stub);
    expect(await list({ deleted: true })).not.toContain(doc.name);
    expect(await runInDurableObject(doc.stub, (_o, state) => state.storage.sql.exec("SELECT count(*) n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").one().n)).toBe(0);
    expect((await doc.create("html", "New life")).ok).toBe(true);
    expect(await doc.log()).toHaveLength(1);
  });
  it("for good, at once: a person who manages it", async () => {
    expect((await doc.stub.destroy(person("mia")) as R).ok).toBe(true);
    expect((await doc.read("ann")).code).toBe("no_such_artifact");
    expect(await list({ deleted: true })).not.toContain(doc.name);
  });
  it("a draft: whoever made it, or their agent, or a manager. Merged ones stay", async () => {
    const editor = (claims: object) => callerFor({ max: "edit", ...claims });
    await doc.stub.fork(editor({ sub: "claude", kind: "agent", for: { id: "mia" } }), "d");
    expect(await doc.stub.remove(editor({ sub: "leo" }), "d")).toMatchObject({ code: "not_allowed" });
    expect((await doc.stub.remove(editor({ sub: "mia" }), "d") as R).ok).toBe(true);
    expect((await doc.read("ann", undefined, "d")).code).toBe("no_such_artifact");
    expect(await doc.stub.fork(agent("ann"), "d")).toMatchObject({ code: "exists" });
    expect((await doc.stub.bringBack(editor({ sub: "mia" }), "d") as R).ok).toBe(true);
    expect((await doc.read("ann", undefined, "d")).ok).toBe(true);
    await doc.stub.merge(agent("ann"), "d", true);
    expect(await doc.stub.remove(manager, "d")).toMatchObject({ code: "closed" });
  });
  it("a draft's days run out too, without touching the document, and numbers aren't used twice", async () => {
    await doc.stub.fork(agent("ann"), "d");
    await doc.read("ann", undefined, "d");
    await doc.edit("ann", "One.", "Uno.", undefined, "d");
    await doc.stub.remove(manager, "d");
    await runInDurableObject(doc.stub, (_o, state) => { state.storage.sql.exec("UPDATE drafts SET deleted = ?", Date.now() - 31 * DAY); });
    await runDurableObjectAlarm(doc.stub);
    expect(await doc.stub.bringBack(manager, "d")).toMatchObject({ ok: false });
    await doc.sound();
    await doc.edit("ann", "One.", "Eins.");
    expect((await doc.log()).at(-1)!.seq).toBe(3); // 2 was the draft's
  });
});

describe("pictures", () => {
  const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const big = (n: number) => { const b = new Uint8Array(n).fill(7); b.set(PNG); return b; };
  const put = async (bytes: Uint8Array, caller = person("mia")) => doc.stub.addImage(caller, bytes) as Promise<R>;
  const refOf = (r: R) => /image:[0-9a-f]{20}/.exec(r.text)![0];

  it("are stored once, shown by an address with a key, and come back byte for byte", async () => {
    const bytes = big(2_500_000);
    const ref = refOf(await put(bytes));
    expect(refOf(await put(bytes))).toBe(ref);
    await doc.edit("ann", "</article>", `<img src="${ref}" alt="A"></article>`);
    const socket = (await connectTo(doc.stub, person("mia"))).webSocket!;
    const got: any[] = [];
    socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
    socket.accept();
    await until(() => got.length > 0);
    const src = /<img [^>]*src="([^"]+)"/.exec(got[0].view)![1]!;
    const url = new URL(src.replace(/&amp;/g, "&"), `${base}/frame/html`);
    const response = await SELF.fetch(url);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    // Without its key, with a wrong one, or in another space: nothing.
    for (const wrong of [url.pathname, `${url.pathname}?k=x`, url.pathname.replace("/test/", "/other/") + url.search]) expect((await SELF.fetch(base + wrong)).status).toBe(404);
    await doc.stub.remove(manager, "main");
    expect((await SELF.fetch(url)).status).toBe(404);
  });
  it("the key changes every day, and the one of the day before still works", async () => {
    const id = refOf(await put(PNG)).slice(6);
    const set = (day: number) => runInDurableObject(doc.stub, (o, state) => { state.storage.sql.exec("DELETE FROM meta WHERE key LIKE 'key:%'"); (o as any).store.set(`key:${Math.floor(Date.now() / DAY) - day}`, "old"); });
    await set(1); expect(await doc.stub.image(id, "old")).not.toBeNull();
    await set(2); expect(await doc.stub.image(id, "old")).toBeNull();
    expect(await doc.stub.image(id, "")).toBeNull();
  });
  it("only real pictures, no SVG, not too big, and only ones that are there can be used", async () => {
    for (const bytes of [new TextEncoder().encode("<svg onload=alert(1)>"), new TextEncoder().encode("<html>"), new Uint8Array(0)]) expect(await put(bytes)).toMatchObject({ code: "bad_input" });
    expect(await put(big(10_000_001))).toMatchObject({ code: "too_big" });
    expect(await put(PNG, callerFor({ sub: "x", max: "view" }))).toMatchObject({ code: "not_allowed" });
    expect((await doc.edit("ann", "</article>", `<img src="image:00000000000000000000" alt=""></article>`)).text).toContain("no picture image:0000");
    for (const src of ["https://example.com/x.png", "javascript:1", "../files/x"]) expect((await doc.edit("ann", "</article>", `<img src="${src}" alt=""></article>`)).ok).toBe(false);
  });
  it("an upload address works once, for one document, without a pass", async () => {
    const reply = await SELF.fetch(`${base}/v1/tools/artifact_image`, { method: "POST", headers: { authorization: `Bearer ${await (await import("../src/pass")).signPass(env.ARTIFACTS_SECRET, { space: "test", sub: "ann", kind: "agent" }, 60)}` }, body: JSON.stringify({ artifact: doc.name }) });
    const address = /"(http[^"]+)"/.exec((await reply.json() as R).text)![1]!;
    expect((await SELF.fetch(address, { method: "POST", body: "not a picture" })).status).toBe(400);
    const sent = await SELF.fetch(address, { method: "POST", body: PNG });
    expect([sent.status, await sent.text()]).toEqual([200, expect.stringContaining("Stored as image:")]);
    expect((await SELF.fetch(address, { method: "POST", body: PNG })).status).toBe(400);
  });
  it("in an app, in markup, styles and records", async () => {
    const app = fresh("app");
    await app.create("app", "A", `<app title="A"><collection name="p" fields="pic:text"/></app>`);
    const ref = refOf(await app.stub.addImage(person("mia"), PNG) as R);
    await app.read("ann");
    await app.edit("ann", "</app>", `<style>body{background:url(${ref})}</style><markup><img src="${ref}"></markup></app>`);
    const socket = (await connectTo(app.stub, person("mia"))).webSocket!;
    let hello: any;
    socket.addEventListener("message", (e) => { hello ??= JSON.parse(e.data as string); });
    socket.accept();
    await until(() => !!hello);
    expect(hello.view).not.toContain("image:");
    expect(hello.view.split(`${hello.pictures.base}${ref.slice(6)}?k=${hello.pictures.key}`)).toHaveLength(3);
  });
  it("a person adds one in the viewer: after the block they were in", async () => {
    const ref = refOf(await put(PNG));
    const socket = (await connectTo(doc.stub, person("mia"))).webSocket!;
    const got: any[] = [];
    socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
    socket.accept();
    socket.send(JSON.stringify({ t: "picture", image: ref, id: await doc.id("One."), text: "cat", command: "1" }));
    await until(() => got.some((m) => m.t === "done" && m.ok));
    expect(await doc.markup()).toMatch(/One\.<\/p>\n<img id="\w+" alt="cat" src="image:/);
  });
});

it("tables made by the proof of concept are brought up to date, with their history", async () => {
  const stub = env.ARTIFACTS.getByName("test/from-before");
  await runInDurableObject(stub, async (_o, state) => {
    const { sql } = state.storage;
    sql.exec(ARTIFACT_STEPS[0] as string);
    for (const [k, v] of [["type", "html"], ["name", "from-before"]]) sql.exec("INSERT INTO meta VALUES (?, ?)", k, v);
    const ops = [{ op: "insert", id: "aaaaa", parent: null, after: null, kind: "article", props: {} }, { op: "insert", id: "bbbbb", parent: "aaaaa", after: null, kind: "h1", props: { "#text": "Old" } }];
    sql.exec("INSERT INTO commands VALUES (1, 'main', 'c1', 'ann', 'agent', 5, 'artifact_create', '{}', '{}', ?, 'Created.')", JSON.stringify(ops));
    sql.exec("INSERT INTO nodes VALUES ('main', 'aaaaa', NULL, 0, 'article', '{}', 1, 1, 0), ('main', 'bbbbb', 'aaaaa', 0, 'h1', '{\"#text\":\"Old\"}', 1, 1, 0)");
  });
  const { evictDurableObject } = await import("cloudflare:test");
  await evictDurableObject(stub);
  // It had no space and no access list, so whoever moves old documents over has to say.
  await runInDurableObject(stub, (o) => { (o as any).store.set("space", "test"); (o as any).store.set("access", '{"everyone":"edit","members":{}}'); });
  expect(((await stub.edit(person("mia"), "main", [{ old_string: "Old", new_string: "New" }])) as R).ok).toBe(true);
  expect(await stub.log(person("mia"), "main")).toMatchObject([{ who: "ann", name: "ann" }, { who: "user/mia", name: "mia" }]);
  expect(await stub.sound("main")).toBe(true);
});

it("the name of a deleted document is taken, so that whoever makes a new one can pick another", async () => {
  await doc.stub.remove(manager, "main");
  expect(await doc.stub.create(person("mia"), doc.name, "html", "Again")).toMatchObject({ ok: false, code: "exists", text: expect.stringContaining("was deleted by boss") });
});
