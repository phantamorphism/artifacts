// What the viewer does where people sign in: when it asks for a pass, what it shows without one, and where somebody is when
// they come back. The server is two lines here, and test/e2e/sign-in.test.mjs has a real one.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";
import { files } from "../../scripts/web.mjs";
import { buttonsOf, complete, nameOf } from "../page.mjs";

const open = [];
afterEach(() => open.splice(0).forEach((dom) => dom.window.close()));
const until = async (ok) => { for (let i = 0; i < 150 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok()); };
const pass = (exp = 3600, more = {}) => `a.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + exp, ...more })).toString("base64url")}.c`;

/** answers: what the server says to each request for a pass, the last one from then on. null: there is no sign-in on this server. */
function page(answers, { hash = "", kept = {}, signOut = "/out" } = {}) {
  const went = [], asked = [], sockets = [];
  const console = new VirtualConsole();
  console.on("jsdomError", (e) => { if (/navigation/.test(e.message)) went.push("away"); });
  const html = files["view.html"].replace(/%\w+%/g, "").replace('data-types=""', 'data-types="[]"').replace("<html ", answers ? `<html data-sign-in="${signOut}" ` : "<html ").replace(/<script.*<\/script>/, "");
  const dom = new JSDOM(html, { url: `https://docs.example/${hash}`, runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: console });
  open.push(dom);
  const { window } = dom;
  complete(window);
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.TextEncoder ??= TextEncoder;
  for (const [k, v] of Object.entries(kept)) window.sessionStorage.setItem(k, v);
  window.fetch = async (url, init) => {
    if (!String(url).endsWith("/v1/sign-in")) return { ok: false, json: async () => ({}) };
    asked.push(init);
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer === "no network") throw new TypeError("no network");
    return { ok: answer.status === 200, status: answer.status, json: async () => { if (!answer.body) throw new Error("no JSON"); return answer.body; } };
  };
  window.WebSocket = class { constructor(url, [, token]) { Object.assign(this, { url: String(url), token, readyState: 0 }); sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); this.hear({ t: "list", me: "Mia Jansen", create: true, folders: [], docs: [], more: false }); }); } static OPEN = 1; send() {} close() {} hear(m) { this.onmessage?.({ data: JSON.stringify(m) }); } };
  window.eval(files["viewer.js"]);
  const $ = (s) => window.document.querySelector(s);
  return { window, went, asked, sockets, $, press: (name) => buttonsOf(window.document).find((b) => nameOf(b) === name).click() };
}
const yes = { status: 200, body: { pass: pass() } }, no = { status: 401, body: { code: "missing", text: "You aren't signed in." } }, sentOn = { status: 0 };

describe("where people sign in", () => {
  it("fetches one pass for everything, from this page and not followed elsewhere, and says who that is", async () => {
    const p = page([yes]);
    await until(() => p.$("#you .ui-item-text")?.textContent === "Mia Jansen");
    assert.equal(p.asked.length, 1);
    assert.deepEqual([p.asked[0].method, p.asked[0].redirect, p.asked[0].headers["x-requested-with"]], ["POST", "manual", "XMLHttpRequest"]);
    assert.equal(p.sockets[0].token, yes.body.pass);
    assert.equal(p.$("#sign-in"), null);
    assert.equal(p.window.sessionStorage.getItem("pass"), null); // so that signing out is the end of it
    p.press("Sign out");
    assert.deepEqual(p.went, ["away"]);
  });
  it("shows the way to sign in when nobody is, and nothing behind it can be reached", async () => {
    for (const answer of [no, sentOn]) {
      const p = page([answer], { hash: "#doc=plan" });
      await until(() => p.$("#sign-in"));
      assert.equal(p.$("#sign-in [role=alert]"), null);
      assert.equal(p.$("#shell").inert, true);
      assert.equal(p.sockets.length, 0);
      p.press("Sign in");
      assert.deepEqual([p.went, p.window.sessionStorage.getItem("before-sign-in")], [["away"], "#doc=plan"]);
    }
  });
  it("says why when there is a sign-in that doesn't count", async () => {
    const p = page([{ status: 401, body: { code: "audience", text: "This sign-in is for <b>another</b> application." } }]);
    await until(() => p.$("#sign-in"));
    assert.equal(p.$("#sign-in [role=alert]").textContent, "This sign-in is for <b>another</b> application.");
  });
  it("tries again by itself when the server can't say, such as right after waking up", async () => {
    const p = page(["no network", { status: 503, body: { code: "no_keys" } }, yes]);
    await until(() => p.sockets.length);
    assert.equal(p.$("#sign-in"), null);
  });
  it("gets a new pass when the old one runs out, and asks to sign in again when that is over", async () => {
    const p = page([yes, { status: 200, body: { pass: pass(1800) } }, no]);
    await until(() => p.sockets.length === 1 && p.sockets[0].readyState === 1);
    p.sockets[0].hear({ t: "bye", code: 4401, reason: "The pass has run out." });
    await until(() => p.sockets.length === 2 && p.sockets[1].readyState === 1);
    await new Promise((r) => setTimeout(r, 20));
    p.sockets[1].hear({ t: "bye", code: 4401, reason: "The pass has run out." });
    await until(() => p.$("#sign-in"));
  });
  it("comes back to what was open before, and to nothing that isn't an address here", async () => {
    const back = page([yes], { hash: "#signed-in", kept: { "before-sign-in": "#doc=plan" } });
    assert.equal(back.window.location.hash, "#doc=plan");
    await until(() => back.sockets.some((s) => s.url.includes("doc=plan")));
    assert.equal(back.window.sessionStorage.getItem("before-sign-in"), null);
    for (const kept of [{}, { "before-sign-in": "//evil.example" }]) assert.equal(page([yes], { hash: "#signed-in", kept }).window.location.href, "https://docs.example/");
  });
  it("a pass in the address comes first, until it runs out", async () => {
    const link = pass(3600), p = page([yes], { hash: `#pass=${link}` });
    await until(() => p.sockets.length);
    assert.deepEqual([p.sockets[0].token, p.asked.length], [link, 0]);
  });
});

describe("where nobody does", () => {
  it("whoever connected too often is told, and comes back with the same pass after the wait, not before", async () => {
    const link = pass(3600), p = page(null, { hash: `#pass=${link}` });
    await until(() => p.sockets.length === 1 && p.sockets[0].readyState === 1);
    p.sockets[0].hear({ t: "bye", code: 4429, reason: "That was too much in a short time.", wait: 1 });
    await until(() => /connects again by itself in 1 seconds/.test(p.window.document.body.textContent));
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(p.sockets.length, 1);
    await until(() => p.sockets.length === 2);
    assert.equal(p.sockets[1].token, link);
  });
  it("nothing of it is there", async () => {
    const p = page(null);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual([p.asked.length, p.$("#sign-in"), p.sockets.length], [0, null, 0]);
    assert.match(p.window.document.body.textContent, /This page needs a pass/);
    const q = page(null, { hash: `#pass=${pass()}` });
    await until(() => q.$("#you"));
    await until(() => q.$("#you .ui-item-text").textContent === "Mia Jansen"); // also there, it says who the pass is for
    assert.ok(!buttonsOf(q.window.document).some((b) => nameOf(b) === "Sign out"));
  });
});
