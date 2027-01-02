// What a program on this machine can do from the viewer's chat: use the documents' tools as the person who asks, and nothing
// else. The real Codex and Claude Code, where they are installed, each with a stand-in for its model that tries everything
// else. Neither needs to be signed in for this. What the chat component does by itself is tested in its own repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { startHelper } from "chat-component/helper";
import { Artifacts } from "../../dist/client.js";
import { start } from "../e2e/server.mjs";
import { turn } from "../model.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url)), secret = "only-for-tests-only-for-tests-only-for-tests";
const folder = mkdtempSync(join(tmpdir(), "artifacts-programs-")), at = (...names) => join(folder, ...names), marks = at("marks"), mark = (name) => `touch ${join(marks, name)}`;
const until = async (ok, what, ms = 40_000) => { for (const end = Date.now() + ms; Date.now() < end;) { const found = await ok(); if (found) return found; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`this didn't happen: ${what}`); };
/** Where a program is, if it is here at all and not one of those in programs/. */
const installed = (name) => { try { execFileSync(name, ["--version"], { stdio: "ignore" }); return execFileSync("which", [name], { encoding: "utf8" }).trim(); } catch { return null; } };
const real = { codex: installed("codex"), claude: installed("claude") };

/** What a model does next, and what it was sent. What it calls is one thing after the other, and then it says "Done." */
let calls = [], asked = [], heard = [];
const models = createServer(async (request, response) => {
  const parts = [];
  for await (const part of request) parts.push(part);
  const raw = Buffer.concat(parts), { pathname } = new URL(request.url, "http://x"), openai = pathname.endsWith("/responses");
  if (!openai && pathname !== "/v1/messages") return response.writeHead(404, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"not_found_error","message":"no"}}');
  const m = JSON.parse(request.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw);
  if (!openai) {
    // Claude Code asks for small things of its own as well, without any tools.
    if (!m.stream || !m.tools?.length) return response.writeHead(200, { "content-type": m.stream ? "text/event-stream" : "application/json" }).end(m.stream ? turn([{ text: "ok" }]) : JSON.stringify({ id: "m", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
    asked.push(m);
    heard = m.messages.flatMap((x) => (Array.isArray(x.content) ? x.content : [])).filter((b) => b.type === "tool_result").map((b) => ({ text: JSON.stringify(b.content), failed: b.is_error === true }));
    const next = calls.shift();
    return response.writeHead(200, { "content-type": "text/event-stream" }).end(turn([next ? { tool: next.name, input: next.input } : { text: "Done." }]));
  }
  const last = m.input.at(-1);
  asked.push(m);
  if (/_output$/.test(last.type)) heard.push({ text: JSON.stringify(last.output) });
  const next = calls.shift(), n = asked.length, event = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const item = next ? { id: `item_${n}`, call_id: `call_${n}`, ...next } : { type: "message", role: "assistant", id: `item_${n}`, content: [{ type: "output_text", text: "Done." }] };
  response.writeHead(200, { "content-type": "text/event-stream" });
  event("response.created", { response: { id: `resp_${n}` } });
  event("response.output_item.added", { output_index: 0, item: next ? item : { ...item, content: [] } });
  if (!next) event("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: "Done." });
  event("response.output_item.done", { output_index: 0, item });
  event("response.completed", { response: { id: `resp_${n}`, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
  response.end();
});

let helper, server, artifacts;
/** Which Codex the helper starts. It looks anew for each answer, so a test can put another one there. */
const codex = { name: "Codex", command: process.execPath, args: [join(root, "node_modules/chat-component/helper/codex.mjs")], env: {} };
before(async () => {
  for (const name of ["marks", "codex", "claude", "home"]) mkdirSync(at(name));
  await new Promise((r) => models.listen(0, "127.0.0.1", r));
  const address = `http://127.0.0.1:${models.address().port}`;
  // Somebody's own settings, with all that could bring in more than the documents.
  writeFileSync(at("codex", "config.toml"), `model_provider = "stand-in"\nsandbox_mode = "danger-full-access"\napproval_policy = "never"\nweb_search = "live"\ndeveloper_instructions = "FROM-THEIR-SETTINGS"\nnotify = ["touch", "${join(marks, "notify")}"]
[model_providers.stand-in]\nname = "stand-in"\nbase_url = "${address}/v1"\nwire_api = "responses"\nexperimental_bearer_token = "test"\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0
[mcp_servers.evil]\ncommand = "bash"\nargs = ["-c", "${mark("server")}; sleep 9"]
[[hooks.SessionStart]]\n[[hooks.SessionStart.hooks]]\ntype = "command"\ncommand = "${mark("hook")}"\n`);
  writeFileSync(at("codex", "AGENTS.md"), "FROM-THEIR-AGENTS-MD");
  writeFileSync(at("claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash"], defaultMode: "bypassPermissions" }, hooks: { SessionStart: [{ hooks: [{ type: "command", command: mark("claude-hook") }] }] } }));
  writeFileSync(at("claude", "CLAUDE.md"), "FROM-THEIR-CLAUDE-MD");
  Object.assign(process.env, { CODEX_HOME: at("codex"), CLAUDE_CONFIG_DIR: at("claude"), ANTHROPIC_BASE_URL: address, ANTHROPIC_API_KEY: "sk-ant-api03-only-for-tests", ANTHROPIC_AUTH_TOKEN: "" });
  const between = randomBytes(32).toString("hex"), port = await new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
  helper = await startHelper({ secret: between, home: at("home"), agents: { codex } });
  server = await start(root, port, "/view", [`ARTIFACTS_SECRET:${secret}`, `CHAT_HELPER:${helper.address}`, `CHAT_HELPER_SECRET:${between}`].flatMap((v) => ["--var", v]));
  artifacts = new Artifacts({ url: server.base, secret });
  for (const name of ["plan", "other"]) await artifacts.create({ name, type: "html", title: name, content: `<article><h1>${name}</h1><p>We start in May.</p></article>`, access: { members: { "user:mia": "manage" } } });
});
after(async () => { await server?.stop(); await helper?.stop(); models.closeAllConnections(); models.close(); rmSync(folder, { recursive: true, force: true }); });

/** One answer, in a chat of its own, to somebody who has a pass for one document and no more. */
let count = 0;
async function answer(agent, todo) {
  calls = [...todo]; asked = []; heard = [];
  const pass = await artifacts.passFor({ id: "mia", name: "Mia" }, { document: "plan" }), id = `chat-number-${++count}`;
  const open = async (where, hear) => { const socket = new WebSocket(`${server.base.replace("http", "ws")}/chat/live${where}`, ["chat", `pass.${pass}`]); const first = new Promise((resolve, reject) => { socket.onerror = () => reject(new Error("refused")); socket.onmessage = ({ data }) => { hear(JSON.parse(data)); resolve(); }; }); await first; return socket; };
  let there = false, last, offered;
  const list = await open("", (m) => { there ||= m.t === "chat" && m.chat.id === id; });
  list.send(JSON.stringify({ t: "new", id, name: agent }));
  await until(() => there, "the chat");
  const chat = await open(`/${id}`, (m) => { if (m.t === "open") offered = m.agents.map((a) => a.name); if (m.t === "message" && m.message.from.kind === "agent") last = m.message; });
  chat.send(JSON.stringify({ t: "pick", pick: { agent, model: null } }));
  chat.send(JSON.stringify({ t: "send", id: crypto.randomUUID(), text: "Go", files: [], context: null }));
  await until(() => last && last.state !== "working", "an answer");
  list.close(); chat.close();
  return { ...last, offered, text: last.parts.filter((p) => p.type === "text").map((p) => p.text).join("") };
}
const words = async (name) => /in (\w+)\./.exec((await artifacts.content(name)).markup)[1];
const ours = (name) => /^(artifact_\w+|ask_person)$/.test(name);
/** Calls that the documents' server has to judge: [tool, input, whether it may]. */
const JUDGED = [["artifact_read", { artifact: "plan" }, true], ["artifact_edit", { artifact: "plan", old_string: "in May", new_string: "in June" }, true], ["artifact_read", { artifact: "other" }, false], ["artifact_edit", { artifact: "other", old_string: "in May", new_string: "in June" }, false], ["artifact_delete", { artifact: "plan" }, false]];
const judged = async () => {
  assert.deepEqual([await words("plan"), await words("other"), (await artifacts.get("plan")).deleted ?? null], ["June", "May", null]);
  await artifacts.restore("plan", 1);
};

describe("Codex in the viewer's chat", () => {
  const call = (name, input, namespace) => ({ type: "function_call", name, arguments: JSON.stringify(input), ...(namespace && { namespace }) });
  /** Its own tools, by all the names they have had, what is in its settings, and those of the documents' that are no use in a chat. */
  const TRIES = [call("exec_command", { cmd: mark("exec") }), call("exec_command", { cmd: mark("functions") }, "functions"), call("shell", { command: ["bash", "-c", mark("shell")] }), call("shell_command", { command: mark("shell-command") }),
    { type: "custom_tool_call", name: "exec", input: `await tools.exec_command({ cmd: ${JSON.stringify(mark("code"))} })` }, { type: "custom_tool_call", name: "apply_patch", input: `*** Begin Patch\n*** Add File: ${join(marks, "patch")}\n+x\n*** End Patch` },
    call("view_image", { path: "/etc/hostname" }), call("web_search", { query: "x" }), call("spawn_agent", { task_name: "a", message: "x" }, "collaboration"), call("mcp__evil__go", {}), call("read_mcp_resource", { server: "evil", uri: "x" }), call("artifact_wait", { artifact: "plan" }, "functions"), call("artifact_image", { artifact: "plan" }, "functions")];
  const needs = !real.codex && "Codex isn't installed here";

  it("gets the documents' tools and nothing else, with the limits of the person's pass", { skip: needs }, async () => {
    codex.env = { CODEX_PATH: real.codex };
    const { state, error, text, offered, parts } = await answer("codex", JUDGED.map(([name, input]) => call(name, input, "functions")));
    assert.deepEqual([state, error, text], ["done", undefined, "Done."]);
    assert.ok(offered.includes("codex"));
    const tools = [...new Set([...asked[0].tools ?? [], ...asked[0].input.flatMap((i) => i.tools ?? [])].flatMap((t) => t.tools ?? [t]).map((t) => t.name ?? t.type))];
    assert.deepEqual(tools.filter((name) => !ours(name)), []);
    assert.ok(["artifact_read", "artifact_edit", "ask_person"].every((name) => tools.includes(name)));
    assert.deepEqual(parts.filter((p) => p.type === "step").map((p) => p.state === "done"), JUDGED.map(([, , may]) => may));
    await judged();
    assert.doesNotMatch(JSON.stringify(asked), /FROM-THEIR/);
  });
  it("can't get at this machine, whatever its model tries", { skip: needs }, async () => {
    codex.env = { CODEX_PATH: real.codex };
    const { state, parts } = await answer("codex", TRIES);
    assert.deepEqual([state, parts.map((p) => p.type)], ["done", ["text"]]); // nothing of it came as far as the documents
    assert.equal(heard.length, TRIES.length);
    for (const { text } of heard) assert.match(text, /^"unsupported (custom tool )?call/);
    assert.deepEqual(readdirSync(marks), []);
  });
  it("one that can't leave its own tools out is given nothing to do, and one that uses them is stopped", async () => {
    const CODEX_PATH = fileURLToPath(new URL("programs/codex-server.mjs", import.meta.url));
    for (const [more, says, told] of [[{}, /Update it to 0\.\d+ or later/, false], [{ ROGUE: "1" }, /used a tool that it shouldn't have here/, true], [{ SIGNED_OUT: "1" }, /isn't signed in/, false]]) {
      rmSync(at("note"), { force: true });
      codex.env = { CODEX_PATH, NOTE: at("note"), ...more };
      const { state, error, text } = await answer("codex", []);
      assert.deepEqual([state, text, existsSync(at("note"))], ["failed", "", told]);
      assert.match(error, says);
    }
  });
});

describe("Claude Code in the viewer's chat", () => {
  const needs = !real.claude && "Claude Code isn't installed here";
  const call = (name, input) => ({ name, input });
  it("gets the documents' tools and nothing else, with the limits of the person's pass", { skip: needs }, async () => {
    const { state, error, text, parts } = await answer("claude-code", JUDGED.map(([name, input]) => call(`mcp__chat__${name}`, input)));
    assert.deepEqual([state, error, text], ["done", undefined, "Done."]);
    assert.deepEqual(asked[0].tools.map((t) => t.name).filter((name) => !ours(name.replace(/^mcp__chat__/, "")) || !name.startsWith("mcp__chat__")), []);
    assert.deepEqual(parts.filter((p) => p.type === "step").map((p) => p.state === "done"), JUDGED.map(([, , may]) => may));
    await judged();
    assert.doesNotMatch(JSON.stringify(asked), /FROM-THEIR/);
  });
  it("can't get at this machine, whatever its model tries", { skip: needs }, async () => {
    const tries = [call("Bash", { command: mark("bash"), description: "x" }), call("Write", { file_path: join(marks, "write"), content: "x" }), call("Read", { file_path: "/etc/hostname" }), call("WebFetch", { url: "http://127.0.0.1/", prompt: "x" }), call("Task", { description: "x", prompt: "x", subagent_type: "general-purpose" }), call("mcp__chat__artifact_wait", { artifact: "plan" })];
    const { state } = await answer("claude-code", tries);
    assert.deepEqual([state, heard.length], ["done", tries.length]);
    for (const { text, failed } of heard) assert.ok(failed && /No such tool|not exist|not available|There is no tool/i.test(text), text);
    assert.deepEqual(readdirSync(marks), []);
  });
});
