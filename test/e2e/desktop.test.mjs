// The desktop app's own part, src/desktop.ts: the pass for its window, its secret and the examples. Cell
// isn't here, so nothing of its gate and its windows is tested, only that app.json fits the code and wrangler.jsonc.
import assert from "node:assert/strict";
import { accessSync, constants, readFileSync } from "node:fs";
import { request } from "node:http";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { start } from "./server.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8").replace(/^\s*\/\/.*$/gm, ""));
let server, desktop;
before(async () => {
  server = await start(fileURLToPath(root), 8794, "/view", ["--config", "test/desktop/wrangler.jsonc"]);
  desktop = server.base.replace("localhost", "127.0.0.1"); // where Cell opens its windows
});
after(() => server?.stop());

const opened = async () => {
  const response = await fetch(`${desktop}/start`, { redirect: "manual" });
  assert.equal(response.status, 303);
  return new URLSearchParams(new URL(response.headers.get("location"), desktop).hash.slice(1)).get("pass");
};
const list = async (pass) => (await (await fetch(`${desktop}/v1/documents`, { headers: { authorization: `Bearer ${pass}` } })).json()).documents;

describe("the desktop app", () => {
  it("hands its window a pass that may do everything, and has the examples in", async () => {
    const [one, two] = await Promise.all([opened(), opened()]); // two at once put them in once
    const documents = await list(one);
    assert.equal(documents.length, 6);
    assert.ok(documents.every((d) => d.role === "manage"));
    assert.equal((await list(two)).length, 6);
  });

  it("doesn't bring back an example that was deleted", async () => {
    const pass = await opened();
    await fetch(`${desktop}/v1/documents/market-plan`, { method: "DELETE", headers: { authorization: `Bearer ${pass}` } });
    assert.equal((await list(await opened())).length, 5);
  });

  // fetch() doesn't let a name be made up.
  const at = (host, path) => new Promise((done, fail) => {
    request({ host: "127.0.0.1", port: 8794, path, headers: { host } }, (r) => { r.resume(); done({ status: r.statusCode, location: r.headers.location, policy: r.headers["content-security-policy"] ?? "" }); }).on("error", fail).end();
  });
  const ancestors = ({ policy }) => /frame-ancestors ([^;]*)/.exec(policy)?.[1];

  it("opens in a browser too, at the name that Cell gives it, in a frame of Cell's own page and of nobody else's", async () => {
    for (const name of ["phantamorphism.artifacts.1a2b3c.cell.localhost", "phantamorphism.artifacts.feature-a.cell.localhost"]) {
      const started = await at(`${name}:4400`, "/start");
      assert.equal(started.status, 303, name);
      assert.match(started.location, /^\/#pass=/);
      assert.equal(ancestors(await at(`${name}:4400`, "/")), "'self' http://cell.localhost:4400");
    }
    assert.equal(ancestors(await at("127.0.0.1:8794", "/")), "'self'"); // its own window is no frame
  });

  it("is not at home at a name that only looks like it", async () => {
    for (const name of [
      "dev.example.other.1a2b3c.cell.localhost", // another app
      "cell.localhost", "1a2b3c.cell.localhost", "phantamorphism.artifacts.cell.localhost", // not an app's name
      "phantamorphism.artifacts.a.b.cell.localhost", "dev.phantamorphism.artifacts.1a2b3c.cell.localhost", "phantamorphism-artifacts.1a2b3c.cell.localhost",
      "phantamorphism.artifacts.1a2b3c.cell.localhost.example.com", "phantamorphism.artifacts.1a2b3c.cell.example.com", "phantamorphism.artifacts.1a2b3c.evilcell.localhost",
      "example.com", "192.168.1.2",
    ]) {
      const started = await at(name, "/start");
      assert.deepEqual([started.status, started.location], [403, undefined], name);
      assert.equal(ancestors(await at(name, "/")), "'self'", name);
    }
  });

  it("hands out nothing to what came through a proxy or a tunnel, whatever name it asks for", async () => {
    for (const [name, value] of [["x-forwarded-for", "203.0.113.7"], ["cf-ray", "8f1-JNB"], ["cdn-loop", "cloudflare"], ["cf-access-jwt-assertion", "x"], ["tailscale-user-login", "mia@example.com"]]) {
      const response = await fetch(`${desktop}/start`, { redirect: "manual", headers: { [name]: value } });
      assert.deepEqual([response.status, response.headers.get("location")], [403, null], name);
    }
  });

  it("opens without a name when nothing can tell it", async () => {
    const { sub, name } = JSON.parse(Buffer.from((await opened()).split(".")[1], "base64url"));
    assert.deepEqual([sub, name], ["me", "Me"]);
  });

  it("hands out nothing at any other address, such as on the web", async () => {
    const response = await fetch(`${server.base}/start`, { redirect: "manual" });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("location"), null);
    assert.equal((await fetch(`${server.base}/v1/documents`)).status, 401);
  });

  it("lets Cell open the folder with pictures and nothing else, and a picture there asks for its own key", async () => {
    assert.deepEqual(read("app.json").public, ["/files/"]);
    const pass = await opened(), headers = { authorization: `Bearer ${pass}` };
    const asked = await fetch(`${desktop}/v1/tools/artifact_image`, { method: "POST", headers, body: JSON.stringify({ artifact: "market-tasks" }) });
    const address = /"(http[^"]+)"/.exec((await asked.json()).text)[1];
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const id = /image:(\w+)/.exec(await (await fetch(address, { method: "POST", body: png })).text())[1];
    // Who has the address but not the key, such as another program on this computer.
    for (const query of ["", "?k=", "?k=x", `?k=${"A".repeat(22)}`, `?k=${pass}`]) assert.equal((await fetch(`${desktop}/files/main/market-tasks/${id}${query}`)).status, 404, query);
    for (const path of ["/files/", "/files/main/", "/files/main/market-tasks", "/files//start", "/files/start"]) assert.equal((await fetch(desktop + path, { redirect: "manual" })).status, 404, path);
  });

  it("has an app.json that asks for what the server of npm start has", () => {
    const app = read("app.json"), cloudflare = read("wrangler.jsonc"), { web } = app.workers;
    assert.equal(app.version, read("package.json").version);
    assert.equal(app.compatibilityDate, cloudflare.compatibility_date);
    assert.deepEqual(web.compatibilityFlags, cloudflare.compatibility_flags);
    for (const { name, class_name } of cloudflare.durable_objects.bindings) assert.deepEqual(web.bindings[name], { object: class_name });
    for (const { new_sqlite_classes } of cloudflare.migrations) for (const name of new_sqlite_classes) assert.ok(web.objects[name], name);
    // The chat's helper is a file that is there and may be run, and the binding leads to it.
    const { service } = web.bindings.CHAT_HELPER;
    accessSync(new URL(app.services[service].command[0], root), constants.X_OK);
    assert.equal(app.access, undefined); // only its own windows, because /start asks nobody who they are
  });
});
