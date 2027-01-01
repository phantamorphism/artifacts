// Checks an app for Cell that is made with serveDesktop, for the repositories that have one: that the documents of the
// server it takes the place of come over as they are, with their history, and that it goes on from there. Cell isn't here.
// wrangler runs the same Worker with the bindings that app.json asks for, on the files that bring-over.mjs made.
//
//   await checkApp({ app: <folder with app.json>, server: <folder with the server's wrangler.jsonc>, fill, open })
//
// fill(client) makes documents, shared with everybody. open({ browser, page, until }), if given, looks at the app's own page.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Artifacts } from "../../dist/client.js";
import { bringOver } from "../../scripts/bring-over.mjs";
import { Browser, until } from "./browser.mjs";

const wrangler = fileURLToPath(new URL("../../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const json = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, ""));

async function start(config, port, state, vars = {}) {
  const env = { ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", X_LOCAL_EXPLORER: "false", X_LOCAL_OBSERVABILITY: "false" };
  const child = spawn(process.execPath, [wrangler, "dev", "--config", config, "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0", "--persist-to", state, "--show-interactive-dev-session=false", "--log-level", "warn", ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) break;
    if (await fetch(`${base}/view`).then((r) => r.ok, () => false)) return { base, log: () => log, stop: () => new Promise((r) => { child.once("exit", r); child.kill("SIGTERM"); }) };
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`the server didn't start:\n${log}`);
}

/** All there is to know about all documents: each version, each draft, every change with its hash, and who may do what. */
export async function everything(base, pass) {
  const get = async (path) => { const r = await fetch(`${base}/v1/${path}`, { headers: { authorization: `Bearer ${pass}` } }); return r.ok ? r.json() : { status: r.status }; };
  const [{ documents }, deleted, { folders }] = await Promise.all([get("documents?limit=1000"), get("documents?limit=1000&deleted=true"), get("folders")]), all = { list: documents, deleted: deleted.documents, folders };
  for (const { name, drafts } of documents) {
    const log = [];
    for (let after = 0; ;) { const { changes } = await get(`documents/${name}/log?drafts=true&after=${after}`); if (!changes.length) break; log.push(...changes); after = changes.at(-1).seq; }
    const mine = log.filter((c) => c.draft === "main").map((c) => c.seq);
    all[name] = {
      info: await get(`documents/${name}`), log, drafts: await Promise.all(drafts.map((d) => get(`documents/${encodeURIComponent(`${name}@${d}`)}/content`))),
      versions: await Promise.all([undefined, ...mine.slice(-30)].map((at) => get(`documents/${name}/content${at === undefined ? "" : `?at=${at}`}`))),
    };
  }
  return all;
}
const files = (folder) => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => [join(f.parentPath, f.name), createHash("sha256").update(readFileSync(join(f.parentPath, f.name))).digest("hex")]));

export async function checkApp({ app: folder, server, fill, open, port = 8790, say = (s) => console.log("ok", s) }) {
  const temp = mkdtempSync(join(tmpdir(), "artifacts-app-")), app = json(join(folder, "app.json")), state = join(temp, "server"), apps = join(temp, "apps");
  const { web } = app.workers, secret = randomBytes(32).toString("hex"), running = [];
  try {
    const old = await start(join(server, "wrangler.jsonc"), port, state, { ARTIFACTS_SECRET: secret, ARTIFACTS_CHAT: "off" }); running.push(old);
    const client = new Artifacts({ url: old.base, secret }), me = { id: "me", name: "Me" };
    await fill(client);
    const before = await everything(old.base, await client.passFor(me, { share: "manage" }));
    assert.ok(before.list.length > 0);
    // While the server is still up, as whoever does it will have it.
    mkdirSync(apps);
    await bringOver({ from: state, app: folder, apps });
    await running.pop().stop();
    const kept = files(state), done = await bringOver({ from: state, app: folder, apps, replace: true });
    assert.deepEqual(files(state), kept);
    assert.equal(done.documents, before.list.length);
    say("the documents are copied, also while the server runs, and its own files stay as they were");

    // app.json as wrangler puts it. The names say where the files are, so they have to be the right ones.
    const key = web.objects.Artifact.storageKey, name = key.slice(0, -"-Artifact".length), classes = Object.entries(web.objects);
    assert.equal(name, json(join(server, "wrangler.jsonc")).name);
    assert.equal(web.objects.ArtifactIndex.storageKey, `${name}-ArtifactIndex`);
    writeFileSync(join(temp, "wrangler.json"), JSON.stringify({
      name, main: resolve(folder, web.main), compatibility_date: app.compatibilityDate, compatibility_flags: web.compatibilityFlags, send_metrics: false,
      durable_objects: { bindings: Object.entries(web.bindings).filter(([, b]) => b.object).map(([name, b]) => ({ name, class_name: b.object })) },
      migrations: [{ tag: "v1", new_sqlite_classes: classes.map(([c]) => c) }],
    }));
    mkdirSync(join(temp, "app/v3"), { recursive: true });
    renameSync(done.to, join(temp, "app/v3/do"));
    const now = await start(join(temp, "wrangler.json"), port + 1, join(temp, "app")); running.push(now);
    const started = await fetch(`${now.base}/start`, { redirect: "manual" });
    assert.equal(started.status, 303, now.log());
    const pass = new URLSearchParams(new URL(started.headers.get("location"), now.base).hash.slice(1)).get("pass");
    assert.deepEqual(await everything(now.base, pass), before);
    say(`all ${before.list.length} are the same in the app, with every version, draft and hash, and no examples were added`);

    const ask = async (path, body) => (await fetch(`${now.base}/v1/documents/${path}`, { headers: { authorization: `Bearer ${pass}` }, ...(body && { method: "POST", body: JSON.stringify(body) }) })).json();
    const changed = before.list.map((d) => before[d.name]).find((d) => d.log.filter((c) => c.draft === "main").length > 1), { name: one, seq } = changed.info.document;
    assert.equal((await ask(`${one}/restore`, { version: changed.log[0].seq })).ok, true);
    assert.ok((await ask(one)).document.seq > seq);
    say("and the history goes on from there");
    if (open) {
      const browser = new Browser(), page = await browser.open(new URL(started.headers.get("location"), now.base).href);
      await open({ browser, page, until });
      assert.deepEqual(browser.blocked, []);
      assert.deepEqual(browser.errors, []);
      for (const p of browser.pages) { p.socket?.close(); p.window.close(); }
    }
  } finally {
    for (const s of running) await s.stop();
    rmSync(temp, { recursive: true, force: true });
  }
}
