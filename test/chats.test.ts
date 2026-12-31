// The chat component in the viewer: who gets in, what an agent may do there for somebody, and what stays apart. What the
// component does by itself is tested in its own repository.
import { env, SELF } from "cloudflare:test";
import { Artifacts } from "artifacts/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signPass } from "../src/pass";
import { serveArtifacts } from "../src/worker";
import { inside } from "./helpers";
import { turn } from "./model.mjs";

const base = "http://localhost:8799";
let spaces = 0;
const place = () => { const space = `chats-${spaces++}`; return { space, artifacts: new Artifacts({ url: base, secret: env.ARTIFACTS_SECRET, space, fetch: (r) => SELF.fetch(r) }) }; };
const passOf = (claims: object, seconds = 600, now = Date.now() - 2000) => signPass(env.ARTIFACTS_SECRET, { sub: "mia", name: "Mia", kind: "person", ...claims } as any, seconds, now);
const me = async (claims: object, seconds?: number) => (await SELF.fetch(`${base}/chat/me`, { headers: { authorization: `Bearer ${await passOf(claims, seconds)}` } })).status;
const chats = () => (env as any).CHATS as DurableObjectNamespace;

/** A page's connection to a chat, with everything it has heard. */
async function connect(pass: string, chat = "/main") {
  const response = await SELF.fetch(`${base}/chat/live${chat}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `chat, pass.${pass}` } });
  if (!response.webSocket) return { status: response.status } as never;
  const socket = response.webSocket, heard: any[] = [], page = { status: 101, heard, closed: 0, before: 0, messages: [] as any[], say: (m: object) => socket.send(JSON.stringify(m)),
    ask(text: string) { page.before = page.messages.length; page.say({ t: "send", id: crypto.randomUUID(), text, files: [], context: null }); },
    /** The answer to what was asked last, when it's there. */
    answer: (state = "done") => vi.waitFor(() => { const m = page.messages.slice(page.before).find((m) => m.from.kind === "agent"); expect([m?.state, m?.error]).toEqual([state, m?.error]); return m; }, 4000) };
  socket.accept();
  socket.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data as string);
    heard.push(m);
    if (m.t === "open") page.messages = m.messages;
    if (m.t === "message") { const at = page.messages.findIndex((x) => x.id === m.message.id); if (at < 0) page.messages.push(m.message); else page.messages[at] = m.message; }
  });
  socket.addEventListener("close", ({ code }) => { page.closed = code; });
  await vi.waitFor(() => expect(heard.length).toBeGreaterThan(0));
  return page;
}
/** Gives a chat a key, and Claude the answers that are written down here. */
async function scripted(desk: string, answers: (string | (() => Promise<string>))[], chat = "main") {
  const sent: any[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input: any, init: any) => {
    sent.push(JSON.parse(init.body));
    const next = answers.shift() ?? turn([{ text: "Nothing more." }]);
    return new Response(typeof next === "function" ? await next() : next, { headers: { "content-type": "text/event-stream" } });
  });
  await inside(chats().getByName(`${desk}/${chat}`), (object) => { object.env = { ...object.env, ANTHROPIC_API_KEY: "a-key" }; object.known = null; });
  return sent;
}
afterEach(() => { vi.restoreAllMocks(); });

describe("who gets the chat", () => {
  it("people who may change something, with a pass that counts, and nobody else", async () => {
    expect(await me({})).toBe(200);
    for (const no of [{ kind: "agent" }, { kind: "system" }, { max: "view" }, { grant: { plan: "view" } }]) expect(await me(no), JSON.stringify(no)).toBe(401);
    expect(await me({}, 1)).toBe(401); // it has run out
    expect((await SELF.fetch(`${base}/chat/me`)).status).toBe(401);
    for (const at of ["", "/main"]) expect((await connect("not.a.pass", at)).status).toBe(401);
  });
  it("the viewer says where it is and may load it, and without it nothing changes", async () => {
    const page = async (server: ReturnType<typeof serveArtifacts>) => { const r = await server.fetch(new Request(`${base}/docs/view`), env as any); return [r.headers.get("content-security-policy"), await r.text()] as [string, string]; };
    const [policy, html] = await page(serveArtifacts({ path: "/docs", chats: "/chat" })), [before, plain] = await page(serveArtifacts({ path: "/docs" }));
    expect(html).toContain('<html data-chats="/chat" lang="en" data-base="/docs"');
    expect(policy).toContain(`script-src ${base}/docs/viewer.js ${base}/chat/chat.js;`);
    expect(policy).toContain(`${base}/chat/ ws://localhost:8799/chat/;`);
    expect(before + plain.slice(0, 300)).not.toMatch(/\/chat|blob:|data-chats/);
    expect(() => serveArtifacts({ chats: 'x" onload="y' })).toThrow("chats must be a path");
  });
});

describe("what an agent may do in it", () => {
  it("what the person may, with every limit of their pass, and never share or delete", async () => {
    const { space, artifacts } = place();
    for (const name of ["mine", "other"]) await artifacts.create({ name, type: "html", title: name, access: { members: { "user:mia": "manage", "group:board": "manage" } } });
    const tries = async (claims: { sub?: string; [more: string]: unknown }, desk: string) => {
      const page = await connect(await passOf({ space, ...claims }));
      const sent = await scripted(desk, [turn(["mine", "other"].flatMap((artifact) => [{ tool: "artifact_read", input: { artifact } }, { tool: "artifact_edit", input: { artifact, old_string: `>${artifact}`, new_string: `>x${artifact}` } }, { tool: "artifact_delete", input: { artifact } }])), turn([{ text: "ok" }])]);
      page.ask("Go");
      await page.answer();
      vi.restoreAllMocks();
      for (const name of ["mine", "other"]) if ((await artifacts.changes(name)).at(-1)!.tool === "artifact_edit") await artifacts.restore(name, 1);
      return sent[1].messages.at(-1).content.filter((b: any) => b.type === "tool_result").map((r: any) => !r.is_error);
    };
    expect(await tries({}, `${space}||mia`)).toEqual([true, true, false, true, true, false]);
    expect(await tries({ doc: "mine" }, `${space}|doc:mine|mia`)).toEqual([true, true, false, false, false, false]);
    expect(await tries({ grant: { mine: "edit", other: "view" } }, `${space}|granted|mia`)).toEqual([true, true, false, true, false, false]);
    expect(await tries({ sub: "leo" }, `${space}||leo`)).toEqual([false, false, false, false, false, false]);
    expect(await tries({ sub: "leo", groups: ["board"] }, `${space}||leo`)).toEqual([true, true, false, true, true, false]);
  });
  it("its change is the person's in the history, by whoever answered, and Undo takes it back", async () => {
    const { space, artifacts } = place();
    await artifacts.create({ name: "plan", type: "html", title: "Plan", content: "<article><h1>Plan</h1><p>We start in May.</p></article>", access: { members: { "user:mia": "edit" } } });
    const page = await connect(await passOf({ space }));
    const sent = await scripted(`${space}||mia`, [turn([{ tool: "artifact_read", input: { artifact: "plan" } }]), turn([{ tool: "artifact_edit", input: { artifact: "plan", old_string: "in May", new_string: "in June" } }]), turn([{ text: "June it is." }])]);
    page.ask("Make it June");
    const { parts } = await page.answer();
    expect(parts.map((p: any) => p.title ?? p.text)).toEqual(["Reading plan", "Changing plan", "June it is."]);
    expect((await artifacts.content("plan"))!.markup).toContain("We start in June.");
    expect((await artifacts.changes("plan")).at(-1)).toMatchObject({ kind: "agent", for: "Mia", name: "Claude" });
    const names = sent[0].tools.map((t: any) => t.name);
    expect(["artifact_edit", "ask_person", "chat_start", "artifact_wait", "artifact_image"].map((n) => names.includes(n))).toEqual([true, true, true, false, false]);
    expect((await artifacts.as({ id: "mia" }).call("artifact_undo", { artifact: "plan" })).ok).toBe(true);
    expect((await artifacts.content("plan"))!.markup).toContain("We start in May.");
  });
  it("the page hears of the first document it makes", async () => {
    const { space } = place(), page = await connect(await passOf({ space }));
    await scripted(`${space}||mia`, [turn([{ tool: "artifact_create", input: { artifact: "one", type: "html", title: "One" } }, { tool: "artifact_create", input: { artifact: "two", type: "html", title: "Two" } }]), turn([{ text: "ok" }])]);
    page.ask("Make two");
    await page.answer();
    expect(page.heard.filter((m) => m.t === "host")).toEqual([{ t: "host", name: "open", detail: { document: "one" } }]);
  });
  it("whoever is cut off loses it in the middle of its work, and can't have it answer again", async () => {
    const { space, artifacts } = place();
    await artifacts.create({ name: "plan", type: "html", title: "Plan", access: { members: { "user:mia": "edit" } } });
    const page = await connect(await passOf({ space }));
    const sent = await scripted(`${space}||mia`, [async () => { await artifacts.cutOff({ user: "mia" }); return turn([{ tool: "artifact_read", input: { artifact: "plan" } }]); }, turn([{ text: "Oh." }])]);
    page.ask("Read it");
    await page.answer();
    expect(sent[1].messages.at(-1).content[0]).toMatchObject({ is_error: true, content: expect.stringContaining("Your access has ended.") });
    page.ask("Again");
    expect((await page.answer("failed")).error).toContain("Your access has ended.");
    expect(sent.length).toBe(2);
  });
  it("a chat that the main one starts has the same limits", async () => {
    const { space, artifacts } = place();
    for (const name of ["mine", "other"]) await artifacts.create({ name, type: "html", title: name, access: { members: { "user:mia": "manage" } } });
    const pass = await passOf({ space, doc: "mine" }), desk = `${space}|doc:mine|mia`, page = await connect(pass), list = await connect(pass, "");
    await scripted(desk, [turn([{ tool: "chat_start", input: { name: "Helper", text: "Read both" } }]), turn([{ text: "Started." }])]);
    page.ask("Have both read");
    await page.answer();
    const { chat } = await vi.waitFor(() => { const found = list.heard.find((m) => m.t === "chat" && m.chat.name === "Helper"); expect(found).toBeTruthy(); return found; });
    const helper = await connect(pass, `/${chat.id}`);
    await vi.waitFor(() => expect(helper.messages.at(-1).state).not.toBe("working"));
    const sent = await scripted(desk, [turn(["mine", "other"].map((artifact) => ({ tool: "artifact_read", input: { artifact } }))), turn([{ text: "ok" }])], chat.id);
    helper.ask("Go on");
    await helper.answer();
    expect(sent[1].messages.at(-1).content.filter((b: any) => b.type === "tool_result").map((r: any) => !r.is_error)).toEqual([true, false]);
    expect(sent[0].tools.map((t: any) => t.name)).not.toContain("chat_start");
  });
});

describe("what stays apart", () => {
  it("each person, each space, and a pass for one document have chats of their own", async () => {
    const { space } = place(), page = await connect(await passOf({ space }));
    await scripted(`${space}||mia`, [turn([{ text: "Hello Mia" }])]);
    page.ask("A secret");
    await page.answer();
    const sees = async (claims: object) => JSON.stringify((await connect(await passOf({ space, ...claims }))).messages);
    expect(await sees({})).toContain("A secret"); // she finds it again, also on another machine
    for (const other of [{ sub: "leo" }, { space: `${space}x` }, { doc: "plan" }, { grant: { plan: "edit" } }, { sub: "doc:plan|mia" }]) expect(await sees(other), JSON.stringify(other)).toBe("[]");
  });
  it("a connection ends with its pass, takes nothing more, and a new pass goes on with the same chat", async () => {
    const { space } = place(), pass = await passOf({ space }, 3, Date.now()), page = await connect(pass);
    await vi.waitFor(async () => expect(await SELF.fetch(`${base}/chat/me`, { headers: { authorization: `Bearer ${pass}` } }).then((r) => r.status)).toBe(401), { timeout: 5000, interval: 100 });
    page.ask("Too late");
    await vi.waitFor(() => expect(page.closed).toBe(4401));
    expect((await connect(await passOf({ space }))).messages).toEqual([]);
  });
});
