// npm start, with the real Claude Code and a stand-in for the model behind it: the chat works without a key of its own, and
// nothing of it stays behind. Where Claude Code isn't installed, Claude's API answers instead, from the same stand-in.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Artifacts } from "../../dist/client.js";
import { secret } from "../../scripts/dev.mjs";
import { turn } from "../model.mjs";
import { Browser, until } from "./browser.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url)), port = 8795, base = `http://localhost:${port}`;
const state = mkdtempSync(join(tmpdir(), "artifacts-start-"));
const installed = (() => { try { execFileSync("claude", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
let started, out = "", model;
/** Every process that belongs to this server: its state is in the arguments, or it runs an agent for the chat. */
const agents = () => execFileSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).split("\n").filter((l) => /claude-agent-acp/.test(l) && l.includes(join(root, "node_modules")));
const left = () => [...execFileSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).split("\n").filter((l) => l.includes(state) && !l.includes("ps -axww")), ...agents()];

/** Says what to do in the words of the person: a list of calls, one after the other, or nothing for as long as it's asked to wait. */
async function standIn() {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    if (!request.url.startsWith("/v1/messages") || request.url.includes("count_tokens")) return response.writeHead(404, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"not_found_error","message":"no"}}');
    const { messages, tools = [], stream } = JSON.parse(body), text = (c) => (typeof c === "string" ? c : c.map((b) => b.text ?? "").join("\n"));
    const at = messages.findLastIndex((m) => m.role === "user" && /PLAN\{/.test(text(m.content))), plan = at < 0 ? null : JSON.parse(/PLAN(\{.*\})/.exec(text(messages[at].content))[1]);
    if (!stream) return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "stand-in", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (plan?.wait && tools.length) return response.write(": waiting\n\n");
    const results = at < 0 ? [] : messages.slice(at).flatMap((m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === "tool_result") : []));
    const next = plan?.calls?.[results.length], tool = next && tools.find((t) => t.name.endsWith(next[0]));
    response.end(turn([tool ? { tool: tool.name, input: next[1] } : { text: `Finished, failed: ${results.filter((r) => r.is_error).length}` }]));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { address: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); server.close(); } };
}

before(async () => {
  model = await standIn();
  const key = "sk-ant-api03-only-for-tests", api = installed ? [] : ["--var", `ANTHROPIC_API_KEY:${key}`, "--var", `ANTHROPIC_BASE_URL:${model.address}`];
  started = spawn(process.execPath, ["scripts/start.mjs", "--port", String(port), "--persist-to", state, "--inspector-port", "0", ...api], { cwd: root, env: { ...process.env, ANTHROPIC_BASE_URL: model.address, ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: "" } });
  for (const stream of [started.stdout, started.stderr]) stream.on("data", (text) => { out += text; });
  for (let i = 0; i < 240 && !/answers in the chat/.test(out) && started.exitCode === null; i++) await new Promise((r) => setTimeout(r, 250));
});
after(() => { started.kill("SIGKILL"); model.stop(); rmSync(state, { recursive: true, force: true }); });

/** What the element in the page does, without the element: jsdom can't draw it. */
async function chatOf(pass) {
  const socket = new WebSocket(`${base.replace("http", "ws")}/chat/live/main`, ["chat", `pass.${pass}`]), page = { messages: [], ask(plan) { socket.send(JSON.stringify({ t: "send", id: crypto.randomUUID(), text: `PLAN${JSON.stringify(plan)}`, files: [], context: null })); }, stop: () => socket.send('{"t":"stop"}'), close: () => socket.close() };
  socket.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.t === "open") page.messages = m.messages; if (m.t === "message") { const at = page.messages.findIndex((x) => x.id === m.message.id); if (at < 0) page.messages.push(m.message); else page.messages[at] = m.message; } };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("refused")); });
  page.last = () => page.messages.at(-1);
  return page;
}

describe("npm start", () => {
  it("says who answers, and that one changes the open document live", async (t) => {
    assert.match(out, installed ? /Claude Code( or Codex)? answers in the chat\./ : /Claude( or Codex)? answers in the chat\./);
    const artifacts = new Artifacts({ url: base, secret }), pass = await artifacts.passFor({ id: "mia", name: "Mia" });
    await artifacts.create({ name: "plan", type: "html", title: "Plan", content: "<article><h1>Plan</h1><p>We start in May.</p></article>", access: { members: { "user:mia": "edit" } } });
    const browser = new Browser(), page = await browser.open(`${base}/view#doc=plan&pass=${pass}`), chat = await chatOf(pass);
    const text = () => browser.pages.findLast((p) => p.parent && Browser.shown(p))?.window.document.body.textContent ?? "";
    await until(() => /in May/.test(text()), "the document");
    chat.ask({ calls: [["artifact_read", { artifact: "plan" }], ["artifact_edit", { artifact: "plan", old_string: "in May", new_string: "in June" }], ["artifact_delete", { artifact: "plan" }]] });
    await until(() => /in June/.test(text()), "the change");
    await until(() => chat.last().state === "done", "its end");
    assert.match(JSON.stringify(chat.last().parts), /failed: 1/); // deleting is more than Mia may do, and more than the chat ever may
    const { name, for: whom } = (await artifacts.changes("plan")).at(-1);
    assert.deepEqual([name, whom], [installed ? "Claude Code" : "Claude", "Mia"]);
    [...page.window.document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Undo").click(); // Mia's own button
    await until(() => /in May/.test(text()), "it to be taken back");
    assert.deepEqual([browser.blocked, browser.errors], [[], []]);
    if (installed) {
      chat.ask({ wait: true });
      await until(() => agents().length > 0, "the program");
      chat.stop();
      await until(() => agents().length === 0, "the program to end");
      chat.ask({ wait: true });
      await until(() => agents().length > 0, "another one");
    } else t.diagnostic("Claude Code isn't installed here, so nothing was tried that needs it");
    chat.close(); browser.close();
  });
  it("connects Claude Code with the command it prints, to edit and no more, until its person ends that in the viewer", async () => {
    const pass = /Authorization: Bearer (\S+?)"/.exec(out)[1], browser = new Browser(), page = await browser.open(/http\S+#pass=\S+/.exec(out)[0]);
    const mcp = (method, params) => fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${pass}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const call = async (name, args) => (await (await mcp("tools/call", { name, arguments: args })).json()).result;
    assert.ok(!(await call("artifact_create", { artifact: "claudes", type: "html", title: "Claude's", content: "<article><h1>Hers</h1></article>" })).isError);
    assert.ok((await call("artifact_delete", { artifact: "claudes" })).isError);
    const { document } = page.window, named = (name) => [...document.querySelectorAll("button")].find((b) => (b.textContent || b.getAttribute("aria-label")) === name);
    await until(() => named("Connected agents"), "the menu");
    named("Connected agents").click();
    await until(() => document.querySelector(".joined b"), "the agent in the list");
    assert.match(document.querySelector(".joined").textContent, /^Claude claude-codeReads and changes your documents\. It can’t share or delete them\.Last used just now\./);
    document.querySelector(".joined button").click();
    await until(() => document.querySelectorAll("dialog[open]").length === 2, "the question");
    [...document.querySelectorAll("dialog[open]")].at(-1).querySelector("form").requestSubmit();
    await until(() => /None is connected/.test(document.querySelector(".joined").textContent), "it to be gone");
    assert.equal((await mcp("tools/list")).status, 401);
    assert.deepEqual([browser.blocked, browser.errors], [[], []]);
    browser.close();
  });
  it("leaves nothing running when it is killed, with somebody still talking to it", async () => {
    assert.ok(left().length > 2);
    started.kill("SIGKILL");
    await until(() => left().length === 0, `everything to end, but there is ${left().join("\n")}`);
    await assert.rejects(fetch(`${base}/view`));
  });
});
