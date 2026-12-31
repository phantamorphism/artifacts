// The desktop app's own part, src/desktop.ts: the pass for its window, its secret and the examples. workerd-desktop
// isn't here, so nothing of its gate and its windows is tested, only that app.json fits the code and wrangler.jsonc.
import assert from "node:assert/strict";
import { accessSync, constants, readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { start } from "./server.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8").replace(/^\s*\/\/.*$/gm, ""));
let server, desktop;
before(async () => {
  server = await start(fileURLToPath(root), 8794, "/view", ["--config", "test/desktop/wrangler.jsonc"]);
  desktop = server.base.replace("localhost", "127.0.0.1"); // where workerd-desktop opens its windows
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

  it("hands out nothing at any other address, such as on the web", async () => {
    const response = await fetch(`${server.base}/start`, { redirect: "manual" });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("location"), null);
    assert.equal((await fetch(`${server.base}/v1/documents`)).status, 401);
  });

  it("has an app.json that asks for what the server of npm start has", () => {
    const app = read("app.json"), cloudflare = read("wrangler.jsonc"), { web } = app.workers;
    assert.equal(app.version, read("package.json").version);
    assert.equal(app.compatibilityDate, cloudflare.compatibility_date);
    assert.deepEqual(web.compatibilityFlags, cloudflare.compatibility_flags);
    for (const { name, class_name } of cloudflare.durable_objects.bindings) assert.deepEqual(web.bindings[name], { object: class_name });
    for (const { new_sqlite_classes } of cloudflare.migrations) for (const name of new_sqlite_classes) assert.ok(web.objects[name], name);
    // The chat's helper is a file that is there and may be run, and the binding leads to it.
    const { service } = web.bindings.ARTIFACTS_CHAT_HELPER;
    accessSync(new URL(app.services[service].command[0], root), constants.X_OK);
    assert.equal(app.access, undefined); // only its own windows, because /start asks nobody who they are
  });
});
