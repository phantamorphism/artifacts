// How much one person or one agent may ask for: that ordinary work stays far below it, that whoever goes over it hears how
// long to wait, and the ways there could be of being counted as somebody else, or not at all.
import { env, SELF } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { Artifacts, ArtifactsError } from "../src/client";
import { callerOf } from "../src/access";
import { countedAs, Counter } from "../src/limits";
import { Budget } from "../src/live";
import { signPass } from "../src/pass";
import { serveArtifacts } from "../src/serve";
import { callerFor, connectTo, fresh, person, until } from "./helpers";

const base = "http://localhost:8799", secret = env.ARTIFACTS_SECRET, DAY = 24 * 3600;
const space = () => fresh("limits").name;
const pass = (space: string, claims: object = {}, seconds = 3600) => signPass(secret, { space, sub: "mia", kind: "person", ...claims } as any, seconds, Date.now() - 1000);
const claude = (more = {}) => ({ sub: "claude-code", name: "Claude", kind: "agent", for: { id: "mia" }, ...more });
/** A server where so much is allowed. */
const server = (calls = "5", documents = "off") => { const served = serveArtifacts(); return (request: Request) => served.fetch(request, { ...env, ARTIFACTS_CALLS_A_MINUTE: calls, ARTIFACTS_DOCUMENTS_AN_HOUR: documents }); };
type Server = ReturnType<typeof server>;
const ask = (to: Server, token: string, path = "documents", init: RequestInit = {}) => to(new Request(`${base}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers as object } }));
const tool = (to: Server, token: string, name: string, input: object, headers = {}) => ask(to, token, `tools/${name}`, { method: "POST", body: JSON.stringify(input), headers });
const mcp = (to: Server, token: string, body: unknown, headers = {}) => to(new Request(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) }));
const call = (name: string, args = {}, id = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const many = async (n: number, one: (i: number) => Promise<Response>) => { const all: number[] = []; for (let i = 0; i < n; i++) all.push((await one(i)).status); return all; };
const connect = async (to: Server, token: string, doc?: string) => {
  const response = await to(new Request(`${base}/live${doc ? `?doc=${doc}` : ""}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `artifacts, ${token}` } })), socket = response.webSocket!;
  const here = { code: 0, heard: [] as any[], protocol: response.headers.get("sec-websocket-protocol") };
  socket.addEventListener("close", (e) => { here.code = e.code; });
  socket.addEventListener("message", (e) => { here.heard.push(JSON.parse(e.data as string)); });
  socket.accept();
  await until(() => here.heard.length > 0);
  return here;
};

describe("what is counted", () => {
  it("comes back bit by bit, and never more than there was", () => {
    const counter = new Counter(), rate = { most: 60, ms: 60_000 };
    for (let i = 0; i < 60; i++) expect(counter.take("a", rate, 1, 1000)).toBe(0);
    expect(counter.take("a", rate, 1, 1000)).toBe(1000);
    expect(counter.take("a", rate, 1, 1500)).toBe(500);
    expect(counter.take("a", rate, 1, 2000)).toBe(0);
    expect(counter.take("a", rate, 1, 2000)).toBe(1000);
    expect(counter.take("a", rate, 1, 0)).toBe(1000); // a clock that goes back gives nothing
    expect(counter.take("a", rate, 60, 1e9)).toBe(0);
    expect(counter.take("a", rate, 1, 1e9)).toBe(1000);
    expect(counter.take("b", rate, 1000, 0)).toBe(0); // more than there can be takes all there is
    expect(counter.take("b", rate, 1, 0)).toBe(1000);
  });
  it("a crowd doesn't make it forget who has used up what, and it doesn't grow with everybody who was ever here", () => {
    const counter = new Counter(), rate = { most: 5, ms: 60_000 };
    counter.take("a", rate, 5, 0);
    for (let i = 0; i < 20_000; i++) counter.take(`x${i}`, rate, 1, i);
    expect(counter.take("a", rate, 5, 30_000)).toBeGreaterThan(0);
    for (let i = 0; i < 50_000; i++) counter.take(`y${i}`, rate, 1, 1e6 + i * 5);
    expect(counter.size).toBeLessThan(10_000);
  });
  it("goes by what the pass proves and by nothing else", () => {
    const as = (claims: object, session = "", connection: string | null = null) => countedAs(callerOf({ space: "a", sub: "mia", kind: "person", iat: 0, exp: 9e9, ...claims }, session, connection));
    expect(as(claude(), "one")).toBe(as(claude({ name: "Another" }), "two"));
    expect(as({ name: "Mia", groups: ["x"] }, "one")).toBe(as({ max: "view" }));
    const all = [as({}), as({ sub: "leo" }), as({ space: "b" }), as({ doc: "plan" }), as({ doc: "other" }), as({ grant: { plan: "view" } }), as(claude()), as(claude({ for: { id: "leo" } })), as(claude({ for: undefined })), as(claude({ sub: "codex" })), as(claude(), "", "c1"), as(claude(), "", "c2"),
      as({ sub: "x|mia" }), as({ sub: "agent" })];
    expect(new Set(all).size).toBe(all.length);
    expect(as({ kind: "system" })).toBeNull();
  });
});

describe("too many calls", () => {
  it("are refused with how long to wait, and everybody else goes on", async () => {
    const a = space(), to = server(), [mia, leo, hers] = await Promise.all([pass(a), pass(a, { sub: "leo" }), pass(a, claude())]) as [string, string, string];
    expect(await many(6, () => ask(to, mia))).toEqual([200, 200, 200, 200, 200, 429]);
    const no = await ask(to, mia), said = await no.json() as any;
    expect(no.headers.get("retry-after")).toBe(String(said.wait));
    expect(said).toEqual({ ok: false, code: "too_many", text: `That was too much in a short time, so nothing was done. Try again in ${said.wait} seconds.`, note: null, wait: expect.any(Number) });
    expect(said.wait).toBeGreaterThanOrEqual(5); expect(said.wait).toBeLessThanOrEqual(13);
    expect([(await ask(to, leo)).status, (await ask(to, hers)).status, (await ask(to, await pass(space()))).status]).toEqual([200, 200, 200]);
  });
  it("nothing is done by a call that is refused, and after the wait it goes through", async () => {
    const a = space(), to = server("60"), host = new Artifacts({ url: base, secret, space: a, fetch: to });
    await host.create({ name: "plan", type: "html", title: "Plan", content: "<article><h1>Plan</h1><p>One.</p></article>", access: { everyone: "edit" } });
    const token = await pass(a, claude()), edit = () => tool(to, token, "artifact_edit", { artifact: "plan", old_string: "One.", new_string: "Two." });
    await tool(to, token, "artifact_read", { artifact: "plan" });
    await Promise.all(Array.from({ length: 62 }, () => ask(to, token, "folders")));
    const no = await edit();
    expect(no.status).toBe(429);
    expect((await host.content("plan"))!.markup).toContain("One.");
    await new Promise((r) => setTimeout(r, 1100)); // one comes back each second
    expect((await edit()).status).toBe(200);
  });
  it("an agent over MCP reads the refusal as the answer to its call", async () => {
    const a = space(), to = server("4"), token = await pass(a, claude(), 90 * DAY);
    const first = await mcp(to, token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
    expect(first.status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await (await mcp(to, token, call("artifact_list"))).json() as any).result.isError).toBe(false);
    const no = await mcp(to, token, call("artifact_list", {}, 7)), { id, result } = await no.json() as any;
    expect([no.status, id, result.isError]).toEqual([200, 7, true]);
    expect(result.content).toEqual([{ type: "text", text: expect.stringMatching(/^Too many calls in a short time, so this one did nothing\. 4 a minute are allowed\. Wait \d+ seconds, then go on\. If you keep making the same call, stop and tell whoever you work for\.$/) }]);
    // What isn't the call of a tool has no model to read it, so the program gets what programs look for.
    const list = await mcp(to, token, { jsonrpc: "2.0", id: 8, method: "tools/list" });
    expect([list.status, Number(list.headers.get("retry-after")) >= 5, (await list.json() as any)]).toEqual([429, true, { jsonrpc: "2.0", id: 8, error: { code: -32000, message: expect.stringContaining("Too many calls") } }]);
  });
  it("the client hands it on, to a model as an answer and to a program as an error", async () => {
    const to = server("2"), host = new Artifacts({ url: base, secret, space: space(), fetch: to }), agent = host.as({ agent: "writer", for: { id: "mia" } });
    for (let i = 0; i < 2; i++) await agent.list();
    expect(await agent.call("artifact_list", {})).toMatchObject({ ok: false, code: "too_many", text: expect.stringContaining("Wait "), wait: expect.any(Number) });
    const error = await agent.list().catch((e) => e);
    expect(error).toBeInstanceOf(ArtifactsError);
    expect(error).toMatchObject({ status: 429, code: "too_many", wait: expect.any(Number) });
  });
  it("a viewer that connects too often is told so and when to come back", async () => {
    const a = space(), to = server("2"), token = await pass(a);
    for (let i = 0; i < 2; i++) expect((await connect(to, token)).heard[0].t).toBe("list");
    for (const doc of [undefined, "plan"]) {
      const no = await connect(to, token, doc);
      await until(() => no.code !== 0);
      expect(no).toEqual({ code: 4429, protocol: "artifacts", heard: [{ t: "bye", code: 4429, reason: expect.stringContaining("Try again in"), wait: expect.any(Number) }] });
    }
  });
});

describe("getting past it", () => {
  it("not with another session, another pass that says the same, or another way in", async () => {
    const a = space(), to = server("6"), token = await pass(a, claude());
    const again = await pass(a, claude({ name: "Somebody else", max: "view" }), 1800);
    expect((await ask(to, token, "documents", { headers: { "x-agent-session": "one" } })).status).toBe(200);
    expect((await ask(to, again, "documents", { headers: { "x-agent-session": "two" } })).status).toBe(200);
    expect((await mcp(to, token, call("artifact_list"), { "mcp-session-id": "three" })).status).toBe(200);
    expect((await tool(to, token, "artifact_list", {})).status).toBe(200);
    expect((await connect(to, token)).heard[0].t).toBe("list");
    expect((await ask(to, token, "nowhere")).status).toBe(404); // an address that isn't there counts too
    for (const no of [ask(to, token), ask(to, again), ask(to, token, "documents", { headers: { "x-agent-session": "four" } }), tool(to, token, "artifact_list", {}), tool(to, token, "no_such_tool", {}), ask(to, token, "folders"), ask(to, token, "connections"), ask(to, token, "documents/plan", { method: "DELETE" }), ask(to, token, "chat", { method: "POST", body: "{}" })]) expect((await no).status).toBe(429);
  });
  it("not with many calls in one message", async () => {
    const a = space(), to = server("3"), token = await pass(a, claude());
    const all = await (await mcp(to, token, Array.from({ length: 10 }, (_, i) => call("artifact_list", {}, i)))).json() as any[];
    expect(all.map((r) => r.result.isError).sort()).toEqual([false, false, false, ...Array(7).fill(true)]);
    const leo = await pass(a, claude({ for: { id: "leo" } })), lists = (n: number) => Array.from({ length: n }, (_, id) => ({ jsonrpc: "2.0", id, method: "tools/list" }));
    expect((await mcp(to, leo, lists(2))).status).toBe(200);
    expect((await mcp(to, leo, lists(2))).status).toBe(429);
  });
  it("not with many at the same moment", async () => {
    const to = server("10"), token = await pass(space(), claude(), 90 * DAY);
    const all = await Promise.all(Array.from({ length: 50 }, () => ask(to, token)));
    expect(all.filter((r) => r.status === 200).length).toBe(10);
  });
  it("not by having the server made anew for each request", async () => {
    const token = await pass(space());
    expect(await many(4, () => ask(server("3"), token))).toEqual([200, 200, 200, 429]);
  });
  it("a guest's link uses up nothing of the person it was made for", async () => {
    const a = space(), to = server("3"), guest = await pass(a, { doc: "plan", max: "view" });
    expect((await many(4, () => ask(to, guest))).at(-1)).toBe(429);
    expect((await ask(to, await pass(a))).status).toBe(200);
  });
  it("a pass that doesn't count gets its own refusal, and uses up nothing of whoever it names", async () => {
    const a = space(), to = server("3"), token = await pass(a), forged = `${token.slice(0, -6)}AAAAAA`;
    expect(new Set(await many(10, () => ask(to, forged)))).toEqual(new Set([401]));
    expect((await ask(to, token)).status).toBe(200);
  });
  it("what every chat asks before each step isn't counted, and gives nothing that differs from one to the next", async () => {
    const to = server("2"), token = await pass(space());
    expect(new Set(await many(20, (i) => ask(to, token, i % 2 ? "types" : "tools")))).toEqual(new Set([200]));
    expect(await many(3, () => ask(to, token))).toEqual([200, 200, 429]);
  });
});

describe("new documents", () => {
  const make = (to: Server, token: string, name: string, headers = {}) => tool(to, token, "artifact_create", { artifact: name, type: "html", title: "T" }, headers);
  it("are counted by themselves, drafts among them, over every way in", async () => {
    const a = space(), to = server("off", "4"), token = await pass(a, claude());
    expect((await make(to, token, "one")).status).toBe(200);
    expect((await ask(to, token, "documents", { method: "POST", body: JSON.stringify({ name: "two", type: "html", title: "T" }) })).status).toBe(201);
    expect((await (await mcp(to, token, call("artifact_create", { artifact: "three", type: "html", title: "T" }))).json() as any).result.isError).toBe(false);
    expect((await tool(to, token, "artifact_fork", { artifact: "one", draft: "shorter" })).status).toBe(200);
    for (const no of [await make(to, token, "four"), await ask(to, token, "documents", { method: "POST", body: JSON.stringify({ name: "four", type: "html", title: "T" }) }), await tool(to, token, "artifact_fork", { artifact: "one", draft: "longer" })]) {
      expect([no.status, Number(no.headers.get("retry-after"))]).toEqual([429, 900]);
      expect((await no.json() as any).text).toBe("Too many new documents and drafts, so nothing was made. 4 an hour are allowed. The next one can be made in 15 minutes. If nobody asked you for this many, stop and tell whoever you work for.");
    }
    expect((await (await ask(to, token)).json() as any).documents.map((d: any) => d.name).sort()).toEqual(["one", "three", "two"]);
    expect((await tool(to, token, "artifact_read", { artifact: "one" })).status).toBe(200);
    expect((await make(to, await pass(a), "hers")).status).toBe(200); // the person goes on
  });
  it("only what was made counts, not what was refused or sent twice", async () => {
    const to = server("off", "2"), token = await pass(space(), claude()), once = { "idempotency-key": "c1" };
    expect((await make(to, token, "one", once)).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await (await make(to, token, "one", once)).json() as any).code).toBe("replayed");
    for (let i = 0; i < 5; i++) expect((await make(to, token, "one")).status).toBe(409);
    for (let i = 0; i < 5; i++) expect((await tool(to, token, "artifact_fork", { artifact: "missing", draft: "x" })).status).toBe(404);
    expect([(await make(to, token, "two")).status, (await make(to, token, "three")).status]).toEqual([200, 429]);
  });
});

describe("whoever runs the server", () => {
  it("can lift the limits, change them, and isn't held to them", async () => {
    const a = space(), token = await pass(a);
    expect(new Set(await many(30, () => ask(server("off"), token)))).toEqual(new Set([200]));
    expect(await many(3, () => ask(server(" 2 "), token))).toEqual([200, 200, 429]);
    const to = server("2", "1"), host = new Artifacts({ url: base, secret, space: a, fetch: to });
    for (let i = 0; i < 8; i++) await host.create({ name: `d${i}`, type: "html", title: "T" });
    expect((await host.list()).length).toBe(8);
  });
  it("a slip of the hand lifts nothing and stops nobody", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const slip of ["0", "-1", "1e3", "many", "10 000"]) {
      const to = server(slip), token = await pass(space());
      expect((await ask(to, token)).status).toBe(200);
      const all = await Promise.all(Array.from({ length: 640 }, () => ask(to, token, "nowhere")));
      expect(all.filter((r) => r.status === 404).length).toBeLessThan(630);
      expect(all.at(-1)!.status).toBe(429);
    }
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

describe("ordinary work doesn't run into it", () => {
  it("an agent that makes a long document in small steps, as fast as it can", async () => {
    const a = space(), host = new Artifacts({ url: base, secret, space: a, fetch: (r) => SELF.fetch(r) }), agent = host.as({ agent: "writer", for: { id: "mia" } });
    await agent.create({ name: "long", type: "sheet", title: "Long" });
    await agent.call("artifact_sheet_edit", { artifact: "long", columns: [{ title: "N" }] });
    for (let i = 0; i < 400; i++) { const r = await agent.call("artifact_sheet_edit", { artifact: "long", rows: [{ values: [i] }] }); expect(r.ok, r.text).toBe(true); }
  });
  it("somebody who types without a break, in two windows", async () => {
    const doc = fresh("typing");
    await doc.create("html", "T", "<article><h1>T</h1><p>One.</p></article>");
    const id = await doc.id("One."), done: any[] = [];
    const windows = await Promise.all([0, 1].map(async () => { const socket = (await connectTo(doc.stub, person("mia"))).webSocket!; socket.addEventListener("message", (e) => { const m = JSON.parse(e.data as string); if (m.t === "done") done.push(m); }); socket.accept(); return socket; }));
    for (let i = 0; i < 60; i++) { windows[i % 2]!.send(JSON.stringify({ t: "edit", id, value: `One.${i}`, command: `k${i}` })); await new Promise((r) => setTimeout(r, 25)); }
    await until(() => done.length === 60);
    expect(done.filter((m) => !m.ok && /too many/.test(m.text))).toEqual([]);
  });
});

describe("live connections", () => {
  it("many of them by one person come to no more than five, and others have their own", () => {
    const budget = new Budget(), mia = callerFor({ sub: "mia" }), sent = (caller: typeof mia, sockets: number) => { let n = 0; for (let s = 0; s < sockets; s++) { const { 0: socket } = new WebSocketPair(); for (let i = 0; i < 100; i++) if (budget.allow(socket, caller)) n++; } return n; };
    expect(sent(mia, 1)).toBeLessThan(45);
    expect(sent(mia, 50)).toBeLessThan(220);
    expect(sent(callerFor({ sub: "leo" }), 3)).toBeGreaterThanOrEqual(120);
  });
  it("don't make drafts without end", async () => {
    const doc = fresh("drafts");
    await doc.create("html", "T");
    const done: any[] = [], sockets = await Promise.all([0, 1].map(async () => { const s = (await connectTo(doc.stub, person("mia"))).webSocket!; s.addEventListener("message", (e) => { const m = JSON.parse(e.data as string); if (m.t === "done") done.push(m); }); s.accept(); return s; }));
    for (let i = 0; i < 70; i++) sockets[i % 2]!.send(JSON.stringify({ t: "fork", draft: `d${i}`, command: `f${i}` }));
    await until(() => done.length === 70);
    expect(done.filter((m) => m.ok).length).toBe(60);
    expect(done.find((m) => !m.ok).text).toContain("very many drafts");
  });
});
