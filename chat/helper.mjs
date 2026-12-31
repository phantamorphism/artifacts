// Runs Claude Code or Codex for a server that can't start programs itself, such as a Worker. For Node, on the machine where
// those programs are installed and signed in.
//
// Who can use it: only a server with the same ARTIFACTS_SECRET. It listens on this machine only, and every request has to
// be signed. On a Unix socket it can do without: that is a file which only the same user can open, and no web page. What a program can do: call the documents' tools, which the server runs with the access of the person who
// asks. Its own tools are off, it starts in an empty folder, and it can't reach this machine's files. So a document that
// talks a model into something gets no further than that person's documents.
//
//   import { startHelper } from "artifacts/helper";
//   const helper = await startHelper({ secret });     // helper.address is for ARTIFACTS_CHAT_HELPER
//
// Or as a program: ARTIFACTS_SECRET=… node helper.js [--port 8790 | --socket /path]. It says "ready", then where it is and
// what it found, and ends when its stdin does. That is how workerd-desktop wants its services, see app.json.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { accessSync, chmodSync, constants, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { helperKey, openPass } from "../src/pass";
import { leashed } from "./leash.mjs";

export { leashed };

const MAX = { body: 3_000_000, runs: 4 };
/** A program that says nothing for this long is stuck. */
const SILENCE_MS = 10 * 60_000;

// ---- The programs ----------------------------------------------------------------------------------------

/** A line of what a program writes, as JSON, comes to { text }, { end }, { error }, or nothing. */
const CLIS = {
  "claude-code": {
    command: "claude", name: "Claude Code",
    env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", DISABLE_AUTOUPDATER: "1", ENABLE_TOOL_SEARCH: "false" },
    args: ({ system, model, url }) => ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--no-session-persistence",
      "--system-prompt", system, ...(model ? ["--model", model] : []),
      // None of its own tools, no servers, hooks or skills of whoever uses this machine. Only the documents.
      "--tools", "", "--strict-mcp-config", "--mcp-config", JSON.stringify({ mcpServers: { artifacts: { type: "http", url, headers: { Authorization: "Bearer ${ARTIFACTS_RUN}" } } } }),
      "--allowedTools", "mcp__artifacts", "--permission-mode", "dontAsk", "--disable-slash-commands", "--settings", '{"disableAllHooks":true}'],
    read(m) {
      if (m.type === "system" && m.subtype === "init") {
        // It says itself what it has. If that is ever more than the documents, it doesn't go on.
        const more = (m.tools ?? []).filter((t) => !t.startsWith("mcp__artifacts__"));
        if (more.length) return { error: `Claude Code has tools that it shouldn't have here (${more.slice(0, 3).join(", ")}), so it was stopped.` };
        if (m.mcp_servers?.some((s) => s.name === "artifacts" && s.status === "failed")) return { error: "Claude Code couldn't reach the documents' tools." };
      }
      if (m.type === "stream_event" && !m.parent_tool_use_id && m.event?.type === "content_block_delta" && m.event.delta?.type === "text_delta") return { text: m.event.delta.text };
      if (m.type === "result") return m.is_error || m.subtype !== "success" ? { error: String(m.result || m.errors?.join(" ") || `Claude Code stopped early (${m.subtype}).`) } : { end: true };
    },
  },
  codex: {
    command: "codex", name: "Codex",
    env: {},
    args: ({ system, model, url }) => {
      const off = ["shell_tool", "unified_exec", "view_image", "apps", "multi_agent", "memories", "hooks", "plugins", "remote_plugin", "browser_use", "browser_use_external", "computer_use", "image_generation", "goals", "daemon_auto_start", "daemon_updates"];
      const settings = { ...Object.fromEntries(off.map((f) => [`features.${f}`, false])), web_search: "disabled", "agents.enabled": false, "skills.include_instructions": false, "skills.bundled.enabled": false,
        approval_policy: "never", project_doc_max_bytes: 0, developer_instructions: system,
        "mcp_servers.artifacts.url": url, "mcp_servers.artifacts.bearer_token_env_var": "ARTIFACTS_RUN", "mcp_servers.artifacts.default_tools_approval_mode": "approve", "mcp_servers.artifacts.required": true };
      // A string in JSON is a string in TOML too. Its own settings file is left out, because that can bring other servers and tools.
      return ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only", ...(model ? ["--model", model] : []),
        ...Object.entries(settings).flatMap(([key, value]) => ["-c", `${key}=${JSON.stringify(value)}`]), "-"];
    },
    read(m) {
      if (/^item\./.test(m.type) && ["command_execution", "file_change", "web_search"].includes(m.item?.type)) return { error: "Codex used a tool that it shouldn't have here, so it was stopped." };
      // It says a paragraph at a time.
      if (m.type === "item.completed" && m.item?.type === "agent_message" && m.item.text) return { text: m.item.text, whole: true };
      if (m.type === "turn.failed") return { error: String(m.error?.message ?? "Codex couldn't answer.") };
      if (m.type === "turn.completed") return { end: true };
    },
  },
};

/** Where programs often are when whoever started this has a short PATH, such as an app on a Mac. */
const PLACES = [join(homedir(), ".local/bin"), join(homedir(), ".claude/local"), "/opt/homebrew/bin", "/usr/local/bin"];
const path = () => [...new Set([...(process.env.PATH ?? "").split(delimiter), ...PLACES].filter(Boolean))];
function programOf(cli) {
  for (const folder of path()) for (const ending of process.platform === "win32" ? [".exe"] : [""]) {
    const file = join(folder, CLIS[cli].command + ending);
    try { accessSync(file, constants.X_OK); if (statSync(file).isFile()) return file; } catch { /* not here */ }
  }
  return null;
}
const foundHere = () => Object.keys(CLIS).filter(programOf);

/** What a program needs of this process's environment. When this runs inside Claude Code, what that one says to its own children isn't for this one. */
function environment(own) {
  const env = { ...process.env, PATH: path().join(delimiter), ...own };
  for (const name of Object.keys(env)) if (name === "CLAUDECODE" || name === "ARTIFACTS_SECRET" || (/^CLAUDE_CODE_/.test(name) && !(name in own) && !/^CLAUDE_CODE_(OAUTH_|USE_|SKIP_|API_|CLIENT_|CERT_)/.test(name))) delete env[name];
  for (const name of ["NO_PROXY", "no_proxy"]) env[name] = [env[name], "127.0.0.1"].filter(Boolean).join(",");
  return env;
}

/** The person can do something about some errors, so those are said in words. */
function explained(cli, text) {
  const { name, command } = CLIS[cli];
  if (/not logged in|please run \/login|log ?in again|sign ?in again|401 unauthorized|invalid api key|oauth token/i.test(text)) return `${name} isn't signed in on this machine. Run ${command} in a terminal, sign in, and try again.`;
  return `${name}: ${text.trim().slice(0, 300)}`;
}

// ---- The helper ------------------------------------------------------------------------------------------

export async function startHelper({ secret, port = 0, socket }) {
  const key = secret || !socket ? helperKey(secret) : null;
  /** What is going on at the moment, by its ID. */
  const runs = new Map();

  /** For the server: what is here, a run, and the result of a tool. */
  const front = createServer((request, response) => handle(request, response, async () => {
    // A web page can send a request to this machine. It can't sign one, and a browser says where it comes from.
    if (request.headers.origin || request.headers["sec-fetch-site"]) return say(response, 403, { text: "This isn't for browsers." });
    if (!socket && !local(request.headers.host, front.address().port)) return say(response, 403, { text: "This is only for this machine." });
    const pass = key && await openPass(key, bearer(request)).catch(() => null);
    if (key && pass?.kind !== "system") return say(response, 401, { text: "The helper doesn't know this server. Both need the same ARTIFACTS_SECRET." });
    const at = `${request.method} ${request.url}`;
    if (at === "GET /") return say(response, 200, { found: foundHere() });
    if (at === "POST /run") return start(await read(request), response);
    if (at === "POST /result") {
      const { run, id, text, failed } = await read(request);
      const call = runs.get(run)?.calls.get(id);
      if (!call) return say(response, 404, { text: "Nobody waits for this." });
      runs.get(run).calls.delete(id);
      call({ content: [{ type: "text", text: String(text) }], isError: failed === true });
      return say(response, 200, {});
    }
    say(response, 404, { text: "There is no such address." });
  }));

  /** For the programs: the tools over MCP. Each run has a key of its own, which is worth nothing when the run is over. */
  const tools = createServer((request, response) => handle(request, response, async () => {
    const run = local(request.headers.host, tools.address().port) && !request.headers.origin && [...runs.values()].find((r) => same(r.key, bearer(request)));
    if (!run) return say(response, 401, {});
    if (request.method !== "POST") { response.writeHead(405, { allow: "POST" }).end(); return; }
    const m = await read(request);
    if (m.id === undefined || m.id === null) { response.writeHead(202).end(); return; }
    const reply = (more) => say(response, 200, { jsonrpc: "2.0", id: m.id, ...more });
    if (m.method === "initialize") return reply({ result: { protocolVersion: typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "artifacts", version: "1" } } });
    if (m.method === "ping") return reply({ result: {} });
    if (m.method === "tools/list") return reply({ result: { tools: run.tools.map(({ name, description, input_schema }) => ({ name, description, inputSchema: input_schema })) } });
    if (m.method !== "tools/call") return reply({ error: { code: -32601, message: "There is no such method." } });
    const { name, arguments: input = {} } = m.params ?? {};
    if (!run.tools.some((t) => t.name === name)) return reply({ error: { code: -32602, message: `There is no tool called ${name}.` } });
    const id = randomUUID();
    const result = new Promise((resolve) => run.calls.set(id, resolve));
    run.write({ call: { run: run.id, id, name, input } });
    reply({ result: await result });
  }));

  function start({ cli, system, prompt, tools: list, model }, response) {
    if (!Object.hasOwn(CLIS, cli) || typeof system !== "string" || typeof prompt !== "string" || !Array.isArray(list) || !["string", "undefined"].includes(typeof model)) return say(response, 400, { text: "This is not a request for a run." });
    const command = programOf(cli);
    if (!command) return say(response, 409, { text: `${CLIS[cli].name} isn't installed on this machine any more.` });
    if (runs.size >= MAX.runs) return say(response, 429, { text: `${MAX.runs} answers are being worked on already. Try again when one is done.` });

    const id = randomUUID(), run = { id, key: randomBytes(32).toString("hex"), tools: list, calls: new Map() };
    const folder = mkdtempSync(join(tmpdir(), "artifacts-chat-"));
    let over = false, silence, errors = "";
    const child = leashed(command, CLIS[cli].args({ system, model, url: `http://127.0.0.1:${tools.address().port}/` }), { cwd: folder, env: { ...environment(CLIS[cli].env), ARTIFACTS_RUN: run.key }, stdio: "pipe", input: prompt });
    run.write = (value) => { if (!over) response.write(`${JSON.stringify(value)}\n`); };
    run.ended = new Promise((resolve) => child.on("close", () => { rmSync(folder, { recursive: true, force: true }); resolve(); }));
    /** Lets go of the leash, which ends the program and everything it started. */
    run.finish = (last) => {
      if (over) return;
      if (last) run.write(last);
      over = true;
      clearTimeout(silence);
      runs.delete(id);
      for (const call of run.calls.values()) call({ content: [{ type: "text", text: "Stopped." }], isError: true });
      response.end();
      child.stdin.end();
    };
    const listen = () => { clearTimeout(silence); silence = setTimeout(() => run.finish({ error: `${CLIS[cli].name} hasn't said anything for ten minutes, so it was stopped.` }), SILENCE_MS); };
    runs.set(id, run);
    response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
    response.flushHeaders();
    response.on("close", () => run.finish());
    listen();
    createInterface({ input: child.stdout }).on("line", (line) => {
      listen();
      let m;
      try { m = JSON.parse(line); } catch { return; }
      const said = CLIS[cli].read(m);
      if (!said) return;
      if (said.text) run.write(said); else run.finish(said.error ? { error: explained(cli, said.error) } : said);
    });
    child.stderr.setEncoding("utf8").on("data", (text) => { errors = (errors + text).slice(-2000); });
    child.on("error", (e) => run.finish({ error: explained(cli, e.message) }));
    child.on("close", () => run.finish({ error: explained(cli, errors.trim().split("\n").at(-1) || "It ended without an answer.") }));
  }

  const on = (server, ...where) => new Promise((resolve, reject) => server.once("error", reject).listen(...where, () => { server.off("error", reject); resolve(); }));
  await on(tools, 0, "127.0.0.1");
  try { await on(front, ...(socket ? [socket] : [port, "127.0.0.1"])); if (socket) chmodSync(socket, 0o600); } catch (e) { tools.close(); throw e; }
  return {
    address: socket ? `unix:${socket}` : `http://127.0.0.1:${front.address().port}`,
    found: foundHere(),
    async stop() {
      const all = [...runs.values()];
      for (const run of all) run.finish({ error: "The helper was stopped." });
      for (const server of [front, tools]) { server.close(); server.closeAllConnections(); }
      await Promise.all(all.map((run) => run.ended));
    },
  };
}

// ---- Small things ----------------------------------------------------------------------------------------

const bearer = (request) => /^Bearer (\S+)$/i.exec(request.headers.authorization ?? "")?.[1] ?? "";
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** A page can give its own domain this machine's address. Then the name in the request is still that domain. */
const local = (host, port) => [`127.0.0.1:${port}`, `localhost:${port}`].includes(host);
const say = (response, status, value) => { response.writeHead(status, { "content-type": "application/json", "x-content-type-options": "nosniff" }).end(JSON.stringify(value)); };

class Refused extends Error {}
async function read(request) {
  const parts = [];
  let size = 0;
  for await (const part of request) { if ((size += part.length) > MAX.body) throw new Refused("This is too much."); parts.push(part); }
  try { const m = JSON.parse(Buffer.concat(parts).toString("utf8")); if (m && typeof m === "object") return m; } catch { /* below */ }
  throw new Refused("This is not JSON.");
}
async function handle(request, response, answer) {
  try { await answer(); } catch (e) {
    if (response.headersSent) response.end(); else say(response, e instanceof Refused ? 400 : 500, { text: e instanceof Refused ? e.message : "The helper has a problem." });
    if (!(e instanceof Refused)) console.error(e);
  }
}

// ---- As a program ----------------------------------------------------------------------------------------

const real = (file) => { try { return realpathSync(file); } catch { return file; } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const value = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
  const helper = await startHelper({ secret: process.env.ARTIFACTS_SECRET, port: Number(value("--port") ?? 0), socket: value("--socket") }).catch((e) => { console.error(e.message); process.exit(1); });
  console.log("ready");
  console.log(JSON.stringify({ address: helper.address, found: helper.found }));
  const end = () => helper.stop().then(() => process.exit(0));
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, end);
  process.stdin.on("end", end).on("close", end).on("error", end).resume();
}
