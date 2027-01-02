// The chat component in the viewer: who gets in, what an agent may do there for somebody, and what stays apart. What the
// component does by itself is tested in its own repository.
import { env, evictDurableObject, SELF } from "cloudflare:test";
import { Artifacts } from "artifacts/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signPass } from "../src/pass";
import { serveArtifacts } from "../src/worker";
import { inside } from "./helpers";
import { limitsIn, payable, priceOf } from "../chats/limits";
import { turn } from "./model.mjs";
import saved from "./saved-chats.json";

const base = "http://localhost:8799";
let spaces = 0;
const place = () => { const space = `chats-${spaces++}`; return { space, artifacts: new Artifacts({ url: base, secret: env.ARTIFACTS_SECRET, space, fetch: (r) => SELF.fetch(r) }) }; };
/** mia, unless it says otherwise. Whoever is cut off in a test is somebody else, because that ends their older passes in every space. */
const passOf = (claims: object, seconds = 600, now = Date.now() - 2000) => signPass(env.ARTIFACTS_SECRET, { sub: "mia", name: "Mia", kind: "person", ...claims } as any, seconds, now);
const me = async (claims: object, seconds?: number) => (await SELF.fetch(`${base}/chat/me`, { headers: { authorization: `Bearer ${await passOf(claims, seconds)}` } })).status;
const chats = () => (env as any).CHATS as DurableObjectNamespace, desks = () => (env as any).CHAT_DESKS as DurableObjectNamespace;

/** A page's connection to a chat, with everything it has heard. */
async function connect(pass: string, chat = "/main") {
  const response = await SELF.fetch(`${base}/chat/live${chat}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `chat, pass.${pass}` } });
  if (!response.webSocket) return { status: response.status } as never;
  const socket = response.webSocket, heard: any[] = [], page = { status: 101, heard, closed: 0, before: 0, messages: [] as any[], say: (m: object) => socket.send(JSON.stringify(m)),
    ask(text: string) { page.before = page.messages.length; page.say({ t: "send", id: crypto.randomUUID(), text, files: [], context: null }); },
    /** Another version of something that was said already. */
    edit(id: string, text: string) { page.before = page.messages.findIndex((m) => m.id === id); page.say({ t: "send", id: crypto.randomUUID(), text, files: [], context: null, edits: id }); return vi.waitFor(() => expect(page.messages.some((m) => m.id === id)).toBe(false)); },
    /** The answer to what was asked last, when it's there. */
    answer: (state = "done") => vi.waitFor(() => { const m = page.messages.slice(page.before).find((m) => m.from.kind === "agent"); expect([m?.state, m?.error]).toEqual([state, m?.error]); return m; }, 4000) };
  socket.accept();
  socket.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data as string);
    heard.push(m);
    if (m.t === "open" || m.t === "turned") page.messages = m.messages;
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
    await artifacts.create({ name: "plan", type: "html", title: "Plan", access: { members: { "user:eve": "edit" } } });
    const page = await connect(await passOf({ space, sub: "eve" }));
    const sent = await scripted(`${space}||eve`, [async () => { await artifacts.cutOff({ user: "eve" }); return turn([{ tool: "artifact_read", input: { artifact: "plan" } }]); }, turn([{ text: "Oh." }])]);
    page.ask("Read it");
    await page.answer();
    expect(sent[1].messages.at(-1).content[0]).toMatchObject({ is_error: true, content: expect.stringContaining("Your access has ended.") });
    page.ask("Again");
    await vi.waitFor(() => expect(page.closed).toBe(4401));
    expect(sent.length).toBe(2);
  });
  it("the main chat has the same limits when it goes on by itself", async () => {
    const { space, artifacts } = place();
    for (const name of ["mine", "other"]) await artifacts.create({ name, type: "html", title: name, access: { members: { "user:mia": "manage" } } });
    const page = await connect(await passOf({ space, doc: "mine" })), alone = () => page.messages.find((m) => m.alone);
    const sent = await scripted(`${space}|doc:mine|mia`, [turn([{ tool: "chat_start", input: { name: "Helper", text: "Look" } }]), turn([{ text: "Started." }]),
      turn(["mine", "other"].flatMap((artifact) => [{ tool: "artifact_read", input: { artifact } }, { tool: "artifact_edit", input: { artifact, old_string: `>${artifact}`, new_string: `>x${artifact}` } }, { tool: "artifact_delete", input: { artifact } }])), turn([{ text: "Changed." }])]);
    page.ask("Have it looked at, and then change both");
    await vi.waitFor(() => expect(alone()?.state).toBe("done"), 8000);
    expect(sent[3].messages.at(-1).content.filter((b: any) => b.type === "tool_result").map((r: any) => !r.is_error)).toEqual([true, true, false, false, false, false]);
    expect((await artifacts.changes("mine")).at(-1)).toMatchObject({ kind: "agent", for: "Mia" });
    expect((await artifacts.changes("other")).length).toBe(1);
  });
  it("what was open when somebody was cut off closes at the next thing they want, and gives them nothing", async () => {
    const { space, artifacts } = place(), pass = await passOf({ space, sub: "ada" }), page = await connect(pass), list = await connect(pass, ""), leo = await connect(await passOf({ space, sub: "leo" }));
    await scripted(`${space}||ada`, [turn([{ text: "The unicorn walks at dawn" }])]);
    page.ask("Tell me");
    await page.answer();
    await artifacts.cutOff({ user: "ada" });
    const heard = [page.heard.length, list.heard.length];
    page.say({ t: "older", before: 99 });
    list.say({ t: "find", id: "f", text: "unicorn" });
    list.say({ t: "new", id: "c-more", name: "More" });
    await vi.waitFor(() => expect([page.closed, list.closed]).toEqual([4401, 4401]));
    expect([page.heard.length, list.heard.length]).toEqual(heard);
    const again = await connect(await passOf({ space, sub: "ada" }, 600, Date.now() + 1000), "");
    expect(again.heard[0].chats.map((c: any) => c.name)).toEqual(["Main"]);
    leo.say({ t: "older", before: 99 });
    await vi.waitFor(() => expect(leo.heard.at(-1).t).toBe("older"));
  });
  it("what somebody sends at once arrives in its order", async () => {
    const { space } = place(), pass = await passOf({ space }), list = await connect(pass, ""), names = Array.from({ length: 12 }, (_, i) => `n${i}`);
    for (const name of names) list.say({ t: "new", id: `c-${name}`, name });
    await vi.waitFor(() => expect(list.heard.filter((m) => m.t === "chat").map((m) => m.chat.name)).toEqual(names));
  });
  it("and does nothing by itself for somebody who was cut off", async () => {
    const { space, artifacts } = place(), page = await connect(await passOf({ space, sub: "ivy" }));
    const sent = await scripted(`${space}||ivy`, [turn([{ tool: "chat_start", input: { name: "Helper", text: "Look" } }]), async () => { await artifacts.cutOff({ user: "ivy" }); return turn([{ text: "Started." }]); }]);
    page.ask("Have it looked at");
    await page.answer();
    await vi.waitFor(() => expect(page.messages.find((m) => m.alone)?.error).toContain("Your access has ended."), 8000);
    expect(sent.length).toBe(2);
  });
  it("it says in the document when it has finished, so nobody sees it at work after its answer", async () => {
    const { space, artifacts } = place();
    await artifacts.create({ name: "plan", type: "html", title: "Plan", content: "<article><h1>Plan</h1><p>We start in May.</p></article>", access: { members: { "user:mia": "edit" } } });
    const page = await connect(await passOf({ space })), here: any[] = [];
    const look = async () => JSON.stringify((await artifacts.as({ agent: "other", name: "Other", for: { id: "mia" } }).call("artifact_wait", { artifact: "plan", seconds: 1 })).text);
    await scripted(`${space}||mia`, [turn([{ tool: "artifact_read", input: { artifact: "plan" } }, { tool: "artifact_edit", input: { artifact: "plan", old_string: "in May", new_string: "in June" } }]), async () => { here.push(await look()); return turn([{ text: "Done." }]); }]);
    page.ask("Make it June");
    await page.answer();
    expect(here[0]).toMatch(/Claude \(last call/);
    await vi.waitFor(async () => expect(await look()).toMatch(/Claude \(says its part is done/), 6000);
  }, 10_000);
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
  it("a search finds only what the same person said here, and a deleted chat is gone from it", async () => {
    const { space } = place(), pass = await passOf({ space }), page = await connect(pass), list = await connect(pass, "");
    await scripted(`${space}||mia`, [turn([{ text: "The **unicorn** walks at dawn" }])]);
    page.ask("Tell me about it");
    await page.answer();
    const find = async (from: typeof list, text = "unicorn") => { const id = crypto.randomUUID(); from.say({ t: "find", id, text }); return vi.waitFor(() => { const found = from.heard.find((m) => m.t === "found" && m.id === id); expect(found).toBeTruthy(); return found.hits as any[]; }); };
    expect((await find(list)).map((h) => [h.chat, h.text.join("")])).toEqual([["main", "The unicorn walks at dawn"]]);
    for (const claims of [{ sub: "leo" }, { space: `${space}x` }, { doc: "plan" }]) expect(await find(await connect(await passOf({ space, ...claims }), "")), JSON.stringify(claims)).toEqual([]);
    list.say({ t: "new", id: "c-unicorns", name: "Unicorns" });
    await vi.waitFor(() => expect(list.heard.some((m) => m.t === "chat" && m.chat.name === "Unicorns")).toBe(true));
    const { id } = list.heard.find((m) => m.t === "chat" && m.chat.name === "Unicorns").chat, other = await connect(pass, `/${id}`);
    other.ask("Where is the pegasus?");
    await vi.waitFor(async () => expect((await find(list, "pegasus")).length).toBe(1));
    list.say({ t: "delete", id });
    await vi.waitFor(() => expect(list.heard.some((m) => m.t === "gone" && m.id === id)).toBe(true));
    expect(await find(list, "pegasus")).toEqual([]);
    expect((await connect(pass, `/${id}`)).status).not.toBe(101);
  });
  it("a connection ends with its pass, takes nothing more, and a new pass goes on with the same chat", async () => {
    const { space } = place(), pass = await passOf({ space }, 3, Date.now()), page = await connect(pass);
    await vi.waitFor(async () => expect(await SELF.fetch(`${base}/chat/me`, { headers: { authorization: `Bearer ${pass}` } }).then((r) => r.status)).toBe(401), { timeout: 5000, interval: 100 });
    page.ask("Too late");
    await vi.waitFor(() => expect(page.closed).toBe(4401));
    expect((await connect(await passOf({ space }))).messages).toEqual([]);
  });
});

describe("editing what was said", () => {
  const plan = "<article><h1>Plan</h1><p>We start in May.</p></article>";
  it("gets a new answer, with the same limits, that knows what was done already, and the version before can be shown again", async () => {
    const { space, artifacts } = place();
    for (const name of ["plan", "other"]) await artifacts.create({ name, type: "html", title: name, content: plan, access: { members: { "user:mia": "edit" } } });
    const page = await connect(await passOf({ space, doc: "plan" })), edit = (artifact: string, from: string, to: string) => ({ tool: "artifact_edit", input: { artifact, old_string: from, new_string: to } });
    const sent = await scripted(`${space}|doc:plan|mia`, [turn([{ tool: "artifact_read", input: { artifact: "plan" } }]), turn([edit("plan", "in May", "in June")]), turn([{ text: "June it is." }]),
      turn(["plan", "other"].map((artifact) => ({ tool: "artifact_read", input: { artifact } }))), turn([edit("plan", "in June", "in July"), edit("other", "in May", "in July")]), turn([{ text: "July it is." }])]);
    page.ask("Make it June");
    await page.answer();
    const first = page.messages[0];
    await page.edit(first.id, "Make it July");
    await page.answer();
    expect(page.messages.map((m) => m.parts.at(-1).text)).toEqual(["Make it July", "July it is."]);
    expect(page.messages[0].versions).toEqual([first.id, page.messages[0].id]);
    // The document is as the first answer left it, and only what changed something is worth saying.
    expect(page.messages[0].parts[0]).toEqual({ type: "stands", done: ["Changing plan"], chats: [] });
    expect(JSON.stringify(sent[3].messages)).toContain('nobody has undone it: \\"Changing plan\\"');
    expect(JSON.stringify(sent[3].messages)).not.toContain("Make it June");
    expect(sent[5].messages.at(-1).content.map((r: any) => !r.is_error)).toEqual([true, false]);
    expect([(await artifacts.content("plan"))!.markup, (await artifacts.content("other"))!.markup].map((m) => /in (\w+)/.exec(m)![1])).toEqual(["July", "May"]);
    page.say({ t: "turn", id: first.id });
    await vi.waitFor(() => expect(page.messages.map((m) => m.parts.at(-1).text)).toEqual(["Make it June", "June it is."]));
  });
  it("is nothing for somebody who was cut off", async () => {
    const { space, artifacts } = place(), page = await connect(await passOf({ space, sub: "una" }));
    const sent = await scripted(`${space}||una`, [turn([{ text: "Hello." }])]);
    page.ask("Hello");
    await page.answer();
    await artifacts.cutOff({ user: "una" });
    page.say({ t: "send", id: crypto.randomUUID(), text: "Hello again", files: [], context: null, edits: page.messages[0].id });
    await vi.waitFor(() => expect(page.closed).toBe(4401));
    expect([sent.length, page.messages.length]).toEqual([1, 2]);
  });
});

/** What is in saved-chats.json goes into the databases as it was, tables and all, before anything of today's version sees it. */
describe("chats that an earlier version has kept", () => {
  const desk = saved.desk.kv.desk, people = { space: "saved", sub: "me", name: "Mia" }, [main, checker, claude, cut] = saved.desk.chats.map((c) => c.id) as [string, string, string, string];
  const put = async (stub: DurableObjectStub, tables: string[], sql: string[], kv: object, rows: [string, Record<string, unknown>[]][]) => {
    await inside(stub, async (_object, { storage }) => {
      await storage.deleteAlarm();
      for (const table of tables) storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
      for (const [key] of [...storage.kv.list()]) storage.kv.delete(key);
      for (const make of sql) storage.sql.exec(make);
      for (const [key, value] of Object.entries(kv)) storage.kv.put(key, value);
      for (const [table, all] of rows) for (const row of all) storage.sql.exec(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`, ...Object.values(row) as SqlStorageValue[]);
    });
    await evictDurableObject(stub);
  };
  const was = (id: string) => saved.chats[id as keyof typeof saved.chats].messages.map((m) => ({ ...JSON.parse(m.body), seq: m.seq, state: m.state }));

  it("open unchanged, with their files, and what was new or read is still that", async () => {
    await put(desks().getByName(desk), ["chats", "deleted", "reads"], saved.desk.sql, saved.desk.kv, [["chats", saved.desk.chats]]);
    for (const [id, { sql, kv, messages, files, pieces }] of Object.entries(saved.chats)) await put(chats().getByName(`${desk}/${id}`), ["messages", "files", "pieces"], sql, kv, [["messages", messages], ["files", files], ["pieces", pieces.map((p) => ({ ...p, bytes: new TextEncoder().encode(p.bytes) }))]]);
    const pass = await passOf(people), list = await connect(pass, "");
    const news = (c: any) => c.seq > c.read;
    expect(Object.fromEntries(list.heard[0].chats.map((c: any) => [c.name, news(c)]))).toEqual({ Main: true, Checker: false, "With Claude Code": false, "Cut off": true });
    for (const id of [main, checker, claude]) expect((await connect(pass, `/${id}`)).messages, id).toEqual(was(id));
    // The server went away in the middle of this one.
    expect((await connect(pass, `/${cut}`)).messages).toEqual(was(cut).map((m) => (m.state === "working" ? { ...m, state: "cut" } : m)));
    const [file] = saved.chats.main.files, got = await SELF.fetch(`${base}/chat/files/main/${file!.id}`, { headers: { authorization: `Bearer ${pass}` } });
    expect([got.status, await got.text()]).toEqual([200, "The unicorn walks at dawn"]);
    list.say({ t: "find", id: "f", text: "heron" });
    await vi.waitFor(() => expect(list.heard.find((m) => m.t === "found")?.hits.map((h: any) => h.chat)).toEqual([claude, claude]));
  });
  it("go on, and what was said in them then can be edited", async () => {
    const pass = await passOf(people), page = await connect(pass), sent = await scripted(desk, [turn([{ text: "It is June." }]), turn([{ text: "As you like." }])]);
    page.ask("What did I ask first?");
    await page.answer();
    expect(JSON.stringify(sent[0].messages)).toContain("Make it June");
    const before = page.messages, [first] = before;
    await page.edit(first.id, "Leave it in May");
    await page.answer();
    expect(page.messages[0].parts[0]).toMatchObject({ type: "stands", chats: [{ name: "Checker" }] });
    page.say({ t: "turn", id: first.id });
    await vi.waitFor(() => expect(page.messages.map((m) => m.id)).toEqual(before.map((m) => m.id)));
    expect((await connect(pass)).messages.slice(1, was(main).length)).toEqual(was(main).slice(1));
  });
});

describe("how much the chat may use", () => {
  const set = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [`ARTIFACTS_CHAT_${k}`, v]));
  it("nothing is limited until something is set, and then just that", () => {
    for (const none of [{}, set({ ANSWERS_A_DAY: "" }), set({ ANSWERS_A_DAY: " off ", DOLLARS_A_MONTH: "OFF" })]) expect(limitsIn(none)).toEqual([]);
    expect(limitsIn(set({ ANSWERS_A_DAY: "100", TOKENS_A_MONTH: "20000000", DOLLARS_A_DAY: " 2.50 ", DOLLARS_A_MONTH: "20" }))).toEqual([{ per: "day", answers: 100, cost: 2.5 }, { per: "month", tokens: 20_000_000, cost: 20 }]);
  });
  it("a slip of the hand is never a limit that quietly isn't there", () => {
    for (const wrong of ["ten", "0", "-1", "1e3", "1.5", "1,000", "0x10", "Infinity"]) expect(() => limitsIn(set({ ANSWERS_A_DAY: wrong })), wrong).toThrow("ARTIFACTS_CHAT_ANSWERS_A_DAY has to be a whole number");
    for (const wrong of ["$5", "0", "0.00", "2.505", ".5"]) expect(() => limitsIn(set({ DOLLARS_A_MONTH: wrong })), wrong).toThrow("ARTIFACTS_CHAT_DOLLARS_A_MONTH has to be an amount in dollars");
  });
  it("what a model takes goes by its name, and by the one without a name for every other", () => {
    const env = set({ PRICES: "big=5/25/0.5/6.25, small=1/5" }), used = { input: 1e6, output: 2e6, cached: 4e6, stored: 8e6 };
    expect(priceOf({ ...used, model: "big" }, env)).toBeCloseTo(5 + 50 + 2 + 50);
    expect(priceOf({ ...used, model: "small" }, env)).toBeCloseTo(1 + 10 + 4 + 8); // the cache counts in full when nobody has said otherwise
    expect([priceOf({ ...used, model: "other" }, env), priceOf(used, env), priceOf(used, {})]).toEqual([undefined, undefined, undefined]);
    expect(priceOf({ input: 1e6, output: 0, model: "other" }, set({ PRICES: "big=5/25 3/15" }))).toBe(3);
    for (const wrong of ["big", "big=5", "big=a/b", "big=5/25/1/1/1", "=5/25", "big=-5/25"]) expect(() => priceOf(used, set({ PRICES: wrong })), wrong).toThrow("ARTIFACTS_CHAT_PRICES has to be like");
  });
  it("with a limit on money, a model of an unknown price isn't asked at all", () => {
    expect(() => payable(set({ DOLLARS_A_DAY: "5" }), "Claude")).toThrow("nobody has said what Claude costs");
    for (const fine of [() => payable({}, "Claude"), () => payable(set({ ANSWERS_A_DAY: "5" }), "Claude"), () => payable(set({ DOLLARS_A_DAY: "5" }), "OpenRouter", true), () => payable(set({ DOLLARS_A_DAY: "5", PRICES: "5/25" }), "Claude")]) expect(fine).not.toThrow();
  });

  let people = 0;
  /** A chat of somebody new on a server with these settings, and what the model was asked. An ID is one person in every space, so they count there together. */
  const limited = async (settings: Record<string, string>, answers: string[]) => {
    const sub = `payer-${people++}`, { space } = place(), page = await connect(await passOf({ space, sub })), sent = await scripted(`${space}||${sub}`, answers);
    const give = (values: Record<string, string>) => inside(chats().getByName(`${space}||${sub}/main`), (object) => { object.env = { ...object.env, ...set(values) }; });
    await give(settings);
    const ask = async (text: string) => { const before = page.messages.length; page.ask(text); return vi.waitFor(() => { const m = page.messages.slice(before).find((m) => m.from.kind === "agent" && m.state !== "working"); expect(m).toBeTruthy(); return [m.state, m.error ?? m.parts.map((p: any) => p.text ?? p.title).join("")]; }, 4000); };
    return { space, sub, sent, ask, give, page };
  };
  const ok = (text = "ok") => turn([{ text }]);
  it("a person has so many answers, and a change of the setting counts at once", async () => {
    const { ask, sent, give } = await limited({ ANSWERS_A_DAY: "2" }, [ok(), ok(), ok()]);
    expect([await ask("1"), await ask("2")]).toEqual([["done", "ok"], ["done", "ok"]]);
    expect(await ask("3")).toEqual(["failed", "The limit of 2 answers a day is reached."]);
    expect(sent.length).toBe(2);
    await give({ ANSWERS_A_DAY: "3" }); expect(await ask("4")).toEqual(["done", "ok"]);
    await give({ ANSWERS_A_DAY: "many" }); expect(await ask("5")).toEqual(["failed", expect.stringContaining("ARTIFACTS_CHAT_ANSWERS_A_DAY has to be a whole number")]);
    expect(sent.length).toBe(3);
  });
  it("nothing that somebody does in the chat gives any of it back: another chat, an edit, deleting one, or another of their passes", async () => {
    const { ask, sent, page, space, sub } = await limited({ ANSWERS_A_DAY: "1" }, [ok(), ok(), ok()]);
    await ask("1");
    page.edit(page.messages[0].id, "once more");
    await vi.waitFor(() => expect(page.messages.find((m) => m.from.kind === "agent")?.error).toContain("The limit of 1 answer a day is reached."), 4000);
    const second = await connect(await passOf({ space, sub, doc: "plan" }));
    await inside(chats().getByName(`${space}|doc:plan|${sub}/main`), (object) => { object.env = { ...object.env, ANTHROPIC_API_KEY: "a-key", ...set({ ANSWERS_A_DAY: "1" }) }; object.known = null; });
    second.ask("with a pass for one document");
    expect((await second.answer("failed")).error).toContain("The limit of 1 answer a day is reached.");
    expect(sent.length).toBe(1);
  });
  it("money ends an answer before the model is asked again, and without a price it isn't asked at all", async () => {
    const look = turn([{ tool: "artifact_list", input: {} }]); // 1 token read and 5 written
    const costs = await limited({ DOLLARS_A_DAY: "1", PRICES: "0/200000" }, [look, ok()]);
    expect(await costs.ask("1")).toEqual(["failed", "The limit of $1.00 a day was reached in the middle of this."]);
    expect(costs.sent.length).toBe(1);
    const unknown = await limited({ DOLLARS_A_DAY: "1" }, [ok()]);
    expect(await unknown.ask("1")).toEqual(["failed", expect.stringContaining("nobody has said what")]);
    expect(unknown.sent.length).toBe(0);
  });
  it("what somebody has used is told to them alone", async () => {
    const { ask, space, sub } = await limited({}, [ok()]);
    await ask("1");
    const used = async (claims: object) => (await connect(await passOf({ space, ...claims }), "")).heard[0].use.spans.map((s: any) => [s.per, s.answers, s.most]);
    const mine = await used({ sub }), theirs = await used({ sub: "nobody-yet" });
    expect(mine).toEqual([["day", 1, undefined], ["month", 1, undefined]]);
    expect(theirs).toEqual([["day", 0, undefined], ["month", 0, undefined]]);
  });
  it("a host can say it itself, and then the settings aren't looked at", async () => {
    const { serveChats } = await import("../chats");
    expect(() => serveChats({ documents: async () => new Response(), limits: { per: "day", answers: NaN } })).toThrow("answers per day has to be a number");
    expect(() => serveChats({ documents: async () => new Response(), limits: [{ per: "month", cost: 20 }], price: () => 0.01 })).not.toThrow();
  });
});
