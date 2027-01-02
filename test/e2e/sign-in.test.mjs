// Signing in, in a browser, with a stand-in for Cloudflare Access in front of a real server. Its documents are a copy of what
// an older version wrote, when there was no sign-in: they have to stay whose they were.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Artifacts } from "../../dist/client.js";
import { standIn } from "../../scripts/access-stand-in.mjs";
import { secret } from "../../scripts/dev.mjs";
import { Browser, until } from "./browser.mjs";
import { buttonsOf, nameOf, pickIn } from "../page.mjs";
import { start } from "./server.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url)), PORT = 8796;
const MIA = { sub: "7335d417-61da-459d-899c-0a01c76a2f94", email: "mia@example.com", name: "Mia Jansen" }, LEO = { sub: "0c1f7a52-93be-4f0e-8d5a-5b1f6f2f2a10", email: "leo@example.com" };
/** ARTIFACTS_BEFORE: a folder with an older version in it, ready to run. Without one, this version writes the documents, with no sign-in. */
const older = process.env.ARTIFACTS_BEFORE ?? root, kept = mkdtempSync(join(tmpdir(), "artifacts-before-"));
let server, access, artifacts, was;

before(async () => {
  const first = await start(older, PORT, "/view", ["--var", `ARTIFACTS_SECRET:${secret}`], kept);
  const host = new Artifacts({ url: first.base, secret }), me = host.as({ id: "me", name: "Me" }), claude = host.as({ agent: "claude", name: "Claude", for: { id: "me", name: "Me" } });
  await me.create({ name: "plan", type: "html", title: "Plan", content: "<article><h1>Plan</h1><p>One.</p></article>" });
  await claude.call("artifact_read", { artifact: "plan" });
  await claude.call("artifact_edit", { artifact: "plan", old_string: "One", new_string: "Two" });
  await host.create({ name: "shared", type: "sheet", title: "Shared", access: { everyone: "view", members: { "user:42": "edit" } } });
  await host.create({ name: "private", type: "html", title: "Private", access: { members: { "user:42": "manage" } } });
  was = { plan: await host.changes("plan"), heads: await Promise.all(["plan", "shared", "private"].map(async (n) => (await host.get(n)).head)), access: (await host.get("shared")).access };
  await first.stop();

  access = await standIn({ server: `http://127.0.0.1:${PORT}`, people: [MIA, LEO] });
  server = await start(root, PORT, "/view", ["--var", `ARTIFACTS_SECRET:${secret}`, "--var", `ARTIFACTS_ACCESS_TEAM:${access.team}`, "--var", `ARTIFACTS_ACCESS_AUD:${access.audience}`], kept);
  artifacts = new Artifacts({ url: server.base, secret });
});
after(async () => { access?.stop(); await server?.stop(); rmSync(kept, { recursive: true, force: true }); });

/** A browser with the cookie that Access leaves behind, as somebody. */
const signedIn = async (who) => {
  const browser = new Browser(), r = await fetch(`${access.app}/cdn-cgi/access/authorized?as=${who}&to=/v1/sign-in`, { redirect: "manual" });
  const [name, value] = r.headers.get("set-cookie").split(";")[0].split("=");
  browser.cookies.set(name, value);
  return browser;
};
const text = (page, selector) => page.window.document.querySelector(selector)?.textContent ?? null;
const rows = (page) => [...page.window.document.querySelectorAll("#list a.ui-item .ui-item-text")].map((e) => e.textContent).sort();
const swap = async (browser) => JSON.parse(atob((await (await browser.fetch(`${access.app}/v1/sign-in`, { method: "POST" })).json()).pass.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

describe("signing in", () => {
  it("somebody who isn't sees that, and no documents", async () => {
    const browser = new Browser(), page = await browser.open(`${access.app}/`);
    await until(() => text(page, "#sign-in"));
    assert.match(text(page, "#sign-in"), /Sign in to see your documents/);
    assert.deepEqual([text(page, "#sign-in [role=alert]"), rows(page)], [null, []]);
    browser.close();
  });
  it("somebody who is sees their name and what is open to them, and hands over no password or cookie", async () => {
    const browser = await signedIn(0), page = await browser.open(`${access.app}/`);
    await until(() => text(page, "#you .ui-item-text") === "Mia Jansen");
    await until(() => rows(page).length === 1);
    assert.deepEqual(rows(page), ["Shared"]); // shared with everyone in the space. What is only "me"'s or 42's isn't there
    assert.equal(text(page, "#sign-in"), null);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(browser.blocked, []);
    browser.close();
  });
  it("a link with a pass in it opens as before, without asking anybody to sign in", async () => {
    const browser = new Browser(), page = await browser.open((await artifacts.link({ id: "42", name: "Ann" })).replace(server.base, access.app));
    await until(() => rows(page).length === 2);
    assert.deepEqual([rows(page), text(page, "#sign-in")], [["Private", "Shared"], null]);
    browser.close();
  });
  it("another site's page, in the same browser, gets nothing", async () => {
    const browser = await signedIn(0), cookie = [...browser.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const r = await fetch(`${access.app}/v1/sign-in`, { method: "POST", headers: { cookie, origin: "https://evil.example", "sec-fetch-site": "cross-site" } });
    assert.equal(r.status, 403);
  });
  it("nobody gets past by bringing a token of their own to the server itself", async () => {
    const forged = access.token({ ...access.claimsOf(MIA), sub: "x" }).replace(/\.[^.]+$/, ".AAAA"), real = access.token(access.claimsOf(MIA)), ask = (at, token) => fetch(`${at}/v1/sign-in`, { method: "POST", headers: { "cf-access-jwt-assertion": token }, redirect: "manual" });
    assert.equal((await ask(server.base, forged)).status, 401);
    assert.equal((await ask(access.app, real)).status, 302); // Access lets nobody bring theirs
    assert.equal((await ask(server.base, access.token({ ...access.claimsOf(MIA), aud: ["another"] }))).status, 401);
  });
});

describe("documents from before", () => {
  it("are as they were: who may open them, every change and every hash", async () => {
    assert.deepEqual(await artifacts.changes("plan"), was.plan);
    assert.deepEqual(await Promise.all(["plan", "shared", "private"].map(async (n) => (await artifacts.get(n)).head)), was.heads);
    assert.deepEqual((await artifacts.get("shared")).access, was.access);
    assert.equal((await artifacts.verify("plan", was.heads[0])).ok, true);
  });
  it("go to the login that is linked to who made them", async () => {
    await swap(await signedIn(0));
    const out = execFileSync(process.execPath, ["scripts/people.mjs", "link", `access:${MIA.sub}`, "me"], { cwd: root, env: { ...process.env, ARTIFACTS_URL: server.base, ARTIFACTS_SECRET: secret }, encoding: "utf8" });
    assert.match(out, /is me now/);
    await new Promise((r) => setTimeout(r, 1100));
    const browser = await signedIn(0), page = await browser.open(`${access.app}/`);
    await until(() => rows(page).length === 2);
    assert.deepEqual([rows(page), text(page, "#you .ui-item-text")], [["Plan", "Shared"], "Mia Jansen"]);
    assert.equal((await swap(browser)).sub, "me");
    assert.equal((await swap(await signedIn(1))).sub, `access:${LEO.sub}`);
    assert.equal((await artifacts.verify("plan", was.heads[0])).ok, true);
    browser.close();
  });
  it("a new signing key at Access changes nothing for anybody", async () => {
    access.turn();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await swap(await signedIn(1))).sub, `access:${LEO.sub}`);
  });
});

describe("sharing in the viewer", () => {
  it("one person finds another by name, who then has the document in their list, and the log says so", async () => {
    const [hers, his] = [await signedIn(0), await signedIn(1)], [mia, leo] = [await hers.open(`${access.app}/#doc=plan`), await his.open(`${access.app}/`)];
    const press = async (page, name) => { const b = await until(() => buttonsOf(page.window.document).find((b) => nameOf(b) === name), name); b.click(); }, log = () => [...mia.window.document.querySelectorAll("#sharing .what")].map((e) => e.textContent);
    const who = () => [...mia.window.document.querySelectorAll(".shared > li")].map((li) => [li.querySelector("b").textContent, li.querySelector(".role").textContent]);
    await until(() => rows(leo).length === 1);
    await press(mia, "Share");
    await until(() => who().length === 2);
    assert.deepEqual(who(), [["Everyone", "No access"], ["You", "Can manage"]]);
    await press(mia, "Add somebody…");
    await until(() => mia.window.document.querySelector("dialog.ui-find"));
    await pickIn(mia.window.document, "Leo", "leo");
    await until(() => who().length === 3);
    await until(() => rows(leo).includes("Plan"));
    assert.deepEqual(who()[2], ["leo", "Can view"]);
    assert.equal(log()[0], "leo can view now");
    assert.match(log().at(-1), /^(Made it|You can manage)/); // the second when the document is from before there was a log
    assert.equal((await artifacts.as({ id: `access:${LEO.sub}` }).get("plan")).role, "view");
    await assert.rejects(artifacts.as({ id: `access:${LEO.sub}` }).sharing("plan"), (e) => e.status === 403);
    for (const browser of [hers, his]) { assert.deepEqual([browser.errors, browser.blocked], [[], []]); browser.close(); }
  });
});
