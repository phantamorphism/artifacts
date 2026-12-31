import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { signPass } from "../src/pass";
import { builtIn } from "../src/registry";
import { fresh, until } from "./helpers";

const base = "http://localhost:8799";
const get = (path: string, headers: Record<string, string> = {}) => SELF.fetch(base + path, { headers, redirect: "manual" });
const policyOf = (r: Response) => Object.fromEntries(r.headers.get("content-security-policy")!.split("; ").map((d) => { const [name, ...rest] = d.split(" "); return [name, rest.join(" ")]; }));
const pass = (claims: object = {}, seconds = 600) => signPass(env.ARTIFACTS_SECRET, { space: "test", sub: "mia", kind: "person", ...claims } as any, seconds);

describe("the frame around a document", () => {
  it.each(builtIn.names)("%s: an origin of its own, and nothing it may load or send but this server's pictures", async (type) => {
    const response = await get(`/frame/${type}`);
    const policy = policyOf(response);
    expect(policy).toMatchObject({ "default-src": "'none'", "form-action": "'none'", "base-uri": "'none'", "img-src": `data: ${base}/files/`, "webrtc": "'block'" });
    // default-src holds for these. connect-src is the one that covers fetch, WebSockets and beacons.
    for (const name of ["connect-src", "frame-src", "worker-src", "object-src"]) expect(policy).not.toHaveProperty(name);
    expect(policy.sandbox).not.toMatch(/same-origin|top-navigation|modals|downloads/);
    if (type === "app") { expect(policy.sandbox).not.toContain("popups"); expect(policy["script-src"]).toBe("'unsafe-inline'"); }
  });

  it("only our own script runs in documents without scripts: the policy names it by its fingerprint", async () => {
    const response = await get("/frame/html");
    const script = /<script>([\s\S]*?)<\/script>/.exec(await response.text())![1]!;
    const print = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script)))));
    expect(policyOf(response)["script-src"]).toBe(`'sha256-${print}'`);
  });

  it("is empty and the same for everybody, so its address gives nothing away", async () => {
    expect(await (await get("/frame/app?doc=plan")).text()).toBe(await (await get("/frame/app")).text());
    expect((await get("/frame/nothing")).status).toBe(404);
  });

  it("the page around it names the pages that may show it, and frames only this server", async () => {
    const policy = policyOf(await get("/view"));
    expect(policy).toMatchObject({ "default-src": "'none'", "frame-src": `${base}/frame/`, "frame-ancestors": "'self'", "connect-src": `${base}/v1/ ${base}/live ws://localhost:8799/live ${base}/chat/ ws://localhost:8799/chat/` });
    expect(policy["script-src"]).toBe(`${base}/viewer.js ${base}/chat/chat.js`);
    const page = await (await get("/view")).text();
    for (const [, file] of page.matchAll(/(?:src|href)="([^"]+)"/g)) expect((await get(file!)).status, file).toBe(200);
  });
});

describe("a pass", () => {
  const call = (token?: string) => SELF.fetch(`${base}/v1/documents`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const [encode, decode] = [(v: object) => btoa(JSON.stringify(v)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_"), (s: string) => JSON.parse(atob(s.replace(/-/g, "+").replace(/_/g, "/")))];

  it("is needed for everything that touches a document", async () => {
    const post = { method: "POST", body: "{}", headers: { "content-type": "application/json" } };
    for (const [path, init] of [["/v1/documents"], ["/v1/tools"], ["/v1/tools/artifact_list", post], ["/mcp", post], ["/live", { headers: { upgrade: "websocket" } }], ["/live?doc=x", { headers: { upgrade: "websocket" } }], ["/v1/cut-off", post]] as [string, RequestInit?][]) {
      const response = await SELF.fetch(base + path, init);
      expect(response.status, path).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
    }
  });
  it("works when it is genuine", async () => expect((await call(await pass())).status).toBe(200));
  it("made with another secret, changed, cut, unsigned or for something else: refused", async () => {
    const good = await pass();
    const [head, claims, signature] = good.split(".") as [string, string, string];
    const forged = [
      await signPass("another-secret-another-secret-another", { space: "test", sub: "mia", kind: "system" }, 600),
      `${head}.${encode({ ...decode(claims), kind: "system" })}.${signature}`,
      `${head}.${claims}`, `${head}.${claims}.`, `${head}.${claims}.${signature}.x`, `${head}.${claims}.${signature.slice(0, -4)}`, "x", "",
      `${encode({ alg: "none", typ: "JWT" })}.${claims}.`, `${encode({ alg: "none", typ: "JWT" })}.${claims}.${signature}`,
      await pass({ aud: "something-else" }),
    ];
    for (const token of forged) expect((await call(token)).status, token).toBe(401);
  });
  it("run out: refused, and says so", async () => {
    const response = await call(await pass({}, -1));
    expect(await response.json()).toMatchObject({ code: "expired" });
    expect(response.status).toBe(401);
  });
  it("claims that make no sense are refused", async () => {
    for (const claims of [{ space: "a/b" }, { space: "" }, { sub: "a b" }, { sub: "" }, { kind: "admin" }, { for: { id: "leo" } }, { max: "owner" }, { grant: { "Bad Name": "view" } }, { kind: "agent", for: { id: "a/b" } }]) {
      expect((await call(await pass(claims))).status, JSON.stringify(claims)).toBe(401);
    }
  });
});

describe("MCP", () => {
  let n = 0;
  const rpc = async (method: string, params: object, headers: Record<string, string>) => {
    const response = await SELF.fetch(`${base}/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } });
    return { response, body: (await response.json()) as any };
  };
  const connect = async (sub: string, claims: object = {}) => {
    const authorization = `Bearer ${await pass({ sub, kind: "agent", share: "edit", ...claims })}`;
    const { response } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } }, { authorization });
    const session = response.headers.get("mcp-session-id")!;
    return { session, authorization, call: async (tool: string, args: object, meta?: object) => (await rpc("tools/call", { name: tool, arguments: args, ...(meta && { _meta: meta }) }, { authorization, "mcp-session-id": session })).body.result as { isError: boolean; content: { text: string }[] } };
  };

  it("offers the shared tools and one for each type that has its own", async () => {
    const { authorization } = await connect("lister");
    const { body } = await rpc("tools/list", {}, { authorization });
    expect(body.result.tools.map((t: any) => t.name).sort()).toEqual(["artifact_app_data", "artifact_create", "artifact_delete", "artifact_diagram_edit", "artifact_edit", "artifact_folder", "artifact_fork",
      "artifact_grep", "artifact_guide", "artifact_history", "artifact_image", "artifact_list", "artifact_merge", "artifact_move", "artifact_read", "artifact_restore", "artifact_sheet_edit", "artifact_undo", "artifact_wait"]);
  });

  it("two sessions with one pass are two agents, and a session can't become somebody else", async () => {
    const [a, b] = [await connect("claude", { for: { id: "mia", name: "Mia" } }), await connect("claude", { for: { id: "mia", name: "Mia" } })];
    expect(a.session).not.toBe(b.session);
    await a.call("artifact_create", { artifact: "two-sessions", type: "html", title: "Two" });
    expect((await b.call("artifact_edit", { artifact: "two-sessions", old_string: "Tw", new_string: "2" })).content[0]!.text).toContain("haven't read this yet");
    expect((await a.call("artifact_edit", { artifact: "two-sessions", old_string: "Two", new_string: "Second title" })).isError).toBe(false);
    // Leo's agent sends Mia's session along. What it has read is still its own, and the log has its own name.
    const leo = await connect("claude", { for: { id: "leo", name: "Leo" } });
    const { body } = await rpc("tools/call", { name: "artifact_edit", arguments: { artifact: "two-sessions", old_string: "Second", new_string: "Third" } }, { authorization: leo.authorization, "mcp-session-id": a.session });
    expect(body.result.content[0].text).toContain("haven't read this yet");
    expect((await b.call("artifact_history", { artifact: "two-sessions" })).content[0]!.text).toMatch(/claude \w{3} \(for Mia\)/);
  });

  it("each type can be made, filled and read through tools alone", async () => {
    const a = await connect("maker");
    for (const type of builtIn.names) {
      const artifact = `made-${type}`;
      expect((await a.call("artifact_guide", { type })).content[0]!.text).toContain("## ");
      expect((await a.call("artifact_create", { artifact, type, title: `My ${type}` })).isError).toBe(false);
    }
    expect((await a.call("artifact_sheet_edit", { artifact: "made-sheet", columns: [{ title: "N" }], rows: [{ values: [2] }, { values: ["=A1*2"] }] })).content[0]!.text).toContain("A2 = 4");
    expect((await a.call("artifact_diagram_edit", { artifact: "made-diagram", add: [{ name: "x", text: "X" }] })).isError).toBe(false);
    expect((await a.call("artifact_diagram_edit", { artifact: "made-sheet", add: [] })).content[0]!.text).toContain("this is a sheet");
    // A new document is in the list as soon as it exists.
    const list = (await a.call("artifact_list", {})).content[0]!.text;
    for (const type of builtIn.names) expect(list).toContain(`made-${type} (${type}): "My ${type}"`);
    expect((await a.call("artifact_list", { search: "my she" })).content[0]!.text.split("\n")).toHaveLength(1);
  });

  it("the same call sent twice applies once, by either kind of ID", async () => {
    const a = await connect("retry");
    await a.call("artifact_create", { artifact: "retry", type: "html", title: "Retry" });
    for (const [key, id] of [["artifact/command-id", "c1"], ["claudecode/toolUseId", "toolu_1"]] as const) {
      const text = (await a.call("artifact_read", { artifact: "retry" })).content[0]!.text;
      const args = { artifact: "retry", old_string: "</article>", new_string: `<p>${id}</p>\n</article>` };
      await a.call("artifact_edit", args, { [key]: id });
      await a.call("artifact_edit", args, { [key]: id });
      const after = (await a.call("artifact_read", { artifact: "retry" })).content[0]!.text;
      expect(text).not.toContain(id);
      expect(after.split(`>${id}<`)).toHaveLength(2);
    }
  });

  it("bad names and missing documents say what to do, and leave nothing behind", async () => {
    const a = await connect("lost");
    expect((await a.call("artifact_read", { artifact: "No Spaces!" })).content[0]!.text).toContain("lower case");
    expect((await a.call("artifact_read", { artifact: "nothing-here" })).content[0]!.text).toContain("artifact_list");
    expect((await a.call("artifact_edit", { artifact: "nothing-here", old_string: "a" })).isError).toBe(true);
  });
});

it("a pattern made to take forever takes no time, and what can't be searched for is refused", async () => {
  const doc = fresh("regex");
  await doc.create("html", "T", `<article><h1>T</h1><p>${"a".repeat(40)}!</p></article>`);
  expect((await doc.grep("ann", "(a)\\1")).code).toBe("bad_input");
  for (const pattern of ["(a+)+$", "(a*)*b", "(a|a+)*c", "(\\w+\\s?)+x", "a+!", "(foo|a)+!", "\\d{2,4}", "a.*!"]) expect((await doc.grep("ann", pattern)).ok, pattern).toBe(true);
});

it("the list hears about new documents and new titles", async () => {
  const socket = (await SELF.fetch(`${base}/live`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `artifacts, ${await pass()}` } })).webSocket!;
  const got: any[] = [];
  socket.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
  socket.accept();
  const doc = fresh("listed");
  await doc.create("html", "First");
  await doc.edit("seed", "First", "Second");
  await until(() => got.at(-1)?.t === "doc" && got.at(-1).doc.name === doc.name && got.at(-1).doc.title === "Second");
});
