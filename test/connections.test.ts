// What is kept of the agents that connect, who sees it, and that ending one ends that one and nothing else.
import { env, evictDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { Artifacts } from "../src/client";
import { Connections } from "../src/connections";
import { openPass, signPass } from "../src/pass";
import type { Connection } from "../src/pass";
import { fresh, inside, until } from "./helpers";

const base = "http://localhost:8799", secret = env.ARTIFACTS_SECRET, DAY = 24 * 3600;
const inSpace = (space: string) => new Artifacts({ url: base, secret, space, fetch: (request) => SELF.fetch(request) });
const space = () => fresh("conn").name;
const index = (space: string) => env.ARTIFACT_INDEX.getByName(space);
/** A pass as somebody's own server makes it, from five seconds ago unless it says otherwise. Nothing in it names a connection. */
const pass = (space: string, claims: object, { ago = 5000, seconds = 90 * DAY } = {}) => signPass(secret, { space, sub: "mia", kind: "person", ...claims } as any, seconds, Date.now() - ago);
const claude = (person: string, more = {}) => ({ sub: "claude-code", name: "Claude", kind: "agent", for: { id: person }, ...more });
const ask = (token: string, path = "documents", init: RequestInit = {}) => SELF.fetch(`${base}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}` } });
const status = async (token: string) => (await ask(token)).status;
const mcp = (token: string, method = "tools/list", params = {}) => SELF.fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const listed = async (token: string): Promise<Connection[]> => ((await (await ask(token, "connections")).json()) as any).connections;
const end = (token: string, id: string) => ask(token, `connections/${id}`, { method: "DELETE" });
const open = async (token: string, doc?: string) => {
  const socket = (await SELF.fetch(`${base}/live${doc ? `?doc=${doc}` : ""}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `artifacts, ${token}` } })).webSocket!, here = { code: 0, heard: [] as any[] };
  socket.addEventListener("close", (e) => { here.code = e.code; });
  socket.addEventListener("message", (e) => { here.heard.push(JSON.parse(e.data as string)); });
  socket.accept();
  return here;
};

describe("a record", () => {
  it("is there once an agent has used its pass, also one that was made before there were any", async () => {
    const a = space(), mia = await pass(a, {}), host = inSpace(a);
    const old = await pass(a, claude("mia", { max: "manage", share: "manage" })), { headers } = await host.mcp({ agent: "codex", for: { id: "mia" } }, { document: "plan" });
    expect(await listed(mia)).toEqual([]); // signed, and nobody has come with them yet
    expect(await status(old)).toBe(200);
    expect((await mcp(headers.Authorization.slice(7))).status).toBe(200);
    const all = await listed(mia), [codex, before] = ["codex", "claude-code"].map((name) => all.find((c) => c.agent === name)!) as [Connection, Connection];
    expect(all.length).toBe(2);
    const { iat, exp } = await openPass(secret, old);
    expect(before).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), agent: "claude-code", name: "Claude", person: "mia", max: "manage", share: "manage", document: null, grant: null, made: iat * 1000, until: exp * 1000, last: expect.any(Number) });
    expect(Math.abs(before.last - Date.now())).toBeLessThan(5000);
    expect(codex).toMatchObject({ name: null, max: "edit", share: null, document: "plan" });
  });

  it("two connections of one agent are two, however much their passes are alike", async () => {
    const a = space(), host = inSpace(a), who = { agent: "claude-code", name: "Claude", for: { id: "mia" } };
    const two = await Promise.all([host.passFor(who), host.passFor(who)]);
    for (const token of two) expect(await status(token)).toBe(200);
    expect((await listed(await pass(a, {}))).length).toBe(2);
  });

  it("is not made for people, for passes of an hour or less, or for the agents that an app works as", async () => {
    const a = space(), host = inSpace(a);
    await ask(await pass(a, {}));
    await ask(await pass(a, claude("mia"), { seconds: 3600 }));
    await host.as({ agent: "writer", for: { id: "mia" } }).list();
    expect(await listed(await pass(a, {}))).toEqual([]);
  });

  it("says when it was last used, and is written once a minute at most", async () => {
    const a = space();
    await ask(await pass(a, claude("mia")));
    await inside(index(a), (_o, state) => {
      const connections = new Connections(state.storage as any), now = Date.now() + 1000, [c] = connections.list("mia") as [Connection];
      const last = () => connections.list("mia")[0]!.last;
      connections.note({ ...c, last: 0 }, now); expect(last()).toBe(c.last);
      connections.note({ ...c, last: 0 }, now + 60_000); expect(last()).toBe(now + 60_000);
    });
  });

  it("goes when its pass has run out, and so does what was kept of its end", async () => {
    const a = space(), mia = await pass(a, {});
    const short = await pass(a, claude("mia"), { ago: 3600_000, seconds: 3601 }); // it has a second left, or a little less
    expect(await status(short)).toBe(200);
    const [c] = await listed(mia) as [Connection];
    expect((await end(mia, c.id)).status).toBe(200);
    const kept = () => inside(index(a), (_o, state) => [[...state.storage.kv.list({ prefix: "connection:" })].length, state.storage.sql.exec("SELECT * FROM cut_off").toArray().length]);
    expect(await kept()).toEqual([1, 1]);
    await new Promise((r) => setTimeout(r, Math.max(0, c.until - Date.now()) + 20));
    await listed(mia);
    expect(await kept()).toEqual([0, 0]);
    expect(await status(short)).toBe(401);
  });
});

describe("ending one", () => {
  it("ends its pass and all it has open, and nothing of anybody else, also of the same agent", async () => {
    const a = space(), host = inSpace(a), [mia, leo] = [await pass(a, {}), await pass(a, { sub: "leo" })];
    await host.create({ name: "plan", type: "html", title: "Plan", access: { everyone: "edit" } });
    const [its, other, leos] = await Promise.all([pass(a, claude("mia")), pass(a, claude("mia", { name: "Claude on the laptop" })), pass(a, claude("leo"))]) as [string, string, string];
    const all = { its: [await open(its), await open(its, "plan")], rest: [await open(other), await open(other, "plan"), await open(leos, "plan"), await open(mia), await open(mia, "plan")] };
    const call = (token: string, tool: string, input: object) => ask(token, `tools/${tool}`, { method: "POST", body: JSON.stringify({ artifact: "plan", ...input }) }).then((r) => r.json()) as Promise<any>;
    const ticket = async (token: string) => /"(http[^"]+)"/.exec((await call(token, "artifact_image", {})).text)![1]!;
    const [itsTicket, othersTicket] = [await ticket(its), await ticket(other)], waiting = call(its, "artifact_wait", { seconds: 20 });
    await until(() => [...all.its, ...all.rest].every((s) => s.heard.length > 0));

    const c = (await listed(mia)).find((c) => c.name === "Claude")!;
    expect((await end(mia, c.id)).status).toBe(200);
    expect(await waiting).toMatchObject({ ok: false, text: "Your access has ended." });
    await until(() => all.its.every((s) => s.code === 4403));
    expect([await status(its), (await mcp(its)).status, (await mcp(its, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } })).status]).toEqual([401, 401, 401]);
    const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (x) => x.charCodeAt(0));
    expect(await Promise.all([itsTicket, othersTicket].map(async (address) => (await SELF.fetch(address, { method: "POST", body: PNG })).status))).toEqual([400, 200]);

    expect(await Promise.all([other, leos, mia, leo].map(status))).toEqual([200, 200, 200, 200]);
    expect(all.rest.map((s) => s.code)).toEqual([0, 0, 0, 0, 0]);
    expect((await listed(mia)).map((c) => c.name)).toEqual(["Claude on the laptop"]);
    expect((await listed(leo)).length).toBe(1);
  });

  it("is for good: after a new start, for a pass from a clock that is ahead, and however its signature is written", async () => {
    const a = space(), mia = await pass(a, {}), ahead = await pass(a, claude("mia"), { ago: -20_000 });
    expect(await status(ahead)).toBe(200);
    // The last letter of a signature has bits that count for nothing, so the same one can be written in four ways.
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_", at = letters.indexOf(ahead.at(-1)!);
    const ways = [0, 1, 2, 3].map((n) => ahead.slice(0, -1) + letters[(at & ~3) + n]);
    expect(new Set(await Promise.all(ways.map(status)))).toEqual(new Set([200])); // genuine, all of them
    const [c, ...more] = await listed(mia) as [Connection];
    expect(more).toEqual([]);
    expect((await end(mia, c.id)).status).toBe(200);
    await evictDurableObject(index(a));
    expect(await Promise.all(ways.map(status))).toEqual([401, 401, 401, 401]);
    expect(await listed(mia)).toEqual([]); // and trying doesn't bring it back
    expect((await end(mia, c.id)).status).toBe(404);
  });

  it("cutting off a person or an agent takes their connections out of the list, in every space", async () => {
    const [a, b] = [space(), space()], [mia, sam] = [`${a}-mia`, `${a}-sam`], codex = `${a}-codex`;
    for (const s of [a, b]) for (const claims of [claude(mia), claude(sam), claude(sam, { sub: codex })]) await ask(await pass(s, claims));
    const agents = async (s: string) => (await inSpace(s).connections()).map((c) => `${c.person} ${c.agent}`).sort();
    expect((await agents(b)).length).toBe(3);
    await inSpace(a).cutOff({ user: mia });
    await inSpace(a).cutOff({ agent: codex });
    for (const s of [a, b]) expect(await agents(s)).toEqual([`${sam} claude-code`]);
  });

  it("whoever holds the secret sees all of them, also of an agent that works for nobody, and can end each", async () => {
    const a = space(), host = inSpace(a), bot = await pass(a, { sub: "bot", kind: "agent" });
    await ask(bot); await ask(await pass(a, claude("mia")));
    expect((await host.as({ id: "mia" }).connections()).map((c) => c.agent)).toEqual(["claude-code"]);
    const its = (await host.connections()).find((c) => c.agent === "bot")!;
    expect(its.person).toBe(null);
    await expect(host.as({ id: "mia" }).endConnection(its.id)).rejects.toMatchObject({ code: "no_such_connection" });
    await host.endConnection(its.id);
    expect([await status(bot), (await host.connections()).length]).toEqual([401, 1]);
  });
});

describe("nobody gets at it who shouldn't", () => {
  it("an agent can't list, end or change one, its own or another, whatever its pass allows", async () => {
    const a = space(), mia = await pass(a, {}), full = { max: "manage", share: "manage", merge: "any" };
    const victim = await pass(a, claude("mia", { name: "Other" }));
    await ask(victim);
    const agents = [claude("mia", full), { sub: "mia", kind: "agent", ...full }, { sub: "chat", kind: "agent", for: { id: "mia" }, ...full }, { sub: "user:mia", kind: "agent", ...full }];
    for (const seconds of [60, 90 * DAY]) for (const claims of agents) {
      const token = await pass(a, claims, { seconds, ago: 0 });
      const { id } = (await listed(mia)).find((c) => c.name === "Other")!;
      for (const [path, method] of [["connections", "GET"], [`connections/${id}`, "DELETE"], [`connections/${id}`, "GET"], [`connections/${id}`, "POST"], ["connections", "DELETE"], ["connections/", "GET"]]) {
        const response = await ask(token, path!, { method });
        expect(response.status, `${method} ${path} as ${JSON.stringify(claims)}`).toBe(403);
        expect(await response.text()).not.toContain(id);
      }
      // Nor by the way that is for whoever holds the secret.
      for (const sub of [`connection:${id}`, "user:mia"]) expect((await ask(token, "cut-off", { method: "POST", body: JSON.stringify({ sub }) })).status).toBe(403);
      const socket = await open(token);
      await until(() => socket.heard.length > 0);
      expect(socket.heard[0].connections).toBe(false);
      expect(JSON.stringify(socket.heard)).not.toContain(id);
    }
    const tools = (await (await mcp(victim)).json() as any).result.tools.map((t: any) => t.name);
    expect(tools.length).toBeGreaterThan(5);
    expect(tools.filter((name: string) => /connect|cut|pass/.test(name))).toEqual([]);
    expect(await status(victim)).toBe(200);
  });

  it("a pass that is limited is no way to them: a guest's link, a few documents, or only to read or change", async () => {
    const a = space(), mia = await pass(a, {});
    await ask(await pass(a, claude("mia")));
    const [{ id }] = await listed(mia) as [Connection];
    for (const limits of [{ doc: "plan" }, { grant: { plan: "manage" } }, { grant: {} }, { max: "edit" }, { max: "view" }]) {
      const token = await pass(a, limits);
      expect([(await ask(token, "connections")).status, (await end(token, id)).status], JSON.stringify(limits)).toEqual([403, 403]);
    }
    expect((await listed(mia)).length).toBe(1);
  });

  it("nobody sees or ends somebody else's, by any way of asking, or one in another space", async () => {
    const [a, b] = [space(), space()], token = await pass(a, claude("mia"));
    await ask(token);
    const [{ id }] = await listed(await pass(a, {})) as [Connection];
    for (const sub of ["leo", "mi", "mia2", "user:mia", "connection:mia", "*", "%"]) {
      const theirs = await pass(a, { sub });
      expect(await listed(theirs), sub).toEqual([]);
      for (const path of [id, `mia%2F${id}`, `..%2Fmia%2F${id}`, `${id}%00`, "%2F", "*", "__proto__"]) expect((await end(theirs, path)).status, `${sub} ${path}`).toBe(404);
      expect(await listed(await pass(a, { sub }))).toEqual([]);
    }
    const elsewhere = await pass(b, {});
    expect([await listed(elsewhere), (await end(elsewhere, id)).status]).toEqual([[], 404]);
    await expect(inSpace(b).endConnection(id)).rejects.toMatchObject({ status: 404 });
    for (const path of ["connections", `connections/${id}`]) expect((await SELF.fetch(`${base}/v1/${path}`, { method: path === "connections" ? "GET" : "DELETE" })).status).toBe(401);
    expect(await status(token)).toBe(200);
  });

  it("only the system cuts off by name, and a connection isn't a name there", async () => {
    const a = space(), token = await pass(a, claude("mia"));
    await ask(token);
    const [{ id }] = await listed(await pass(a, {})) as [Connection], system = await pass(a, { sub: "host", kind: "system" }, { seconds: 60 });
    expect((await ask(system, "cut-off", { method: "POST", body: JSON.stringify({ sub: `connection:${id}` }) })).status).toBe(400);
    expect(await status(token)).toBe(200);
  });

  it("a name can't say more than a name", async () => {
    const a = space();
    await ask(await pass(a, claude("mia", { name: "Claude\n\n<b>ends all</b>\u0000" + "x".repeat(200) })));
    const [{ name }] = await listed(await pass(a, {})) as [Connection];
    expect(name!.length).toBeLessThanOrEqual(60);
    expect(name).not.toMatch(/[\n<>\u0000]/);
  });
});

describe("the groups of an agent's person", () => {
  /** Whether an agent with that pass gets to a document for each of two groups. */
  const setUp = async () => {
    const a = space(), host = inSpace(a);
    for (const g of ["board", "team"]) await host.create({ name: g, type: "html", title: g, access: { members: { [`group:${g}`]: "edit" } } });
    return { a, sees: async (token: string) => ((await (await ask(token)).json()) as any).documents.map((d: any) => d.name).sort() };
  };

  it("are the ones it was given, until a later pass of that person says fewer. It gets none that weren't in its own", async () => {
    const { a, sees } = await setUp(), both = ["board", "team"];
    const its = await pass(a, claude("mia", { groups: both }), { ago: 60_000 }), less = await pass(a, claude("mia", { groups: ["team"] }), { ago: 60_000 }), leos = await pass(a, claude("leo", { groups: both }), { ago: 60_000 });
    await ask(await pass(a, { groups: [] }, { ago: 90_000 })); // from before it got its pass
    expect(await sees(its)).toEqual(both);
    await ask(await pass(a, {})); // says nothing of groups
    await ask(await pass(a, { groups: both }, { ago: 50_000 }));
    expect([await sees(its), await sees(less)]).toEqual([both, ["team"]]);
    await ask(await pass(a, { groups: ["team"] }, { ago: 10_000 }));
    await ask(await pass(a, { groups: both }, { ago: 20_000 })); // an older one of hers, that is still good
    await ask(await pass(a, claude("mia", { groups: both }), { ago: 0 })); // what an agent's pass says counts for nobody else
    // What this server remembers for ten seconds is asked anew when something connects.
    for (const token of [its, leos]) await open(token);
    expect([await sees(its), await sees(leos)]).toEqual([["team"], both]);
    await ask(await pass(a, { groups: [] }, { ago: 1000 }));
    await open(its);
    expect(await sees(its)).toEqual([]);
    expect(await status(its)).toBe(200); // it is still connected
  });

  it("the client says so when somebody is in none, and nothing when it isn't told", async () => {
    const host = inSpace(space()), claims = async (user: object) => (await openPass(secret, await host.passFor({ id: "mia", ...user }))).groups;
    expect([await claims({ groups: [] }), await claims({ groups: ["a"] }), await claims({})]).toEqual([[], ["a"], undefined]);
  });

  it("an open connection of such an agent comes again within the hour, and others are left alone", async () => {
    const { a } = await setUp(), left = async (claims: object) => { const s = await open(await pass(a, claims)); await until(() => s.heard.length > 0); return s.heard[0].left; };
    expect(await left(claude("mia", { groups: ["team"] }))).toBeLessThanOrEqual(3600_000);
    expect(await left(claude("mia"))).toBeGreaterThan(80 * DAY * 1000);
  });
});
