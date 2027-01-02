// The part beside a document that says who it is shared with, in a simulated browser. Who gets to see any of it, the server
// decides: test/sharing.test.ts tries that. Here the server is a stand-in that keeps a list and a log as the real one does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";
import { files } from "../../scripts/web.mjs";
import { buttonsOf, complete, nameOf, soon, tick } from "../page.mjs";

const page = readFileSync(new URL("../../src/web/view.html", import.meta.url), "utf8").replace(/<script[^>]*><\/script>/, "").replace("%TYPES%", "[]").replaceAll("%BASE%", "");
const open = [];
afterEach(() => open.splice(0).forEach((dom) => dom.window.close()));
const passOf = (claims) => `h.${btoa(JSON.stringify({ exp: 4e9, ...claims }))}.s`;

/** access: who it is shared with at the start. signed: who the server finds by their whole name. */
async function viewer({ access = { everyone: null, members: { "user:mia": "manage" } }, names = { "user:mia": "Mia", "user:leo": "Leo" }, known = [], signed = {}, role = "manage", pass, address = "", width, log = [], more = false } = {}) {
  const dom = new JSDOM(page, { url: `http://localhost:8799/view#doc=plan${address}${pass ? `&pass=${passOf(pass)}` : ""}`, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  open.push(dom);
  const { window } = dom, { document } = window;
  window.Element.prototype.scrollIntoView = () => {};
  window.structuredClone = structuredClone;
  const nameOfWho = (who) => names[who] ?? null, calls = [], server = { access, log, more };
  const hello = { t: "hello", name: "plan", type: "html", title: "Plan", draft: "main", merged: null, seq: 1, role, me: "Mia", mine: "mia", view: "<p>x</p>", data: null, pictures: { base: "", key: "" }, drafts: [], history: [], more: false };
  const net = {
    list: () => ({ send: () => true }), fill() {}, create() {},
    open: (_address, fn, _state, onEnd) => { Object.assign(net, { receive: fn, onEnd }); setTimeout(() => fn(structuredClone(hello))); return { send: () => true, close() {} }; },
    async sharing(name, before) {
      calls.push(["sharing", name, before]);
      if (server.refuses) return { ok: false, text: server.refuses };
      return structuredClone({ ok: true, everyone: server.access.everyone, members: Object.entries(server.access.members).map(([who, role]) => ({ who, role, name: nameOfWho(who) })), you: ["user:mia", "group:team"], known, log: before ? server.earlier : server.log, more: before ? false : server.more });
    },
    async share(name, change) {
      calls.push(["share", name, structuredClone(change)]);
      if (server.answer) return server.answer;
      const changes = [], { members } = server.access;
      if (change.everyone !== undefined) { changes.push({ who: "everyone", name: null, from: server.access.everyone, to: change.everyone }); server.access.everyone = change.everyone; }
      for (const [who, to] of Object.entries(change.members ?? {})) { changes.push({ who, name: nameOfWho(who), from: members[who] ?? null, to }); if (to) members[who] = to; else delete members[who]; }
      server.log = [{ n: server.log.length + 1, ts: Date.now(), how: "share", by: "user/mia", mark: "mia", name: "Mia", for: null, changes }, ...server.log];
      return { ok: true };
    },
    async called(name, text) { calls.push(["called", name, text]); return { ok: true, people: signed[text] ?? [] }; },
  };
  window.artifactRecording = net;
  complete(window, width);
  window.eval(files["viewer.js"]);
  await tick(20);
  const $$ = (selector) => [...document.querySelectorAll(selector)], button = (name) => buttonsOf(document).find((b) => nameOf(b) === name);
  return { window, document, net, calls, server, button, hello,
    press: async (name) => { const b = button(name); assert.ok(b, `no button ${name}: ${buttonsOf(document).map(nameOf).join(" | ")}`); b.click(); await tick(5); },
    rows: () => $$(".shared > li").map((li) => [li.querySelector("b").textContent, li.querySelector("small")?.textContent ?? "", li.querySelector(".role").textContent]),
    log: () => $$("#sharing .time").map((el) => [el.querySelector("b").textContent, ...[...el.querySelectorAll(".what p")].map((p) => p.textContent)]),
    /** Takes something from the menu of somebody's role. */
    pick: async (name, choice) => { const row = $$(".shared > li").find((li) => li.querySelector("b").textContent === name); row.querySelector(".role").focus(); [...row.querySelectorAll("ui-menu button")].find((b) => b.textContent === choice).click(); await tick(5); },
    find: async (words) => { const field = document.querySelector("dialog.ui-find input"); field.value = words; field.dispatchEvent(new window.Event("input", { bubbles: true })); await tick(260); return $$("dialog.ui-find [role=option]").map((o) => o.textContent); },
    take: async (i) => { $$("dialog.ui-find [role=option]")[i].click(); await tick(5); },
    dialog: () => document.querySelector("dialog[open]"), toast: () => $$(".ui-toast > span").at(-1)?.textContent, shared: () => calls.filter(([what]) => what === "share").map(([, , change]) => change) };
}

describe("sharing in the viewer", () => {
  it("is there for whoever manages the document, and for nobody else", async () => {
    const v = await viewer();
    assert.deepEqual(v.calls, [], "nothing is asked for before somebody looks");
    await v.press("Share");
    assert.deepEqual(v.rows(), [["Everyone", "Whoever gets in here", "No access"], ["You", "Mia", "Can manage"]]);
    v.net.receive({ t: "role", role: "edit" });
    assert.ok(v.document.getElementById("panel").hidden, "what was on show goes with the right to see it");
    for (const what of ["Share", "Sharing"]) assert.equal(v.button(what), undefined, what);
    for (const role of ["view", "edit"]) { const other = await viewer({ role }); assert.equal(other.button("Share") ?? other.button("Sharing"), undefined, role); }
  });
  it("isn't there where sharing is somebody else's: a pass that says itself who may open what, or a page that does it", async () => {
    for (const how of [{ pass: { grant: { plan: "manage" } } }, { address: "&sharing=0" }]) assert.equal((await viewer(how)).button("Share"), undefined, JSON.stringify(how));
    assert.ok((await viewer({ pass: {} })).button("Share"));
  });
  it("makes plain that everybody can do everything, and the one who ends that manages it from then on", async () => {
    const v = await viewer({ access: { everyone: "manage", members: {} } });
    await v.press("Share");
    assert.deepEqual(v.rows(), [["Everyone", "Whoever gets in here", "Can manage"]]);
    assert.match(v.document.querySelector(".warns").textContent, /change it, share it on and delete it/);
    await v.pick("Everyone", "Can view");
    assert.deepEqual(v.shared(), [{ everyone: "view", members: { "user:mia": "manage" } }]);
    assert.deepEqual(v.rows(), [["Everyone", "Whoever gets in here", "Can view"], ["You", "Mia", "Can manage"]]);
    assert.equal(v.document.querySelector(".warns"), null);
  });
  it("changes a role, takes somebody off and brings them back, and the log says all of it", async () => {
    const v = await viewer({ access: { everyone: null, members: { "user:mia": "manage", "user:leo": "view", "group:finance": "edit" } } });
    await v.press("Share");
    assert.deepEqual(v.rows().slice(1), [["You", "Mia", "Can manage"], ["finance", "A group", "Can edit"], ["Leo", "leo", "Can view"]]);
    await v.pick("Leo", "Can edit");
    await v.pick("Leo", "Can edit"); // it is so already
    await v.pick("Leo", "Take off");
    await soon(() => assert.equal(v.toast(), "Took Leo off."));
    assert.equal(v.document.activeElement.dataset.key, "add", "the keyboard isn't lost with the row");
    v.document.querySelector(".ui-toast button").click(); await tick(5); // Undo
    assert.deepEqual(v.shared(), [{ members: { "user:leo": "edit" } }, { members: { "user:leo": null } }, { members: { "user:leo": "edit" } }]);
    assert.deepEqual(v.log(), [["You", "Leo can edit now"], ["You", "Took Leo off, who could edit"], ["You", "Leo can edit now, and could view before"]]);
  });
  it("adds only who was picked, as somebody who may look, and goes on to their role", async () => {
    const v = await viewer({ known: [{ who: "user:leo", name: "Leo" }, { who: "group:team", name: null }, { who: "user:mia", name: "Mia" }], signed: { "Anna Smith": [{ id: "test:a1", name: "Anna Smith" }, { id: "test:a2", name: "Anna Smith" }] }, names: { "user:mia": "Mia", "user:test:a2": "Anna Smith" } });
    await v.press("Share");
    await v.press("Add somebody…");
    assert.deepEqual(await v.find(""), ["Leoleo", "teamA group"]);
    assert.deepEqual(await v.find("Ann"), []);
    assert.deepEqual(v.calls.at(-1), ["called", "plan", "Ann"]);
    assert.deepEqual(await v.find("Anna Smith"), ["Anna Smithtest:a1", "Anna Smithtest:a2"]); // two with one name are told apart
    assert.deepEqual(v.shared(), [], "finding somebody is not sharing with them");
    await v.take(1);
    assert.deepEqual(v.shared(), [{ members: { "user:test:a2": "view" } }]);
    assert.equal(v.document.activeElement.dataset.key, "r:user:test:a2");
    await soon(() => assert.equal(v.toast(), "Anna Smith can view it now."));
  });
  it("takes an ID as it is written, and nothing that isn't one", async () => {
    const v = await viewer();
    await v.press("Share");
    await v.press("Add somebody…");
    for (const words of ["42", "user:", "user:a/b", "everyone", "nobody:42", "user:mia"]) assert.deepEqual(await v.find(words), [], words);
    assert.deepEqual(await v.find("group:team-7"), ["team-7A group"]);
    await v.take(0);
    assert.deepEqual(v.shared(), [{ members: { "group:team-7": "view" } }]);
  });
  it("asks before the reader gives up managing it, and doesn't let the last one go", async () => {
    const v = await viewer({ access: { everyone: null, members: { "user:mia": "manage", "user:leo": "view" } } });
    await v.press("Share");
    await v.pick("You", "Can edit");
    await soon(() => assert.match(v.toast(), /Somebody has to manage it/));
    await v.pick("Leo", "Can manage");
    await v.pick("You", "Can view");
    assert.match(v.dialog().textContent, /Stop managing it yourself\?.*You can view it after that/);
    v.dialog().querySelector("footer .ui-button").click(); await tick(5);
    await v.pick("You", "Take yourself off…");
    assert.match(v.dialog().textContent, /Take yourself off\?/);
    v.server.answer = { ok: false, code: "no_such_artifact", text: "There is no such document, or you have no access to it." };
    v.dialog().querySelector("footer .ui-main").click(); await tick(5);
    assert.deepEqual(v.shared(), [{ members: { "user:leo": "manage" } }, { members: { "user:mia": null } }]);
    assert.equal(v.dialog(), null);
    assert.doesNotMatch(v.toast() ?? "", /no such document/);
  });
  it("says a refusal, and then shows what is so", async () => {
    const v = await viewer({ access: { everyone: null, members: { "user:mia": "manage", "user:leo": "view" } } });
    await v.press("Share");
    v.server.answer = { ok: false, code: "not_allowed", text: "only somebody who manages this document may do that" };
    await v.pick("Leo", "Can edit");
    await soon(() => assert.match(v.toast(), /only somebody who manages/));
    assert.deepEqual(v.rows().at(-1), ["Leo", "leo", "Can view"]);
    v.server.refuses = "Not connected. Try again in a moment.";
    v.net.receive({ t: "sharing" }); await tick(5);
    assert.match(v.document.getElementById("sharing").textContent, /Not connected/);
  });
  it("follows what others change while it is on show, and asks for nothing while it isn't", async () => {
    const v = await viewer();
    await v.press("Share");
    v.server.access.members["user:leo"] = "edit";
    v.net.receive({ t: "sharing" }); await tick(5);
    assert.deepEqual(v.rows().at(-1), ["Leo", "leo", "Can edit"]);
    await v.press("Close");
    const asked = v.calls.length;
    v.server.access.members["user:leo"] = "view";
    v.net.receive({ t: "sharing" }); await tick(5);
    assert.equal(v.calls.length, asked);
    await v.press("Share");
    assert.deepEqual(v.rows().at(-1), ["Leo", "leo", "Can view"]);
  });
  it("the log says who it was, for whom, how it began, and goes back to the start", async () => {
    const ts = Date.now() - 1000, change = (who, name, from, to) => ({ who, name, from, to });
    const v = await viewer({ more: true, log: [
      { n: 4, ts, how: "share", by: "system/system", mark: "s", name: "System", for: null, changes: [change("user:leo", "Leo", "edit", "view")] },
      { n: 3, ts, how: "share", by: "agent/mia/claude/s1", mark: "mia", name: "Claude s1", for: "Mia", changes: [change("everyone", null, "manage", null), change("user:mia", "Mia", null, "manage")] },
      { n: 2, ts, how: "found", by: "", mark: "", name: "", for: null, changes: [change("everyone", null, null, "manage")] }] });
    v.server.earlier = [{ n: 1, ts, how: "create", by: "user/leo", mark: "leo", name: "Leo", for: null, changes: [change("user:leo", "Leo", null, "manage"), change("group:x", null, null, "view")] }];
    await v.press("Share");
    assert.deepEqual(v.log(), [["The server", "Leo can view now, and could edit before"], ["Claude s1 for you", "Closed it to everyone, who could manage", "You can manage now"], ["Already so", "Everyone can manage"]]);
    await v.press("Show earlier changes");
    assert.deepEqual(v.calls.at(-1), ["sharing", "plan", 2]);
    assert.deepEqual(v.log().at(-1), ["Leo", "Made it", "x can view"]);
    assert.equal(v.button("Show earlier changes"), undefined);
  });
  it("names and IDs are only ever text", async () => {
    const evil = `<img src=x onerror="window.hurt=1">`;
    const v = await viewer({ access: { everyone: null, members: { "user:mia": "manage", "user:eve": "view", [`user:${"<b>".repeat(9)}`]: "view" } }, names: { "user:mia": "Mia", "user:eve": evil } });
    await v.press("Share");
    assert.ok(v.rows().some(([name]) => name === evil));
    await v.pick(evil, "Can edit");
    assert.equal(v.document.querySelectorAll("#sharing img, .ui-toasts img").length, 0);
    assert.equal(v.window.hurt, undefined);
  });
  it("is in the menu on a phone, and in the list of things to do", async () => {
    const v = await viewer({ width: 390 });
    assert.equal(v.document.querySelector(".bar .share"), null);
    await v.press("Share");
    assert.equal(v.rows().length, 2);
  });
  it("shows a long list in part, and all of it when asked", async () => {
    const v = await viewer({ access: { everyone: null, members: { "user:mia": "manage", ...Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`user:${i}`, "view"])) } } });
    await v.press("Share");
    assert.equal(v.rows().length, 51);
    await v.press("Show all 81");
    assert.equal(v.rows().length, 82);
  });
});
