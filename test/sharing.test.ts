// Who a document is shared with, and the log of that. Names and IDs of people are in both, so most of this tries to get at
// them without managing the document: through the object, over HTTP, over a live connection, and from what else an answer holds.
import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Caller } from "../src/access";
import type { Sharing } from "../src/artifact";
import { Artifacts } from "../src/client";
import { signPass } from "../src/pass";
import { serveArtifacts } from "../src/serve";
import { NOBODY, shifts } from "../src/sharing";
import { callerFor, connectTo, fresh, inside, until } from "./helpers";
import type { Handle } from "./helpers";

const base = "http://localhost:8799", secret = (env as { ARTIFACTS_SECRET: string }).ARTIFACTS_SECRET;
const own = { share: undefined };
const mia = callerFor({ sub: "mia", name: "Mia", ...own }), leo = callerFor({ sub: "leo", name: "Leo", ...own }), kim = callerFor({ sub: "kim", name: "Kim", groups: ["finance"], ...own });
const system = callerFor({ sub: "system", name: "System", kind: "system", ...own });
type R = { ok: boolean; code: string; text: string };
let doc: Handle;
const share = (caller: Caller, change: object) => doc.stub.share(caller, change) as unknown as Promise<R>;
const sharing = (caller: Caller, before?: number) => doc.stub.sharing(caller, before) as unknown as Promise<Sharing & { refused?: R }>;
const said = async (caller = mia) => (await sharing(caller)).log.map(({ how, name, changes }) => [how, name, changes.map((c) => `${c.who} ${c.from} ${c.to}`).join(", ")]);
beforeEach(async () => { doc = fresh("sharing"); await doc.stub.create(mia, doc.name, "html", "Pay review", "<article><h1>Pay review</h1><p>One.</p></article>"); });

describe("the log of sharing", () => {
  it("has who, what and when, from the making of the document on, the newest first", async () => {
    const start = Date.now() - 1000;
    await share(mia, { members: { "user:leo": "view", "group:finance": "edit" } });
    await share(mia, { members: { "user:leo": "manage" } });
    await share(leo, { everyone: "view", members: { "group:finance": null } });
    expect(await said()).toEqual([
      ["share", "Leo", "everyone null view, group:finance edit null"],
      ["share", "Mia", "user:leo view manage"],
      ["share", "Mia", "user:leo null view, group:finance null edit"],
      ["create", "Mia", "user:mia null manage"],
    ]);
    const { log } = await sharing(mia);
    for (const { ts } of log) expect(ts).toBeGreaterThan(start);
    expect(log.map((e) => [e.n, e.by])).toEqual([[4, "user/leo"], [3, "user/mia"], [2, "user/mia"], [1, "user/mia"]]);
  });
  it("says for whom an agent did it, and how a document that is made for everyone began", async () => {
    const made = fresh("open"), agent = callerFor({ sub: "claude", name: "Claude", kind: "agent", for: { id: "mia", name: "Mia" }, share: "manage", max: "manage" }, "s1");
    await made.stub.create(agent, made.name, "html", "T");
    await made.stub.share(agent, { everyone: null });
    expect((await made.stub.sharing(mia) as unknown as Sharing).log).toMatchObject([
      { how: "share", name: expect.stringContaining("Claude"), for: "Mia", changes: [{ who: "everyone", from: "manage", to: null }] },
      { how: "create", for: "Mia", changes: [{ who: "everyone", from: null, to: "manage" }, { who: "user:mia", from: null, to: "manage" }] },
    ]);
  });
  it("holds nothing of what changed nothing, was refused, or came twice", async () => {
    await share(mia, { members: { "user:leo": "view" } });
    const before = await said();
    await share(mia, { members: { "user:leo": "view", "user:nobody": null } });
    await share(leo, { everyone: "view" });
    await share(mia, { members: { "user:mia": null } }); // nobody would manage it
    await share(mia, { members: Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`user:${i}`, "view"])) });
    expect(await said()).toEqual(before);
    expect((await sharing(mia)).members.map((m) => m.who)).toEqual(["user:mia", "user:leo"]);
  });
  it("a document from before it, or one that an older version has shared meanwhile, says how it was found. Looking changes nothing", async () => {
    await inside(doc.stub, (_object, { storage }) => { for (const [key] of [...storage.kv.list()]) if (key.startsWith("shar")) storage.kv.delete(key); });
    const keys = () => inside(doc.stub, (_object, { storage }) => [[...storage.kv.list()].length, storage.sql.exec("SELECT value FROM meta WHERE key = 'access'").one()]);
    const before = await keys();
    expect(await sharing(mia)).toMatchObject({ log: [], more: false, members: [{ who: "user:mia", role: "manage" }] });
    expect(await keys()).toEqual(before);
    await share(mia, { everyone: "view" });
    expect(await said()).toEqual([["share", "Mia", "everyone null view"], ["found", "", "user:mia null manage"]]);
    await inside(doc.stub, (_object, { storage }) => { storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'access'", JSON.stringify({ everyone: "edit", members: { "user:mia": "manage" } })); });
    await share(mia, { everyone: null });
    expect((await said()).slice(0, 2)).toEqual([["share", "Mia", "everyone edit null"], ["found", "", "everyone view edit"]]);
  });
  it("comes some at a time, and none is missing between two parts", async () => {
    for (let i = 0; i < 60; i++) await share(mia, { members: { "user:leo": i % 2 ? "view" : "edit" } });
    const first = await sharing(mia), rest = await sharing(mia, first.log.at(-1)!.n);
    expect([first.log.length, first.more, rest.more]).toEqual([50, true, false]);
    expect([...first.log, ...rest.log].map((e) => e.n)).toEqual(Array.from({ length: 61 }, (_, i) => 61 - i));
  });
  it("isn't in the history, and doesn't change what the hashes stand for", async () => {
    const head = (await doc.stub.info(mia))!.head;
    await share(mia, { members: { "user:secret-leo": "view" }, everyone: "view" });
    expect((await doc.stub.info(mia))!.head).toBe(head);
    for (const all of [false, true]) expect(JSON.stringify(await doc.stub.log(leo, "main", 0, all))).not.toContain("secret-leo");
    await doc.sound();
  });
  it("goes with a document that is deleted for good", async () => {
    await share(mia, { members: { "user:leo": "view" } });
    await doc.stub.destroy(mia);
    await doc.stub.create(kim, doc.name, "html", "New");
    expect(await said(kim)).toEqual([["create", "Kim", "user:kim null manage"]]);
  });
  it("names that are also names of something in JavaScript are only names", () => {
    const access = { everyone: null, members: JSON.parse('{"user:__proto__":"view","user:constructor":"edit"}') };
    expect(shifts(NOBODY, access)).toEqual([{ who: "user:__proto__", from: null, to: "view" }, { who: "user:constructor", from: null, to: "edit" }]);
  });
});

describe("only whoever manages a document finds out who else has it", () => {
  const passOf = (claims: object) => signPass(secret, { space: "test", sub: "leo", kind: "person", ...claims }, 60);
  const get = async (claims: object, path: string) => { const r = await SELF.fetch(`${base}/v1/documents/${doc.name}${path}`, { headers: { authorization: `Bearer ${await passOf(claims)}` } }); return { status: r.status, text: await r.text() }; };
  const SECRETS = /hidden|Hilda|user:mia/;
  beforeEach(async () => {
    await share(mia, { members: { "user:hidden-hilda": "edit", "user:leo": "edit", "group:finance": "view" } });
    await doc.stub.edit(callerFor({ sub: "hidden-hilda", name: "Hilda", ...own }), "main", [{ old_string: "One.", new_string: "Two." }]);
  });

  it("somebody who may edit or view is refused, by the object and over HTTP", async () => {
    for (const caller of [leo, kim, callerFor({ sub: "mia", max: "edit", ...own }), callerFor({ sub: "claude", kind: "agent", for: { id: "mia" }, ...own })]) {
      const answer = await sharing(caller);
      expect(answer.refused?.code).toBe("not_allowed");
      expect(JSON.stringify(answer)).not.toMatch(SECRETS);
    }
    for (const path of ["/sharing", "/sharing?before=99", "/people?called=Hilda", "@main/sharing"]) {
      const { status, text } = await get({}, path);
      expect([status, text], path).toEqual([403, expect.not.stringMatching(SECRETS)]);
    }
    expect((await get({}, "")).text).toContain('"access":null');
  });
  it("to somebody without access it doesn't exist, as if it had never been made", async () => {
    for (const path of ["/sharing", "/people?called=Hilda"]) {
      const { status, text } = await get({ sub: "eve" }, path), nowhere = await SELF.fetch(`${base}/v1/documents/never-made${path}`, { headers: { authorization: `Bearer ${await passOf({ sub: "eve" })}` } });
      expect([status, text]).toEqual([nowhere.status, await nowhere.text()]);
      expect(status).toBe(404);
    }
    expect((await SELF.fetch(`${base}/v1/documents/${doc.name}/sharing`)).status).toBe(401);
  });
  it("a pass for another document or another space is good for nothing here", async () => {
    for (const claims of [{ sub: "mia", doc: "something-else" }, { sub: "mia", grant: { "something-else": "manage" } }, { sub: "mia", space: "other" }, { sub: "system", kind: "system", space: "other" }]) expect((await get(claims, "/sharing")).status, JSON.stringify(claims)).toBe(404);
  });
  it("whoever stops managing it finds out nothing more, at once", async () => {
    await share(mia, { members: { "user:leo": "manage" } });
    expect((await get({}, "/sharing")).text).toMatch(/hidden-hilda/);
    await share(mia, { members: { "user:leo": "edit" } });
    expect((await get({}, "/sharing")).status).toBe(403);
  });
  it("a live connection says that something has changed only to those who manage it, and never what", async () => {
    const listen = async (caller: Caller) => {
      const socket = (await connectTo(doc.stub, caller)).webSocket!, got: string[] = [];
      socket.addEventListener("message", (e) => { got.push(e.data as string); });
      socket.accept();
      await until(() => got.some((m) => m.includes('"hello"')));
      return { socket, got };
    };
    const [manager, editor] = [await listen(mia), await listen(leo)];
    await share(mia, { members: { "user:hidden-olaf": "view" } });
    await until(() => manager.got.some((m) => JSON.parse(m).t === "sharing"));
    await share(mia, { members: { "user:hidden-olaf": "view" } }); // the same again is no news
    await doc.stub.place(mia, "Somewhere");
    await until(() => editor.got.some((m) => JSON.parse(m).t === "place"));
    expect(manager.got.filter((m) => JSON.parse(m).t === "sharing")).toEqual(['{"t":"sharing"}']);
    expect(editor.got.some((m) => JSON.parse(m).t === "sharing")).toBe(false);
    for (const { got, socket } of [manager, editor]) { expect(got.join()).not.toMatch(/hidden-/); socket.close(); }
  });
  it("a manager is offered only people they can see already: here, and in other documents that they manage", async () => {
    await share(mia, { members: { "user:hidden-hilda": null, "user:leo": "manage" } });
    const [leos, mias, edited] = [fresh("leos"), fresh("mias"), fresh("edited")];
    await leos.stub.create(leo, leos.name, "html", "T"); await leos.stub.share(leo, { members: { "user:olga": "view" } });
    await mias.stub.create(mia, mias.name, "html", "T"); await mias.stub.share(mia, { members: { "user:hidden-pia": "view" } });
    await edited.stub.create(mia, edited.name, "html", "T"); await edited.stub.share(mia, { members: { "user:leo": "edit", "user:hidden-rosa": "view" } });
    const { known } = JSON.parse((await get({ name: "Leo" }, "/sharing")).text) as Sharing;
    const names = known.map((k) => k.who);
    expect(names).toEqual(expect.arrayContaining(["user:hidden-hilda", "user:olga"])); // Hilda changed this document, which its history says
    expect(names.join()).not.toMatch(/pia|rosa|user:leo|user:mia/);
  });
});

describe("finding somebody by name, where people sign in", () => {
  let n = 0, space: string, server: ReturnType<typeof serveArtifacts>, artifacts: Artifacts;
  /** A stand-in for a sign-in: whoever the header says. */
  const signIn = async (id: string, name?: string): Promise<string> => (await (await server.fetch(new Request(`${base}/v1/sign-in`, { method: "POST", headers: { "x-who": JSON.stringify({ id, name }) } }), env as any)).json() as { pass: string }).pass;
  const ask = async (pass: string, path: string, init: RequestInit = {}) => { const r = await server.fetch(new Request(`${base}/v1/documents/${path}`, { ...init, headers: { authorization: `Bearer ${pass}` } }), env as any); return { status: r.status, body: await r.json() as any }; };
  const called = async (pass: string, text: string, name = "plan") => (await ask(pass, `${name}/people?called=${encodeURIComponent(text)}`));
  let anna: string;
  beforeEach(async () => {
    space = `sharing-${++n}`;
    server = serveArtifacts({ signIn: { space, with: [{ issuer: "test", who: async (request) => JSON.parse(request.headers.get("x-who") ?? "null") }] } });
    artifacts = new Artifacts({ url: base, secret, space, fetch: (request) => server.fetch(request, env as any) });
    anna = await signIn("a1", "Anna Smith");
    await signIn("b2", "Ben Okri"); await signIn("b3", "ben  okri"); await signIn("n4");
    expect((await ask(anna, "", { method: "POST", body: JSON.stringify({ name: "plan", type: "html", title: "Plan" }) })).status).toBe(201);
  });
  it("takes the whole name or the ID, and shows everybody who has it", async () => {
    expect((await called(anna, " BEN okri ")).body.people).toEqual([{ id: "test:b2", name: "Ben Okri" }, { id: "test:b3", name: "ben  okri" }]);
    expect((await called(anna, "test:n4")).body.people).toEqual([{ id: "test:n4", name: null }]);
  });
  it("gives nobody a list: not for a part, a pattern, or nothing at all", async () => {
    for (const text of ["", " ", "B", "Ben", "Okri", "Ben Okr", "%", "*", ".*", "test:", "b2", "__proto__"]) expect((await called(anna, text)).body, text).toEqual({ people: [] });
    expect((await ask(anna, "plan/people")).body).toEqual({ people: [] });
    expect(JSON.stringify((await ask(anna, "plan/sharing")).body)).not.toMatch(/Ben|test:[bn]/);
  });
  it("is not for agents, nor for a pass that is for some documents only", async () => {
    const pass = (who: object, limits = {}) => artifacts.passFor(who as any, limits);
    for (const token of [await pass({ agent: "claude", for: { id: "test:a1", name: "Anna" } }, { max: "manage" }), await pass({ id: "test:a1" }, { document: "plan" }), await pass({ id: "x" }, { grant: { plan: "manage" } })]) expect((await called(token, "Ben Okri")).status).toBe(403);
    const ben = await signIn("b2", "Ben Okri");
    expect((await called(ben, "Anna Smith")).status).toBe(404);
    await artifacts.share("plan", { members: { "user:test:b2": "edit" } });
    expect((await called(ben, "Anna Smith")).status).toBe(403);
  });
  it("whoever is on the list goes by the name of their sign-in, also in the log, and a linked login leads to its person", async () => {
    await ask(anna, "plan", { method: "PATCH", body: JSON.stringify({ access: { members: { "user:test:b2": "view" } } }) });
    const first = (await ask(anna, "plan/sharing")).body as Sharing;
    expect(first.members).toEqual([{ who: "user:test:a1", role: "manage", name: "Anna Smith" }, { who: "user:test:b2", role: "view", name: "Ben Okri" }]);
    expect(first.you).toEqual(["user:test:a1"]);
    expect(first.log[0]!.changes).toEqual([{ who: "user:test:b2", from: null, to: "view", name: "Ben Okri" }]);
    await artifacts.linkLogin("test:b2", "test:b3");
    const { members, log } = await artifacts.sharing("plan");
    expect(members.map((m) => m.who)).toEqual(["user:test:a1", "user:test:b3"]);
    expect(log[0]).toMatchObject({ by: "system/system", changes: [{ who: "user:test:b2", to: null }, { who: "user:test:b3", to: "view" }] });
    expect((await called(anna, "Ben Okri")).body.people).toEqual([{ id: "test:b3", name: "ben  okri" }]);
  });
  it("where nobody signs in there is nobody to find", async () => {
    const plain = serveArtifacts(), pass = await artifacts.passFor({ id: "test:a1" });
    const r = await plain.fetch(new Request(`${base}/v1/documents/plan/people?called=Ben%20Okri`, { headers: { authorization: `Bearer ${pass}` } }), env as any);
    expect([r.status, await r.json()]).toEqual([200, { people: [] }]);
  });
  it("the client goes through the log", async () => {
    await artifacts.share("plan", { everyone: "view" });
    const { log, everyone, you } = await artifacts.sharing("plan");
    expect([log.length, everyone, you]).toEqual([2, "view", []]);
    expect((await artifacts.sharing("plan", 2)).log.map((e) => e.how)).toEqual(["create"]);
  });
});
