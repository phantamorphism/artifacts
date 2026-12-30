// The two scripts that run in a browser, in a simulated one (jsdom). It has no layout, and does not enforce
// sandboxes or content policies: the document "Sandbox check" does that in a real browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";

const file = (name) => readFileSync(new URL(`../../src/web/${name}`, import.meta.url), "utf8");
const open = [];
afterEach(() => open.splice(0).forEach((dom) => dom.window.close()));
/** Objects made inside jsdom have other prototypes, so compare what they hold. */
/** The server's own patches, so that both ends are tested against each other. */
const patches = async () => { const { stripTypeScriptTypes } = await import("node:module"); return import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(readFileSync(new URL("../../src/core/patch.ts", import.meta.url), "utf8")))}`); };
const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("the bridge inside the frame", () => {
  const frame = (view, start = {}) => {
    const sent = [];
    const scripts = !!start.data;
    const dom = new JSDOM(`<html data-scripts="${scripts}"><body></body></html>`, { runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
    open.push(dom);
    const { window } = dom;
    const parent = { postMessage: (m) => sent.push(m) };
    Object.defineProperty(window, "parent", { value: parent });
    window.ResizeObserver = class { observe() {} };
    window.eval(file("bridge.js"));
    const receive = (data, source = parent) => window.dispatchEvent(new window.MessageEvent("message", { data, source }));
    receive({ artifact: "show", view, editable: true, user: "Mia", pictures: { base: "/p/", key: "k" }, ...start });
    const type = (el, change) => {
      el.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
      change(el);
      el.dispatchEvent(new window.Event("input", { bubbles: true }));
      el.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    };
    return { window, document: window.document, sent, receive, type, $: (s) => window.document.querySelector(s) };
  };

  it("a new view keeps the elements that stay, and marks what changed", () => {
    const f = frame(`<ul data-id="u"><li data-id="a" data-edit="a">A</li><li data-id="b" data-edit="b">B</li></ul>`);
    const [ul, b] = [f.$("ul"), f.$("[data-id=b]")];
    f.receive({ artifact: "show", editable: true, view: `<ul data-id="u"><li data-id="b" data-edit="b">B</li><li data-id="c" data-edit="c">C</li><li data-id="a" data-edit="a">A2</li></ul>`, changed: ["a", "u"], color: "#f00" });
    assert.equal(f.document.body.textContent, "BCA2");
    assert.equal(f.$("ul"), ul);
    assert.equal(f.$("[data-id=b]"), b);
    assert.ok("changed" in f.$("[data-id=a]").dataset);
    assert.ok(!("changed" in ul.dataset));
  });

  it("somebody who may only read gets nothing to type in, and a change of access shows at once", () => {
    const f = frame(`<p data-id="a" data-edit="a">A</p>`, { editable: false });
    assert.equal(f.$("[contenteditable]") ?? f.$("p").contentEditable, undefined);
    f.type(f.$("p"), (el) => { el.textContent = "mine"; });
    assert.equal(f.sent.filter((m) => m.artifact === "edit").length, 0);
    f.receive({ artifact: "show", view: `<p data-id="a" data-edit="a">A</p>`, editable: true });
    assert.equal(f.$("p").contentEditable, "true");
  });

  it("an app's scripts run in order with the whole page there, and onChange waits for the last one", () => {
    const f = frame(`<main><b id="x"></b></main><script>window.log = [typeof later]; document.addEventListener("DOMContentLoaded", () => log.push("loaded")); artifact.onChange((d) => log.push(later(d.n.length)));</`+`script><script>function later(n) { return "later " + n; } log.push(document.getElementById("x").tagName);</`+`script>`, { data: { n: [1, 2] } });
    assert.deepEqual([...f.window.log], ["undefined", "B", "loaded", "later 2"]);
    f.receive({ artifact: "show", view: "again", data: {}, pictures: {} }); // it is already running
    assert.ok(f.$("#x"));
    assert.equal(f.window.eval(`artifact.image("image:0123456789abcdef0123") + artifact.image("x") + artifact.image(null)`), "/p/0123456789abcdef0123?k=k");
  });

  it("presenting shows one slide at a time, goes on by key and click, and ends with Escape", () => {
    const f = frame(["a", "b", "c"].map((id) => `<section data-id="${id}" data-slide><p data-edit="${id}1" data-id="${id}1">${id}</p></section>`).join(""));
    const now = () => f.$("[data-now]")?.dataset.id;
    const key = (k) => f.document.dispatchEvent(new f.window.KeyboardEvent("keydown", { key: k, bubbles: true }));
    f.window.Element.prototype.scrollIntoView = () => {};
    key("ArrowRight"); assert.equal(now(), undefined);
    f.receive({ artifact: "present", on: true });
    const first = now();
    key("End"); assert.equal(now(), "c");
    key("ArrowRight"); assert.equal(now(), "c");
    key("Home"); assert.equal(now(), "a");
    key(" "); assert.equal(now(), "b");
    // Somebody else changes a slide meanwhile. The same one stays up.
    f.receive({ artifact: "show", editable: true, view: ["a", "b", "c"].map((id) => `<section data-id="${id}" data-slide><p>${id}2</p></section>`).join("") });
    assert.equal(now(), "b");
    key("Escape"); assert.equal(now(), undefined);
    assert.deepEqual({ ...f.sent.at(-1) }, { artifact: "present", on: false });
    assert.ok(first);
  });

  it("messages from anywhere but the viewer are ignored", () => {
    const f = frame(`<p data-id="a">A</p>`);
    f.receive({ artifact: "show", editable: true, view: "<p>evil</p>" }, f.window);
    assert.equal(f.document.body.textContent, "A");
  });

  it("typing sends clean markup and what it was before", () => {
    const f = frame(`<p data-id="a" data-edit="a">One <strong>two</strong></p>`);
    f.type(f.$("p"), (el) => { el.innerHTML = `One <strong style="color:red">2</strong>&nbsp;<font>three</font><script>x</` + `script> &lt;b&gt;`; });
    same(f.sent.filter((m) => m.artifact === "edit"), [{ artifact: "edit", id: "a", value: "One <strong>2</strong> threex &lt;b&gt;", base: "One <strong>two</strong>" }]);
  });

  it("words count as saved only once the server has them: a refused save goes along with the next", () => {
    const f = frame(`<p data-id="a" data-edit="a">one</p>`);
    const p = f.$("p"), edits = () => f.sent.filter((m) => m.artifact === "edit").map(({ value, base }) => [value, base]);
    p.dispatchEvent(new f.window.FocusEvent("focusin", { bubbles: true }));
    p.textContent = "one two";
    p.dispatchEvent(new f.window.FocusEvent("focusout", { bubbles: true }));
    same(edits(), [["one two", "one"]]);
    // Back in it before the answer is there: the next save waits.
    p.dispatchEvent(new f.window.FocusEvent("focusin", { bubbles: true }));
    p.textContent = "one two three";
    p.dispatchEvent(new f.window.FocusEvent("focusout", { bubbles: true }));
    assert.equal(edits().length, 1);
    f.receive({ artifact: "saved", id: "a", ok: false });
    same(edits()[1], ["one two three", "one"]);
    f.receive({ artifact: "saved", id: "a", ok: true });
    assert.equal(edits().length, 2);
  });

  it("looking without typing sends nothing", () => {
    const f = frame(`<p data-id="a" data-edit="a">One &amp; two</p>`);
    f.type(f.$("p"), () => {});
    assert.equal(f.sent.filter((m) => m.artifact === "edit").length, 0);
  });

  it("a cell shows its formula while it is edited, and its value again after", () => {
    const f = frame(`<table><tr><td data-id="A1" data-edit="A1" data-plain data-source="=B1*2">8</td></tr></table>`);
    f.type(f.$("td"), (el) => assert.equal(el.textContent, "=B1*2"));
    assert.equal(f.$("td").textContent, "8");
    f.type(f.$("td"), (el) => { el.textContent = "=B1*3"; });
    assert.equal(f.sent.at(-1).value, "=B1*3");
  });

  it("someone else's change waits until I stop typing in that block, others show at once", () => {
    const f = frame(`<p data-id="a" data-edit="a">A</p><p data-id="b" data-edit="b">B</p>`);
    f.type(f.$("[data-id=a]"), (el) => {
      el.textContent = "A mine";
      f.receive({ artifact: "show", editable: true, view: `<p data-id="a" data-edit="a">A theirs</p><p data-id="b" data-edit="b">B2</p>` });
      assert.equal(f.document.body.textContent, "A mineB2");
    });
    assert.equal(f.$("[data-id=a]").textContent, "A theirs"); // until the server's merged answer arrives
  });

  it("an app gets its data, and its requests come back answered", async () => {
    const f = frame("", { data: { tasks: [{ id: "t1" }] } });
    f.window.eval(`window.seen = []; artifact.onChange((d) => seen.push(d.tasks.length)); artifact.put("tasks", { title: "x" }).then((r) => { window.answer = r; }); artifact.add("t1", "votes")`);
    await tick();
    f.receive({ artifact: "data", data: { tasks: [{ id: "t1" }, { id: "t2" }] } });
    assert.deepEqual([...f.window.seen], [1, 2]);
    const [put, add] = f.sent.filter((m) => m.artifact === "data");
    assert.deepEqual(JSON.parse(JSON.stringify([put.change, add.change])), [{ put: [{ collection: "tasks", fields: { title: "x" } }] }, { add: [{ id: "t1", field: "votes", by: 1 }] }]);
    f.receive({ artifact: "done", n: put.n, ok: true, text: "Applied." });
    await tick();
    assert.equal(f.window.answer.ok, true);
  });

  it("a failing script is reported", async () => {
    const f = frame("", { data: {} });
    f.window.eval(`artifact.onChange(() => { throw new Error("broken") })`);
    await tick();
    assert.ok(f.sent.some((m) => m.artifact === "problem" && m.text.includes("broken")));
  });
});

describe("the viewer", () => {
  const entry = (seq, who, what = "1 edited") => ({ seq, who, kind: "agent", ts: 1_800_000_000_000 + seq * 1000, tool: "artifact_edit", what, ids: ["a"] });
  const hello = { t: "hello", name: "plan", type: "html", title: "Plan", draft: "main", merged: null, seq: 1, role: "manage", me: "Mia", view: "<p>old</p>", data: null, pictures: { base: "", key: "" }, drafts: [], history: [entry(1, "ann")], more: false };
  const full = (text) => ({ full: text });
  const lines = (records) => `{"t":[\n${records.map((r) => JSON.stringify(r)).join(",\n")}\n]}`;

  const view = async (first = hello) => {
    const dom = new JSDOM(file("view.html").replace(/<script[^>]*><\/script>/, ""), { url: "http://localhost:8799/", runScripts: "outside-only", virtualConsole: new VirtualConsole() });
    open.push(dom);
    const { window } = dom;
    const sent = [];
    const net = { frames: [] };
    net.list = (fn) => { net.toList = fn; };
    net.open = (address, fn, onState, onEnd) => { Object.assign(net, { address, receive: fn, onEnd, closed: false }); setTimeout(() => fn(structuredClone(first))); return { send: (m) => { sent.push(m); return true; }, close: () => { net.closed = true; } }; };
    net.fill = (frame, type) => net.frames.push({ frame, type });
    window.artifactRecording = net;
    window.structuredClone = structuredClone;
    window.eval(file("viewer.js"));
    window.artifactViewer.go(first.draft === "main" ? "plan" : `plan@${first.draft}`);
    await tick(5);
    const posted = [];
    const iframe = () => window.document.querySelector("iframe");
    const spy = () => { iframe().contentWindow.postMessage = (m) => posted.push(m); };
    if (iframe()) spy();
    const fromFrame = async (data, source = iframe().contentWindow) => { window.dispatchEvent(new window.MessageEvent("message", { data, source })); await tick(); };
    return { window, document: window.document, net, sent, posted, spy, iframe, fromFrame, text: () => window.document.body.textContent, button: (name) => [...window.document.querySelectorAll("button")].find((b) => b.textContent === name) };
  };
  const real = (sent) => sent.filter((m) => m.t !== "problem");

  it("puts the document in a sandbox without an origin of its own", async () => {
    const plain = (await view()).iframe().getAttribute("sandbox").split(" ");
    const app = (await view({ ...hello, type: "app", data: {} })).iframe().getAttribute("sandbox").split(" ");
    for (const list of [plain, app]) for (const bad of ["allow-same-origin", "allow-top-navigation", "allow-top-navigation-by-user-activation", "allow-modals"]) assert.ok(!list.includes(bad));
    assert.ok(!app.includes("allow-popups"));
  });

  it("listens only to the frame it opened, and only to messages of the right shape", async () => {
    const v = await view();
    await v.fromFrame({ artifact: "edit", id: "a", value: "evil" }, v.window);
    for (const m of [null, "edit", { artifact: "edit", id: 5, value: "x" }, { artifact: "merge", commit: true }, { t: "merge", commit: true }, { artifact: "fork", draft: "x" }]) await v.fromFrame(m);
    assert.deepEqual(real(v.sent), []);
    await v.fromFrame({ artifact: "edit", id: "a", value: "fine", base: "b", t: "merge", commit: true });
    assert.deepEqual(real(v.sent).map(({ command, ...m }) => m), [{ t: "edit", id: "a", value: "fine", base: "b" }]);
  });

  it("closes a document that goes somewhere else", async () => {
    const v = await view();
    assert.ok(v.iframe()); // has loaded once
    v.iframe().dispatchEvent(new v.window.Event("load"));
    assert.equal(v.iframe(), null);
    assert.match(v.text(), /tried to open another page/);
  });

  it("titles and names are text, never markup", async () => {
    const evil = `<img src=x onerror=alert(1)>`;
    const v = await view({ ...hello, title: evil, history: [entry(1, evil)] });
    v.net.toList({ t: "list", me: evil, docs: [{ name: "plan", type: evil, title: evil, drafts: [], updated: Date.now(), by: evil }] });
    v.net.receive({ t: "presence", now: Date.now(), present: [{ name: evil, kind: "agent", draft: "main", tool: evil, at: Date.now() }] });
    v.button("History").click();
    assert.equal(v.document.querySelector("img"), null);
    assert.match(v.text(), /onerror/);
  });

  it("passes changes on to the frame, and shows who is working", async () => {
    const v = await view();
    v.net.receive({ t: "presence", now: Date.now(), present: [{ name: "ann", kind: "agent", draft: "main", tool: "artifact_edit", at: Date.now() }, { name: "bob", kind: "agent", draft: "other", tool: "artifact_edit", at: Date.now() }] });
    v.net.receive({ t: "change", entry: entry(2, "ann"), title: "Plan 2", seq: 2, key: "k2", view: full("<p>new</p>"), data: null, restart: false });
    same({ ...v.posted.at(-1), color: "" }, { artifact: "show", view: "<p>new</p>", editable: true, theme: null, changed: ["a"], color: "" });
    assert.match(v.document.querySelector(".bar").textContent, /Plan 2.*ann.*working/);
    assert.doesNotMatch(v.document.querySelector(".people").textContent, /bob/);
  });

  it("puts patches together, and asks again when it has missed one", async () => {
    const { diffLines, sum } = await patches();
    const v = await view({ ...hello, view: "a\nb\nc" });
    const change = (seq, had, now) => v.net.receive({ t: "change", entry: entry(seq, "ann"), title: "P", seq, key: "k", view: { sum: sum(had), patch: diffLines(had, now) }, data: null, restart: false });
    change(2, "a\nb\nc", "a\nB\nc\nd");
    assert.equal(v.posted.at(-1).view, "a\nB\nc\nd");
    const before = v.posted.length;
    change(4, "something it never saw", "x");
    assert.equal(v.posted.length, before);
    assert.equal(v.sent.at(-1).t, "sync");
    v.net.receive({ ...hello, view: "x" });
    assert.equal(v.posted.at(-1).view, "x");
  });

  it("an app keeps running when data changes and restarts when code does", async () => {
    const v = await view({ ...hello, type: "app", data: lines([]), view: "code 1" });
    await v.fromFrame({ artifact: "ready" });
    same(v.posted.at(-1), { artifact: "show", view: "code 1", data: { t: [] }, pictures: { base: "", key: "" }, user: "Mia", theme: null });
    const change = (seq, view, data, restart) => v.net.receive({ t: "change", entry: entry(seq, "ann"), title: "P", seq, key: "k", view, data: full(lines(data)), restart });
    const frames = v.net.frames.length;
    change(3, null, [1, 2], false);
    assert.equal(v.net.frames.length, frames);
    same(v.posted.at(-1), { artifact: "data", data: { t: [1, 2] }, pictures: { base: "", key: "k" } });
    v.net.receive({ ...hello, type: "app", data: lines([1, 2, 3]), view: "code 1" }); // the connection came back
    assert.equal(v.net.frames.length, frames);
    same(v.posted.at(-1).data, { t: [1, 2, 3] });
    change(5, full("code 2"), [], true);
    assert.equal(v.net.frames.length, frames + 1);
  });

  it("history shows an earlier version, which can't be changed, goes back to now, and can restore it", async () => {
    const v = await view({ ...hello, history: [entry(1, "ann"), entry(2, "bob")], more: true });
    v.button("History").click();
    v.button("Show earlier changes").click();
    assert.deepEqual([v.sent.at(-1).t, v.sent.at(-1).at], ["history", 1]);
    [...v.document.querySelectorAll(".history button")].at(-1).click();
    assert.deepEqual([v.sent.at(-1).t, v.sent.at(-1).at], ["version", 1]);
    v.net.receive({ t: "version", at: 1, title: "Plan", view: "<p>first</p>", data: null });
    v.spy();
    await v.fromFrame({ artifact: "ready" });
    assert.equal(v.posted.at(-1).view, "<p>first</p>");
    assert.equal(v.posted.at(-1).editable, false);
    assert.match(v.text(), /An earlier version: after ann's change/);
    const before = v.sent.length;
    await v.fromFrame({ artifact: "edit", id: "a", value: "x" });
    assert.equal(v.sent.length, before);
    assert.doesNotMatch(v.text(), /false|null|undefined/);
    v.button("Restore this version").click();
    assert.deepEqual([v.sent.at(-1).t, v.sent.at(-1).at], ["restore", 1]);
    assert.equal(v.button("Back to now"), undefined);
  });

  it("somebody who may only read sees no way to change anything", async () => {
    const v = await view({ ...hello, role: "view" });
    for (const name of ["New draft", "Delete…", "Add picture", "Merge…"]) assert.equal(v.button(name), undefined, name);
    assert.ok(v.button("History"));
    v.net.receive({ t: "role", role: "edit" });
    assert.ok(v.button("New draft"));
    assert.equal(v.button("Delete…"), undefined);
    assert.equal(v.posted.at(-1).editable, true);
  });

  it("when access ends or the document is deleted, what was shown goes too", async () => {
    const v = await view();
    v.net.onEnd("You no longer have access to this document.");
    assert.equal(v.iframe(), null);
    assert.match(v.text(), /no longer have access/);
  });

  it("merging asks for every conflict before it lets you go on", async () => {
    const v = await view({ ...hello, draft: "short", drafts: [{ name: "short", merged: null }] });
    v.button("Merge…").click();
    await tick();
    const { command } = v.sent.at(-1);
    const conflicts = [{ key: "a.#text@1.2", node: "a", property: "#text", base: "<p>Old</p>", main: "<p>Main</p>", draft: "<p>Draft</p>" }];
    v.net.receive({ t: "done", command, ok: true, text: "", merge: { changes: { set: 2, insert: 0, move: 0, delete: 0 }, blended: [], conflicts, problem: null, recheck: [], people: [] } });
    await tick();
    assert.equal(v.button("Merge").disabled, true);
    v.document.querySelector("input[type=radio][id^=draft]").click();
    assert.equal(v.button("Merge").disabled, false);
    v.button("Merge").click();
    const { command: _, ...last } = v.sent.at(-1);
    assert.deepEqual(JSON.parse(JSON.stringify(last)), { t: "merge", commit: true, answers: { "a.#text@1.2": "draft" } });
  });

  it("switching documents closes the old connection", async () => {
    const v = await view();
    v.window.artifactViewer.go(null);
    assert.equal(v.net.closed, true);
    assert.match(v.text(), /Pick a document/);
  });
});
