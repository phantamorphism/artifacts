// The helper, with programs that play Claude Code and Codex: who gets in, what they get, and that nothing stays behind.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { request as ask } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { startHelper } from "../../dist/helper.js";

const secret = "only-for-tests-only-for-tests-only-for-tests";
const programs = fileURLToPath(new URL("./programs", import.meta.url)), dist = fileURLToPath(new URL("../../dist/helper.js", import.meta.url));
const { signPass, helperKey } = await build({ entryPoints: [fileURLToPath(new URL("../../src/pass.ts", import.meta.url))], bundle: true, format: "esm", write: false }).then(({ outputFiles }) => import(`data:text/javascript,${encodeURIComponent(outputFiles[0].text)}`));
const folder = mkdtempSync(join(tmpdir(), "helper-test-")), at = (name) => join(folder, name);
process.env.PATH = [programs, process.env.PATH].join(delimiter);
process.env.CLAUDECODE = "1"; process.env.CLAUDE_CODE_SESSION_ID = "outer"; process.env.CLAUDE_CODE_OAUTH_TOKEN = "kept";

let helper;
before(async () => { helper = await startHelper({ secret }); });
after(async () => { await helper.stop(); rmSync(folder, { recursive: true }); });
beforeEach(() => { for (const name of readdirSync(folder)) rmSync(at(name), { recursive: true }); });

const pass = (key = helperKey(secret), kind = "system", seconds = 60) => signPass(key, { sub: "server", kind }, seconds);
const call = async (path, body, { headers = {}, signal, to = helper, token } = {}) => fetch(`${to.address}${path}`, { method: body ? "POST" : "GET", body: body && JSON.stringify(body), headers: { authorization: `Bearer ${token ?? await pass()}`, ...headers }, signal });
const TOOLS = [{ name: "artifact_read", description: "Read", input_schema: { type: "object" } }];
const wanted = (plan, more = {}) => ({ cli: "claude-code", system: "Be good", prompt: `Something\n\nThey write:\n${JSON.stringify(plan)}`, tools: TOOLS, ...more });
/** Runs a program to its end, and answers its calls. */
const run = async (plan, more, results = {}) => {
  const response = await call("/run", wanted(plan, more)), said = [];
  assert.equal(response.status, 200);
  for await (const line of lines(response.body)) {
    said.push(line);
    if (line.call) await call("/result", { run: line.call.run, id: line.call.id, text: `${line.call.name} ${JSON.stringify(line.call.input)}`, failed: false, ...results });
  }
  return said;
};
async function* lines(body) { let rest = ""; for await (const part of body.pipeThrough(new TextDecoderStream())) { const all = (rest + part).split("\n"); rest = all.pop(); for (const line of all) if (line) yield JSON.parse(line); } }
const until = async (ok, what) => { for (let i = 0; i < 400; i++) { const found = await ok(); if (found) return found; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`waited ten seconds for ${what}`); };
const alive = (pid) => { try { process.kill(pid, 0); return !/^\d+ \(.*\) Z/.test(readStat(pid)); } catch { return false; } };
const readStat = (pid) => { try { return readFileSync(`/proc/${pid}/stat`, "utf8"); } catch { return ""; } };
const noted = (name) => until(() => existsSync(at(name)) && readFileSync(at(name), "utf8"), name).then(JSON.parse);

describe("who gets in", () => {
  it("only a server that has the secret", async () => {
    assert.deepEqual(await (await call("/")).json(), { found: ["claude-code", "codex"] });
    for (const token of ["", "x", await pass(helperKey("x".repeat(40))), await pass(secret), await pass(helperKey(secret), "person"), await pass(helperKey(secret), "system", -60)]) for (const [path, body] of [["/"], ["/run", wanted({ note: at("ran") })], ["/result", { run: "x" }]]) assert.equal((await call(path, body, { token: token || "-" })).status, 401);
    assert.equal(existsSync(at("ran")), false);
    await assert.rejects(startHelper({ secret: "short" }), /at least 32/);
    await assert.rejects(startHelper({}), /at least 32/);
  });
  it("no web page, not even with a signed request, and not under another name", async () => {
    for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }, { "sec-fetch-site": "cross-site" }]) assert.equal((await call("/run", wanted({ note: at("ran") }), { headers })).status, 403);
    const { port } = new URL(helper.address), token = await pass();
    const status = await new Promise((resolve, reject) => ask({ host: "127.0.0.1", port, path: "/", headers: { host: "evil.example", authorization: `Bearer ${token}` } }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject).end());
    assert.equal(status, 403);
    const asked = await fetch(`${helper.address}/run`, { method: "OPTIONS", headers: { "access-control-request-method": "POST" } });
    assert.equal(asked.headers.get("access-control-allow-origin"), null);
    assert.equal(existsSync(at("ran")), false);
  });
  it("what isn't a request starts nothing", async () => {
    for (const body of [{}, wanted({}, { cli: "sh" }), wanted({}, { cli: "constructor" }), wanted({}, { tools: "all" }), wanted({}, { model: ["--x"] })]) assert.equal((await call("/run", body)).status, 400);
    assert.equal((await call("/result", { run: "x", id: "y" })).status, 404);
    assert.equal((await call("/elsewhere")).status, 404);
  });
  it("on a Unix socket, whoever may open the file, which is only this user", async () => {
    const own = await startHelper({ socket: at("sock") });
    assert.equal(statSync(at("sock")).mode & 0o777, 0o600);
    const found = await new Promise((resolve, reject) => ask({ socketPath: at("sock"), path: "/" }, async (r) => { let text = ""; for await (const part of r) text += part; resolve(JSON.parse(text)); }).on("error", reject).end());
    assert.deepEqual(found, { found: ["claude-code", "codex"] });
    await own.stop();
    assert.equal(existsSync(at("sock")), false);
  });
});

describe("what a program gets", () => {
  it("the documents' tools, and what it says and calls goes to the server", async () => {
    const said = await run({ calls: [["artifact_read", { artifact: "plan" }], ["rm", {}]] });
    assert.deepEqual(said.map((s) => Object.keys(s)[0]), ["call", "text", "text", "end"]);
    assert.deepEqual([said[0].call.name, said[0].call.input], ["artifact_read", { artifact: "plan" }]);
    assert.equal(said[1].text, 'artifact_read {"artifact":"plan"}');
    assert.match(said[2].text, /^refused: There is no tool called rm/); // and nobody was asked
    assert.equal((await run({ calls: [["artifact_read", {}]] }, {}, { failed: true, text: "No." }))[1].text, "failed: No.");
    assert.deepEqual((await run({ calls: [["artifact_read", {}]] }, { cli: "codex" })).slice(1), [{ text: "artifact_read {}", whole: true }, { end: true }]);
  });
  it("an empty folder of its own, none of its own tools, and nothing of the program around the helper", async () => {
    await run({ note: at("note") }, { model: "some-model" });
    const { args, env, cwd, files, url, headers } = await noted("note");
    const value = (name) => args[args.indexOf(name) + 1];
    assert.deepEqual([value("--tools"), value("--permission-mode"), value("--allowedTools"), value("--model"), value("--system-prompt")], ["", "dontAsk", "mcp__artifacts", "some-model", "Be good"]);
    for (const flag of ["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]) assert.ok(args.includes(flag), flag);
    assert.match(value("--settings"), /"disableAllHooks":true/);
    assert.deepEqual([env.CLAUDECODE, env.CLAUDE_CODE_SESSION_ID, env.CLAUDE_CODE_OAUTH_TOKEN, env.ARTIFACTS_SECRET], [undefined, undefined, "kept", undefined]);
    assert.deepEqual(files, []);
    assert.ok(!args.join(" ").includes(headers.authorization.slice(7))); // others on this machine can see the arguments
    await until(() => !existsSync(cwd), "its folder to go");
    assert.equal((await fetch(url, { method: "POST", headers, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })).status, 401); // the run is over
  });
  it("the tools' address answers nobody without the key of a run", async () => {
    const stop = new AbortController();
    const running = call("/run", wanted({ note: at("note"), wait: true }), { signal: stop.signal });
    const { url, headers } = await noted("note"), list = { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' };
    assert.equal((await fetch(url, { ...list, headers })).status, 200);
    for (const other of [{}, { authorization: "Bearer x" }, { authorization: `Bearer ${await pass()}` }, { ...headers, origin: "https://evil.example" }]) assert.equal((await fetch(url, { ...list, headers: other })).status, 401);
    await running; stop.abort();
  });
  it("one that has more than that is stopped", async () => {
    const [{ error }] = await run({ alsoHas: ["Bash"], note: at("note"), wait: true });
    assert.match(error, /tools that it shouldn't have here \(Bash\)/);
    const [codex] = await run({ shell: true }, { cli: "codex" });
    assert.match(codex.error, /shouldn't have here/);
  });
  it("errors are said in words", async () => {
    assert.match((await run({ error: "Not logged in · Please run /login" }))[0].error, /isn't signed in on this machine\. Run claude in a terminal/);
    assert.match((await run({ error: "You've hit your limit" }))[0].error, /Claude Code: You've hit your limit/);
    assert.match((await run({ error: "no such model" }, { cli: "codex" }))[0].error, /Codex: no such model/);
    assert.match((await run({ crash: true }))[0].error, /something broke/);
  });
});

describe("nothing stays behind", () => {
  /** Starts a program that waits, with one of its own that waits too, and says which. */
  const waiting = async (to, more = {}) => {
    const stop = new AbortController();
    const response = await call("/run", wanted({ note: at("note"), child: at("child"), wait: true, ...more }), { to, signal: stop.signal });
    const { pid } = await noted("note"), child = Number(await until(() => existsSync(at("child")) && readFileSync(at("child"), "utf8"), "its child"));
    assert.ok(alive(pid) && alive(child));
    return { stop: () => stop.abort(), response, gone: () => until(() => !alive(pid) && !alive(child), "both to end") };
  };
  it("when the server hangs up", async () => { const w = await waiting(helper); w.stop(); await w.gone(); });
  it("also one that doesn't want to end", async () => { const w = await waiting(helper, { stubborn: true }); w.stop(); await w.gone(); });
  it("when the helper is stopped", async () => {
    const own = await startHelper({ secret }), w = await waiting(own);
    const rest = Array.fromAsync(lines(w.response.body));
    await own.stop();
    await w.gone();
    assert.match((await rest).at(-1).error, /was stopped/);
  });
  const program = async () => {
    const child = spawn(process.execPath, [dist], { env: { ...process.env, ARTIFACTS_SECRET: secret }, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (text) => { out += text; });
    const [ready, said] = await until(() => out.split("\n").length > 2 && out.split("\n"), "the helper");
    assert.equal(ready, "ready");
    return { child, own: JSON.parse(said), ended: new Promise((r) => child.on("exit", r)) };
  };
  it("when the process with the helper in it is killed", async () => { const { child, own, ended } = await program(); const w = await waiting(own); child.kill("SIGKILL"); await ended; await w.gone(); });
  it("when whoever started the helper is gone, so its stdin closes", async () => { const { child, own, ended } = await program(); const w = await waiting(own); child.stdin.end(); await ended; await w.gone(); });
  it("and there are never more than four at once", async () => {
    const all = await Promise.all(Array.from({ length: 4 }, async () => { const stop = new AbortController(); return { stop, response: await call("/run", wanted({ wait: true }), { signal: stop.signal }) }; }));
    const fifth = await call("/run", wanted({}));
    assert.deepEqual([fifth.status, /Try again/.test((await fifth.json()).text)], [429, true]);
    for (const { stop } of all) stop.abort();
    await until(async () => { const r = await call("/run", wanted({})); await r.text(); return r.status === 200; }, "room for another");
  });
});
