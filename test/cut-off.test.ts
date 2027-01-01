// Cutting somebody off ends what they have in every space, and nothing of anybody else's.
import { env, SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import { Artifacts } from "../src/client";
import { EVERYWHERE, signPass } from "../src/pass";
import { callerFor, fresh, inside, until } from "./helpers";

const base = "http://localhost:8799", secret = env.ARTIFACTS_SECRET;
const spaces = (...names: string[]) => { const { name } = fresh("cut"); return names.map((n) => `${name}-${n}`); };
const inSpace = (space: string) => new Artifacts({ url: base, secret, space, fetch: (request) => SELF.fetch(request) });
/** From five seconds ago, unless it says otherwise. */
const pass = (space: string, claims: object, ago = 5000) => signPass(secret, { space, sub: "mia", kind: "person", ...claims } as any, 600, Date.now() - ago);
const agentOf = (id: string) => ({ sub: "claude", kind: "agent", for: { id } });
const ask = (token: string, path = "/v1/documents", init: RequestInit = {}) => SELF.fetch(base + path, { ...init, headers: { authorization: `Bearer ${token}` } });
const status = async (token: string) => (await ask(token)).status;
const open = async (token: string, doc?: string) => {
  const response = await SELF.fetch(`${base}/live${doc ? `?doc=${doc}` : ""}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `artifacts, ${token}` } });
  const here = { status: response.status, code: 0 }, socket = response.webSocket;
  socket?.addEventListener("close", (e) => { here.code = e.code; });
  socket?.accept();
  return here;
};
const everywhere = () => env.ARTIFACT_INDEX.getByName(EVERYWHERE) as any;

it("ends passes, agents and open connections in every space, whichever it is done from, and in one that is new later", async () => {
  const [a, b, later] = spaces("a", "b", "later") as [string, string, string];
  // Made past the routes, as on a server from before it kept a list of its spaces.
  for (const space of [a, b]) await (env.ARTIFACTS.getByName(`${space}/plan`) as any).create(callerFor({ space, sub: "mia" }), "plan", "html", "Plan");
  const hers = await Promise.all([a, b].flatMap((space) => [pass(space, {}), pass(space, agentOf("mia"))])), others = await Promise.all([a, b].flatMap((space) => [pass(space, { sub: "leo" }), pass(space, agentOf("leo"))]));
  const sockets = await Promise.all(hers.flatMap((token) => [open(token), open(token, "plan")])), leos = await open(others[2]!, "plan");
  expect(await Promise.all([...hers, ...others].map(status))).toEqual(Array(8).fill(200));

  await inSpace(a).cutOff({ user: "mia" });
  expect(await Promise.all(hers.map(status))).toEqual([401, 401, 401, 401]);
  expect([await status(await pass(later, {})), await status(await pass(later, agentOf("mia")))]).toEqual([401, 401]);
  await until(() => sockets.every((s) => s.code === 4403));
  expect([...await Promise.all(others.map(status)), leos.code]).toEqual([200, 200, 200, 200, 0]);
  expect(await status(await pass(b, {}, -1000))).toBe(200); // made afterwards
});

it("an agent, whoever it works for", async () => {
  const [a, b] = spaces("a", "b") as [string, string], sub = `${a}-bot`;
  const its = await Promise.all([pass(a, { sub, kind: "agent" }), pass(b, { sub, kind: "agent", for: { id: "kim" } })]), kims = await pass(b, { sub: "kim" });
  expect(await Promise.all(its.map(status))).toEqual([200, 200]);
  await inSpace(a).cutOff({ agent: sub });
  expect(await Promise.all([...its, kims].map(status))).toEqual([401, 401, 200]);
});

it("a system that is only good for one space ends nothing in another, and a pass for all spaces is good for nothing else", async () => {
  const [a, b] = spaces("a", "b") as [string, string], sub = `${a}-ann`, post = (sub: string) => ({ method: "POST", body: JSON.stringify({ sub }) });
  const [inA, inB] = await Promise.all([pass(a, { sub }), pass(b, { sub })]);
  expect((await ask(await pass(a, { sub: "host", kind: "system" }), "/v1/cut-off", post(`user:${sub}`))).status).toBe(200);
  expect([await status(inA), await status(inB)]).toEqual([401, 200]);
  for (const kind of ["person", "agent"]) expect((await ask(await pass(EVERYWHERE, { sub, kind }), "/v1/cut-off", post(`user:${sub}`))).status, kind).toBe(401);
  expect(await status(inB)).toBe(200);
  const all = await pass(EVERYWHERE, { sub: "system", kind: "system" });
  for (const path of ["/v1/documents", "/v1/types", "/v1/folders"]) expect((await ask(all, path)).status, path).toBe(401);
  expect((await ask(all, "/v1/tools/artifact_list", { method: "POST", body: "{}" })).status).toBe(401);
  expect((await open(all)).status).toBe(401);
  expect((await ask(all, "/v1/cut-off", post("group:x"))).status).toBe(400);
});

it("a connection made while a server elsewhere doesn't know it yet: refused, and nothing stays open", async () => {
  const [a] = spaces("a") as [string], sub = `${a}-ann`, token = await pass(a, { sub });
  expect(await status(token)).toBe(200); // remembered here for some seconds
  await everywhere().cutOff(EVERYWHERE, `user:${sub}`); // past this server, which so hears nothing of it
  expect(await status(token)).toBe(200);
  expect((await open(token)).status).toBe(401);
  const index = env.ARTIFACT_INDEX.getByName(a);
  let left = 1;
  for (let i = 0; i < 50 && left; i++) { left = await inside(index, (_o, state) => state.getWebSockets().filter((s) => s.readyState === WebSocket.OPEN).length); await new Promise((r) => setTimeout(r, 10)); }
  expect(left).toBe(0);
  expect(await status(token)).toBe(401);
});

it("whoever came back with a new pass stays, however late the old one's end gets there", async () => {
  const [a] = spaces("a") as [string], sub = `${a}-ann`, before = Date.now() - 3000;
  await inSpace(a).create({ name: "plan", type: "html", title: "Plan", access: { everyone: "view" } });
  const [old, now] = [await open(await pass(a, { sub }), "plan"), await open(await pass(a, { sub }, 0), "plan")];
  await everywhere().cutOff(EVERYWHERE, `user:${sub}`, before);
  await until(() => old.code === 4403);
  expect(now).toEqual({ status: 101, code: 0 });
});

it("an agent that is waiting for changes hears that it is over, and nothing that came after", async () => {
  const [a] = spaces("a") as [string], sub = `${a}-ann`;
  await inSpace(a).create({ name: "plan", type: "html", title: "Plan", content: "<article><h1>Plan</h1><p>One.</p></article>", access: { everyone: "edit" } });
  const waiting = ask(await pass(a, { sub }), "/v1/tools/artifact_wait", { method: "POST", body: JSON.stringify({ artifact: "plan", seconds: 20 }) }).then((r) => r.json());
  await new Promise((r) => setTimeout(r, 200));
  await inSpace(a).cutOff({ user: sub });
  expect(await waiting).toMatchObject({ ok: false, code: "not_allowed", text: "Your access has ended." });
});

it("reaches every space, however many there are", async () => {
  const [last] = spaces("zzz") as [string], sub = `${last}-ann`;
  const here = await open(await pass(last, { sub })), index = everywhere();
  const many = Array.from({ length: 230 }, (_, i) => `cut-${String(i).padStart(3, "0")}`);
  await inside(index, (_o, state) => { for (const name of many) state.storage.kv.put(`space:${name}`, true); });
  await inSpace(last).cutOff({ user: sub });
  for (let i = 0; i < 3; i++) await inside(index, (o) => o.alarm());
  await until(() => here.code === 4403);
  expect(await inside(index, (_o, state) => state.storage.sql.exec("SELECT * FROM hang_ups").toArray())).toEqual([]);
  expect(await env.ARTIFACT_INDEX.getByName(many.at(-1)!).cutOffs([`user:${sub}`])).toEqual([expect.any(Number)]);
});
