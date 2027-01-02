import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Caller } from "../src/access";
import { KEEP_DAYS } from "../src/deleted";
import { signPass } from "../src/pass";
import { callerFor, Handle, inside, until } from "./helpers";

const base = "http://localhost:8799", DAY = 86_400_000;
type R = { ok: boolean; code?: string; text: string };
let spaces = 0;
/** A space of its own for each test, with people in it who share nothing unless they say so. */
function place() {
  const space = `deleted-${spaces++}`;
  const claims = (sub: string, more: object = {}) => ({ space, sub, name: sub, kind: "person" as const, share: undefined, ...more });
  const caller = (sub: string, more?: object): Caller => callerFor(claims(sub, more));
  const index = env.ARTIFACT_INDEX.getByName(space);
  const make = async (name: string, folder?: string, members: Record<string, "view" | "edit" | "manage"> = {}) => {
    const doc = new Handle(env.ARTIFACTS.getByName(`${space}/${name}`), name);
    expect((await doc.stub.create(caller("mia"), name, "html", name.toUpperCase(), undefined, undefined, { members }, folder)).ok).toBe(true);
    return doc.stub;
  };
  const pass = (sub: string, more: object = {}) => signPass(env.ARTIFACTS_SECRET, claims(sub, more) as any, 60);
  const back = async (sub: string, address: string, more: object = {}) => {
    const r = await SELF.fetch(`${base}/v1/documents/${address}/restore`, { method: "POST", headers: { authorization: `Bearer ${await pass(sub, more)}` }, body: "{}" });
    return { status: r.status, ...(await r.json() as R) };
  };
  /** The viewer's list, as somebody has it open. */
  const watch = async (sub: string, more: object = {}) => {
    const socket = (await SELF.fetch(`${base}/live`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `artifacts, ${await pass(sub, more)}` } })).webSocket!;
    const got: any[] = [];
    socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
    socket.accept();
    await until(() => got.length > 0);
    const ask = async (search = "", after?: unknown) => { const n = got.length; socket.send(JSON.stringify({ t: "deleted", search, after })); await until(() => got.length > n); return got.at(-1); };
    return { got, ask, names: async (search?: string) => (await ask(search)).items.map((g: any) => (g.draft === null ? g.name : `${g.name}@${g.draft}`)) };
  };
  const ok = async (done: Promise<unknown>) => expect(await done).toMatchObject({ ok: true });
  return { space, caller, index, make, back, watch, ok };
}

describe("what was deleted", () => {
  it("is listed with who and when and how long is left, the last first, and comes back into its folder with one call", async () => {
    const { caller, make, back, watch, ok, index } = place(), mia = caller("mia");
    const [one, two] = [await make("one", "Clients/Acme"), await make("two")];
    await make("three");
    await ok(two.fork(mia, "short"));
    const list = await watch("mia");
    expect(list.got[0].deletes).toBe(true);
    expect(await list.names()).toEqual([]);
    await ok(one.remove(mia, "main"));
    await new Promise((r) => setTimeout(r, 2));
    await ok(two.remove(callerFor({ space: mia.space, sub: "claude", name: "Claude", kind: "agent", max: "manage", for: { id: "mia", name: "Mia" } }), "short"));
    const { items, more, first } = await list.ask();
    expect([more, first]).toEqual([false, true]);
    expect(items).toEqual([
      { name: "two", draft: "short", type: "html", title: "TWO", folder: "", deleted: expect.any(Number), by: "Claude (for Mia)", until: items[0].deleted + KEEP_DAYS * DAY },
      { name: "one", draft: null, type: "html", title: "ONE", folder: "Clients/Acme", deleted: expect.any(Number), by: "mia", until: items[1].deleted + KEEP_DAYS * DAY },
    ]);
    expect(await list.names("acme")).toEqual(["one"]);
    expect(await list.names("SHORT")).toEqual(["two@short"]);
    expect(await index.list(mia, { deleted: true })).toMatchObject([{ name: "one", deletedBy: "mia" }]);
    expect(await index.folders(mia)).toEqual([{ path: "", documents: 2 }]); // its folder went with it
    await ok(back("mia", "one"));
    await ok(back("mia", "two@short"));
    expect(await list.names()).toEqual([]);
    expect(await index.folders(mia)).toContainEqual({ path: "Clients/Acme", documents: 1 }); // and is there again
    expect(await index.list(mia, { folder: "Clients/Acme" })).toMatchObject([{ name: "one", deleted: null, deletedBy: null }]);
    expect(await back("mia", "one")).toMatchObject({ ok: false, code: "no_change" });
  });

  it("is listed only for whoever may bring it back, and nobody else gets it back either", async () => {
    const { caller, make, back, watch, ok } = place(), mia = caller("mia"), ann = caller("ann");
    const doc = await make("plan", "Secret", { "user:ann": "edit", "user:leo": "edit", "user:vic": "view", "user:max": "manage" }), gone = await make("gone", "Secret", { "user:ann": "edit", "user:vic": "view", "user:max": "manage" });
    await make("other", undefined, { "user:ann": "manage" });
    await ok(doc.fork(ann, "anns"));
    await ok(doc.fork(mia, "mias"));
    await ok(gone.fork(ann, "within"));
    await ok(gone.remove(ann, "within"));
    for (const draft of ["anns", "mias"]) await ok(doc.remove(mia, draft));
    await ok(gone.remove(mia, "main"));
    /** Who asks, with which pass, and what they may bring back. */
    const people: [string, object, string[]][] = [
      ["mia", {}, ["gone", "plan@anns", "plan@mias"]], ["max", {}, ["gone", "plan@anns", "plan@mias"]],
      ["ann", {}, ["plan@anns"]], // she made that draft. Hers of the deleted document waits for the document
      ["leo", {}, []], ["vic", {}, []], ["eve", {}, []],
      ["mia", { max: "edit" }, ["plan@mias"]], ["mia", { max: "view" }, []], ["ann", { max: "view" }, []],
      ["mia", { doc: "other" }, []], ["mia", { doc: "gone" }, ["gone"]], ["mia", { grant: { plan: "edit" } }, ["plan@mias"]], ["mia", { grant: {} }, []],
      ["mia", { space: "elsewhere" }, []], ["claude", { kind: "agent", for: { id: "mia" } }, ["plan@mias"]], ["claude", { kind: "agent" }, []],
    ];
    const all = ["gone", "gone@within", "plan@anns", "plan@mias"];
    for (const [sub, more, may] of people) {
      const who = `${sub} ${JSON.stringify(more)}`, seen = await watch(sub, more);
      expect((await seen.names()).sort(), who).toEqual(may);
      expect((await seen.names("secret")).sort(), who).toEqual(may);
      for (const address of all.filter((a) => !may.includes(a))) expect(await back(sub, address, more), `${who} ${address}`).toMatchObject({ ok: false });
      // Nothing that was sent names what they may not know of, nor who made a draft.
      const told = JSON.stringify(seen.got.filter((m) => m.t === "deleted"));
      for (const word of ["gone", "within", "anns", "mias"]) if (!may.some((a) => a.includes(word))) expect(told, who).not.toContain(word);
      expect(told).not.toMatch(/maker|by_id|user:/);
    }
    expect((await watch("mia")).got[0].deletes).toBe(true);
    expect((await watch("mia", { max: "view" })).got[0].deletes).toBe(false);
    // What they were refused is still where it was, and what they may do works.
    await ok(back("ann", "plan@anns"));
    await ok(back("max", "gone"));
    expect(await (await watch("ann")).names()).toEqual(["gone@within"]);
  });

  it("an odd question is answered like any other, or not at all", async () => {
    const { caller, make, watch, ok } = place();
    await ok((await make("plan", undefined, { "user:vic": "view" })).remove(caller("mia"), "main"));
    const vic = await watch("vic"), mia = await watch("mia");
    for (const after of [null, "x", [], [1], ["9", "a"], { 0: 1 }, [Number.MAX_SAFE_INTEGER, ""]]) {
      expect((await vic.ask("", after)).items).toEqual([]);
      expect((await mia.ask("", after)).items).toHaveLength(1);
    }
    expect((await mia.ask("", [0, ""])).items).toEqual([]);
    for (const search of ["%", "' OR 1=1 --", "user:mia"]) expect(await mia.names(search)).toEqual([]);
  });

  it("whoever may bring something back hears that there is more or less of it, and nobody else", async () => {
    const { caller, make, watch, ok, back } = place(), mia = caller("mia");
    const doc = await make("plan", undefined, { "user:leo": "edit", "user:max": "manage" });
    await ok(doc.fork(mia, "d"));
    const [max, leo, eve] = [await watch("max"), await watch("leo"), await watch("eve")];
    const heard = (who: typeof max) => who.got.filter((m) => m.t === "deletions").length;
    await ok(doc.remove(mia, "d")); await until(() => heard(max) === 1);
    await ok(back("max", "plan@d")); await until(() => heard(max) === 2);
    await ok(doc.remove(mia, "main")); await until(() => heard(max) === 3);
    await ok(doc.destroy(mia)); await until(() => heard(max) === 4);
    expect([heard(leo), heard(eve)]).toEqual([0, 0]);
    expect(eve.got).toHaveLength(1);
    expect(max.got.filter((m) => m.t === "deletions").every((m) => Object.keys(m).length === 1)).toBe(true); // it says nothing of what
  });

  it("whoever is taken off a document hears no more of it, also of a draft they made", async () => {
    const { caller, make, watch, ok, back } = place(), mia = caller("mia"), ann = caller("ann");
    const doc = await make("plan", undefined, { "user:ann": "edit" });
    await ok(doc.fork(ann, "hers"));
    await ok(doc.remove(ann, "hers"));
    const seen = await watch("ann");
    expect(await seen.names()).toEqual(["plan@hers"]);
    await ok(doc.share(mia, { members: { "user:ann": "view" } }));
    expect(await seen.names()).toEqual([]);
    expect(await back("ann", "plan@hers")).toMatchObject({ ok: false });
    await ok(doc.share(mia, { members: { "user:ann": null } }));
    expect(await seen.names()).toEqual([]);
  });

  it("is off the list when its time is up, also before it is wiped", async () => {
    const { caller, index, make, watch, ok } = place(), mia = caller("mia");
    const plan = await make("plan"), notes = await make("notes");
    await ok(plan.fork(mia, "d"));
    await ok(plan.remove(mia, "d"));
    await ok(notes.remove(mia, "main"));
    const seen = await watch("mia"), old = Date.now() - 31 * DAY;
    expect(await seen.names()).toHaveLength(2);
    await inside(index, (_o, state) => { state.storage.sql.exec("UPDATE docs SET deleted = ? WHERE name = 'notes'", old); });
    expect(await seen.names()).toEqual(["plan@d"]);
    await inside(plan, (_o, state) => { state.storage.sql.exec("UPDATE drafts SET deleted = ?", old); });
    await runDurableObjectAlarm(plan);
    expect(await seen.names()).toEqual([]);
    expect(await inside(index, (_o, state) => state.storage.sql.exec("SELECT gone FROM docs WHERE name = 'plan'").one().gone)).toBe("[]");
  });

  it("many of them come in pages, each of them once, also those from the same moment", async () => {
    const { index, watch } = place(), now = Date.now();
    await inside(index, (o) => { for (let i = 0; i < 250; i++) o.touch({ name: `d${i}`, type: "html", title: `Doc ${i}`, folder: "", drafts: [], updated: 1, by: "a", deleted: i % 2 ? now - (i < 120 ? 5 : i) : null, deletedBy: "a" }, { everyone: "manage", members: {} }, 1, i % 2 ? [] : [{ name: "x", maker: "user:z", deleted: now - 5, by: null }]); });
    const seen = await watch("leo"), names = new Set<string>();
    let page = await seen.ask(), pages = 1;
    for (;; pages++) {
      for (const g of page.items) names.add(`${g.name}@${g.draft ?? ""}`);
      if (!page.more) break;
      const last = page.items.at(-1);
      page = await seen.ask("", [last.deleted, `${last.name}@${last.draft ?? ""}`]);
      expect(page.first).toBe(false);
    }
    expect([pages, names.size]).toEqual([3, 250]);
  });
});

it("what was deleted before the list knew of it turns up when its document is next opened", async () => {
  const { caller, index, make, watch, ok } = place(), mia = caller("mia");
  const plan = await make("plan"), notes = await make("notes");
  await ok(plan.fork(mia, "d"));
  await ok(plan.remove(mia, "d"));
  await ok(notes.remove(mia, "main"));
  // As the version before this one has left it: no word of who, and nothing of drafts in the list.
  for (const stub of [plan, notes]) await inside(stub, (_o, state) => { state.storage.sql.exec("ALTER TABLE drafts DROP COLUMN deleted_by; UPDATE steps SET n = 3"); });
  await inside(index, (_o, state) => { state.storage.sql.exec("ALTER TABLE docs DROP COLUMN deletedBy; ALTER TABLE docs DROP COLUMN gone; UPDATE steps SET n = 2"); });
  for (const stub of [plan, notes, index]) await evictDurableObject(stub as never);
  const seen = await watch("mia");
  expect((await seen.ask()).items).toMatchObject([{ name: "notes", by: null }]); // the list had this one already
  await plan.info(mia); await notes.info(mia);
  await until(() => seen.got.filter((m) => m.t === "deletions").length === 2);
  expect((await seen.ask()).items).toMatchObject([{ name: "notes", draft: null, by: "mia" }, { name: "plan", draft: "d", by: null }]);
});
