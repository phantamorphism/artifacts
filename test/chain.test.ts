// The chain of hashes: that every change is in it, that it shows what was tampered with, and that old histories get one.
import { evictDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { Artifacts } from "../src/client";
import { canonical, ChainCheck, sha256 } from "../src/core/chain";
import type { Link } from "../src/core/chain";
import { agent, callerFor, fresh, inside, person } from "./helpers";
import type { Handle } from "./helpers";

const client = new Artifacts({ url: "http://localhost:8799", secret: env.ARTIFACTS_SECRET, space: "test", fetch: (request) => SELF.fetch(request) });
const system = callerFor({ sub: "system", kind: "system" });
const HTML = "<article><h1>Plan</h1><p>One.</p><p>Two.</p><p>Three.</p></article>";
let doc: Handle;
const all = async () => (await doc.stub.log(system, "main", 0, true)) as unknown as Link[];
const sql = (query: string, ...values: unknown[]) => inside(doc.stub, (_o, state) => state.storage.sql.exec(query, ...values as string[]).toArray());
const check = (links: Link[]) => { const chain = new ChainCheck(); links.forEach((link) => chain.add(link)); return chain; };

/** Main and a draft that both change, a merge, and a second draft that stays open. */
async function history() {
  await doc.edit("ann", "One.", "Uno.");
  await doc.stub.fork(agent("ann"), "d");
  await doc.read("ann", undefined, "d");
  await doc.edit("ann", "Two.", "Dos.", undefined, "d");
  await doc.edit("ann", "Three.", "Tres.");
  await doc.edit("ann", "Dos.", "Due.", undefined, "d");
  expect(await doc.stub.merge(agent("ann"), "d", true)).toMatchObject({ ok: true });
  await doc.stub.fork(agent("ann"), "open");
  await doc.read("ann", undefined, "open");
  await doc.edit("ann", "Uno.", "Un.", undefined, "open");
  await doc.read("ann");
  await doc.edit("ann", "Tres.", "Drei.");
}
beforeEach(async () => { doc = fresh("chain"); await doc.create("html", "Plan", HTML); await doc.read("ann"); });

describe("the hash", () => {
  it("is SHA-256, for every length around a block and for any text", async () => {
    const real = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    for (let n = 0; n < 200; n++) expect(sha256("a".repeat(n))).toBe(await real("a".repeat(n)));
    for (const text of ["ü€😀\u0000\n\"", "x".repeat(1_000_003)]) expect(sha256(text)).toBe(await real(text));
  });
  it("doesn't depend on the order in which something was put together", () => {
    expect(canonical({ b: [1, { d: null, c: "\n" }], a: undefined, "10": true, "9": false })).toBe('{"10":true,"9":false,"b":[1,{"c":"\\n","d":null}]}');
    expect(canonical({ x: 1, y: 2 })).toBe(canonical({ y: 2, x: 1 }));
  });
});

describe("the chain", () => {
  it("links every change to the one before it on its line, a draft to where it left main, and a merge to both", async () => {
    await history();
    const links = await all();
    const at = (seq: number) => links.find((l) => l.seq === seq)!;
    const merged = links.find((l) => l.tool === "artifact_merge")!;
    expect(links.map((l) => [l.seq, l.draft])).toEqual([[1, "main"], [2, "main"], [3, "d"], [4, "main"], [5, "d"], [6, "main"], [7, "open"], [8, "main"]]);
    expect(at(1).parents).toEqual([]);
    expect(at(2).parents).toEqual([at(1).hash]);
    expect(at(3).parents).toEqual([at(2).hash]);
    expect(at(5).parents).toEqual([at(3).hash]);
    expect(merged.parents).toEqual([at(4).hash, at(5).hash]);
    expect(at(7).parents).toEqual([merged.hash]);
    expect(at(8).parents).toEqual([merged.hash]);
    expect(check(links)).toMatchObject({ problem: null, changes: 8 });
    expect((await doc.stub.info(system))!.head).toBe(at(8).hash);
    await doc.sound();
  });

  it("a merge leaves the draft's own changes as they were", async () => {
    await doc.stub.fork(agent("ann"), "d");
    await doc.read("ann", undefined, "d");
    await doc.edit("ann", "Two.", "Dos.", undefined, "d");
    const before = await doc.log("d");
    await doc.stub.merge(agent("ann"), "d", true);
    expect(await doc.log("d")).toEqual(before);
  });

  it("a merge that changes nothing in main is still in the history, and one of an untouched draft isn't", async () => {
    for (const d of ["same", "untouched"]) await doc.stub.fork(agent("ann"), d);
    await doc.read("ann", undefined, "same");
    await doc.edit("ann", "One.", "Uno.", undefined, "same");
    await doc.edit("ann", "One.", "Uno.");
    expect(await doc.stub.merge(agent("ann"), "same", true)).toMatchObject({ ok: true });
    const last = (await all()).at(-1)!;
    expect(last).toMatchObject({ tool: "artifact_merge", ops: [] });
    expect(last.parents).toHaveLength(2);
    expect(await doc.stub.merge(agent("ann"), "untouched", true)).toMatchObject({ ok: true });
    expect((await all()).at(-1)!.hash).toBe(last.hash);
    expect((await doc.stub.history(agent("ann"), "main")).text).toContain('merged the draft "same"');
    await doc.sound();
  });

  it("holds what is stored, also when a text was cut in the middle of a character", async () => {
    const half = `${"x".repeat(88)}😀 and more`; // the summary shows the first 90 characters of the line
    for (let i = 0; i < 4; i++) expect(await doc.edit("ann", "</article>", `<p>${"-".repeat(i)}${half}\u200b "quoted" </p>\n</article>`)).toMatchObject({ ok: true });
    await doc.sound();
  });

  it("a deleted draft goes for good without leaving a gap", async () => {
    await history();
    await doc.stub.remove(callerFor({ sub: "boss", kind: "agent", max: "manage" }), "open");
    expect((await all()).some((l) => l.draft === "open")).toBe(false);
    await inside(doc.stub, (o) => o.store.dropDraft("open"));
    await doc.edit("ann", "Due.", "Zwei.");
    expect(await client.verify(doc.name)).toMatchObject({ ok: true, changes: 8 });
  });
});

describe("checking it from outside", () => {
  it("finds nothing wrong with what nobody touched, and a head that was kept is still there later", async () => {
    await history();
    const { head } = (await client.get(doc.name))!;
    await doc.edit("ann", "Drei.", "Vier.");
    const found = await client.verify(doc.name, head);
    expect(found).toMatchObject({ ok: true, problem: null, changes: 9 });
    expect(found.head).toBe((await client.changes(doc.name)).at(-1)!.hash);
    expect(await client.verify(doc.name, "0".repeat(64))).toMatchObject({ ok: false });
  });

  it("goes on after a part when the history doesn't fit into one answer", async () => {
    for (let i = 0; i < 10; i++) expect(await doc.edit("ann", i ? (await doc.markup()).split("\n").find((l) => l.includes("aaaa"))! : await doc.line("One."), `<p>${i}${"a".repeat(600_000)}</p>`)).toMatchObject({ ok: true });
    expect((await all()).length).toBeLessThan((await client.changes(doc.name)).length);
    expect(await client.verify(doc.name)).toMatchObject({ ok: true, changes: (await client.changes(doc.name)).length });
  });

  const tampering: Record<string, [string, ...unknown[]]> = {
    "a word": ["UPDATE commands SET ops = replace(ops, 'Dos.', 'Dog.') WHERE seq = 3"],
    "the author": ["UPDATE commands SET who = 'agent//ben/', name = 'ben' WHERE seq = 2"],
    "the time": ["UPDATE commands SET ts = ts - 1 WHERE seq = 4"],
    "the call as it was made": ["UPDATE commands SET request = '{}' WHERE seq = 4"],
    "what a merge says it merged": ["UPDATE commands SET detail = replace(detail, '\"d\"', '\"e\"') WHERE seq = 6"],
    "a merge without its second side": [`UPDATE commands SET parents = json_remove(parents, '$[1]') WHERE seq = 6`],
    "a change taken out": ["DELETE FROM commands WHERE seq = 4"],
    "a draft's change taken out": ["DELETE FROM commands WHERE seq = 5"],
  };
  for (const [what, [query, ...values]] of Object.entries(tampering)) it(`shows ${what}`, async () => {
    await history();
    expect(await client.verify(doc.name)).toMatchObject({ ok: true });
    await sql(query, ...values);
    const { ok, problem } = await client.verify(doc.name);
    expect(ok).toBe(false);
    expect(problem).toMatch(/^change \d: /);
  });

  it("a history that was cut short or made anew as a whole fits together, and only a head from before gives it away", async () => {
    await history();
    const { head } = (await client.get(doc.name))!;
    await sql("DELETE FROM commands WHERE seq = 8");
    expect(await client.verify(doc.name)).toMatchObject({ ok: true });
    expect(await client.verify(doc.name, head)).toMatchObject({ ok: false, problem: expect.stringContaining("the change that was kept") });
    await sql("UPDATE commands SET name = 'ben' WHERE seq = 1");
    const { chainAll } = await import("../src/links");
    await inside(doc.stub, (_o, state) => chainAll(state.storage.sql));
    expect(await client.verify(doc.name)).toMatchObject({ ok: true });
    expect(await client.verify(doc.name, head)).toMatchObject({ ok: false });
  });

  it("somebody without access learns nothing", async () => {
    const leo = client.as({ id: "leo" });
    await doc.stub.share(system, { everyone: null });
    await expect(leo.verify(doc.name)).rejects.toMatchObject({ code: "no_such_artifact" });
  });
});

it("a history from before there were hashes gets the ones it would have had", async () => {
  await history();
  await doc.stub.restoreVersion(person("mia"), "main", 2);
  const before = await all();
  await inside(doc.stub, (_o, state) => state.storage.sql.exec("ALTER TABLE commands DROP COLUMN hash; ALTER TABLE commands DROP COLUMN parents; ALTER TABLE drafts DROP COLUMN deleted_by; UPDATE steps SET n = 2"));
  await evictDurableObject(doc.stub);
  expect(await all()).toEqual(before);
  await doc.sound();
});
