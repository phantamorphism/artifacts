// The two scripts that run in a browser, in a simulated one (jsdom). It has no layout, and does not enforce
// sandboxes or content policies: the document "Sandbox check" does that in a real browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";
import { files } from "../../scripts/web.mjs";
import { buttonsOf, complete, nameOf } from "../page.mjs";

const file = (name) => readFileSync(new URL(`../../src/web/${name}`, import.meta.url), "utf8");
const open = [];
afterEach(() => open.splice(0).forEach((dom) => dom.window.close()));
/** Objects made inside jsdom have other prototypes, so compare what they hold. */
/** The server's own patches, so that both ends are tested against each other. */
const patches = async () => { const { stripTypeScriptTypes } = await import("node:module"); return import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(readFileSync(new URL("../../src/core/patch.ts", import.meta.url), "utf8")))}`); };
const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("the bridge inside the frame", () => {
  /** viewer: the script of the type's own viewer, run as the page would run it. */
  const frame = (view, start = {}, viewer = null) => {
    const sent = [];
    const scripts = !!start.data && viewer === null;
    const dom = new JSDOM(`<html data-scripts="${scripts}"${viewer === null ? "" : " data-viewer"}><body></body></html>`, { runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
    open.push(dom);
    const { window } = dom;
    const parent = { postMessage: (m) => sent.push(m) };
    Object.defineProperty(window, "parent", { value: parent });
    window.ResizeObserver = class { observe() {} };
    window.structuredClone = (v) => window.JSON.parse(JSON.stringify(v));
    const system = Object.assign(new window.EventTarget(), { matches: false });
    window.matchMedia = () => system;
    window.eval(file("bridge.js"));
    if (viewer) window.eval(viewer);
    const receive = (data, source = parent) => window.dispatchEvent(new window.MessageEvent("message", { data, source }));
    receive({ artifact: "show", view, editable: true, user: "Mia", pictures: { base: "/p/", key: "k" }, ...start });
    const type = (el, change) => {
      el.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
      change(el);
      el.dispatchEvent(new window.Event("input", { bubbles: true }));
      el.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    };
    return { window, system, document: window.document, sent, receive, type, $: (s) => window.document.querySelector(s) };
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
    const [put, add] = f.sent.filter((m) => m.artifact === "command");
    assert.deepEqual([put.command, add.command], ["data", "data"]);
    assert.deepEqual(JSON.parse(JSON.stringify([put.input, add.input])), [{ put: [{ collection: "tasks", fields: { title: "x" } }] }, { add: [{ id: "t1", field: "votes", by: 1 }] }]);
    f.receive({ artifact: "done", n: put.n, ok: true, text: "Applied." });
    await tick();
    assert.equal(f.window.answer.ok, true);
  });

  it("a click on a command sends it with its input, and Enter in a field sends what was typed", async () => {
    const f = frame(`<ul><li data-id="a"><button data-command="tick" data-command-input='{"id":"a"}'><i>x</i></button></li></ul><input data-command="add" data-command-value="items" data-command-input='{"at":"end"}'><button id="bad" data-command="tick" data-command-input="{">?</button>`);
    const commands = () => f.sent.filter((m) => m.artifact === "command").map(({ command, input }) => [command, input]);
    f.$("i").dispatchEvent(new f.window.MouseEvent("click", { bubbles: true }));
    same(commands(), [["tick", { id: "a" }]]);
    const field = f.$("input"), press = (key) => field.dispatchEvent(new f.window.KeyboardEvent("keydown", { key, bubbles: true }));
    press("Enter"); field.click();
    assert.equal(commands().length, 1); // nothing typed yet
    field.value = "Rope"; press("a"); press("Enter");
    same(commands()[1], ["add", { at: "end", items: "Rope" }]);
    assert.equal(field.value, ""); // so a second Enter doesn't send it twice
    f.receive({ artifact: "done", n: 2, ok: false });
    assert.equal(field.value, "Rope"); // refused, so it can be sent again
    press("Enter");
    field.value = "Eggs"; // typed while the answer is on its way
    f.receive({ artifact: "done", n: 3, ok: false });
    assert.equal(field.value, "Eggs");
    f.$("#bad").click();
    assert.equal(commands().length, 3);
    assert.ok(f.sent.some((m) => m.artifact === "problem"));
  });

  it("whoever may only read can't press a command, not even past the button being off", () => {
    const f = frame(`<button data-command="tick">x</button><a data-command="tick">y</a>`, { editable: false });
    assert.equal(f.$("button").disabled, true);
    f.$("button").disabled = false; f.$("button").click(); f.$("a").click();
    assert.equal(f.sent.filter((m) => m.artifact === "command").length, 0);
    f.receive({ artifact: "show", editable: true, view: `<button data-command="tick">x</button>` });
    assert.equal(f.$("button").disabled, false);
  });

  it("says what is selected, by part and in words, and nothing twice", async () => {
    const f = frame(`<section data-id="s"><p data-id="a">One two</p><p data-id="b">Three</p><p data-id="c">Four</p></section>`);
    const pick = (from, to) => { const r = f.document.createRange(); r.setStart(f.$(from).firstChild, 4); r.setEnd(f.$(to).firstChild, 2); const s = f.window.getSelection(); s.removeAllRanges(); s.addRange(r); f.document.dispatchEvent(new f.window.Event("selectionchange")); };
    pick("[data-id=a]", "[data-id=b]");
    await tick(260);
    const said = () => f.sent.filter((m) => m.artifact === "selected").map(({ ids, text }) => [ids, text]);
    same(said().map(([ids]) => ids), [["a", "b"]]);
    assert.match(said()[0][1], /^two\s*Th$/);
    f.document.dispatchEvent(new f.window.Event("selectionchange"));
    await tick(260);
    assert.equal(said().length, 1);
    f.window.getSelection().collapse(f.$("[data-id=c]").firstChild, 1);
    f.document.dispatchEvent(new f.window.Event("selectionchange"));
    await tick(260);
    same(said()[1], [["c"], ""]);
  });

  describe("with a type's own viewer", () => {
    /** Keeps what it was handed, and draws the names as text. */
    const LIST = `window.log = []; window.ended = 0;
      artifact.viewer((element, now) => {
        const draw = (now) => { log.push(now); element.replaceChildren(...now.data.names.map((n) => Object.assign(document.createElement("p"), { textContent: n }))); [...element.children].forEach((el, i) => { el.dataset.id = "n" + i; }); };
        draw(now);
        return { update: draw, end() { ended++; } };
      });`;
    const show = (names, more = {}) => ({ artifact: "show", view: `<p data-id="v" data-edit="v">plain ${names.length}</p>`, editable: true, user: "Mia", pictures: { base: "/p/", key: "k2" }, data: { names }, ...more });
    const listed = (names, script = LIST, more = {}) => { const m = show(names, more); return frame(m.view, m, script); };
    const problems = (f) => f.sent.filter((m) => m.artifact === "problem").map((m) => m.text);

    it("it starts with the data, in an element of its own, and is handed every change without starting again", () => {
      const f = listed(["a", "b"]);
      same(f.window.log[0], { data: { names: ["a", "b"] }, user: "Mia", editable: true, theme: "light", changed: null });
      assert.equal(f.document.body.innerHTML, `<div id="viewer"><p data-id="n0">a</p><p data-id="n1">b</p></div>`);
      const { firstChild } = f.document.body;
      f.window.log[0].data.names.push("mine"); // its own copy
      f.receive(show(["a", "c"], { changed: ["n1"], by: "Leo", color: "#f00" }));
      f.receive(show(["a", "c"], { editable: false }));
      assert.equal(f.document.body.firstChild, firstChild);
      same(f.window.log.slice(1).map(({ data, editable, changed }) => [data.names, editable, changed]), [[["a", "c"], true, { ids: ["n1"], by: "Leo", color: "#f00" }], [["a", "c"], false, null]]);
      assert.equal(f.window.ended, 0);
      assert.deepEqual(problems(f), []);
    });

    it("while two versions are compared it gets the one before as well, as a copy of its own, and otherwise nothing of it", () => {
      const f = listed(["a"]);
      f.receive(show(["a", "b"], { before: { names: ["a"] }, editable: false }));
      f.window.log[1].before.names.push("mine");
      f.receive({ artifact: "theme", theme: "dark" }); // drawn again by itself, from what it was last given
      f.receive(show(["a"]));
      same(f.window.log.map((now) => ["before" in now, now.before?.names ?? null, now.data.names, now.editable, now.theme]), [[false, null, ["a"], true, "light"], [true, ["a", "mine"], ["a", "b"], false, "light"], [true, ["a"], ["a", "b"], false, "dark"], [false, null, ["a"], true, "light"]]);
      assert.equal(f.window.ended, 0);
    });

    it("what it draws lights up by its ID, and what is marked in it counts as selected, until it says so itself", async () => {
      const f = listed(["one", "two"]);
      f.receive(show(["one", "2"], { changed: ["n1"], by: "Leo", color: "#f00" }));
      assert.ok("changed" in f.$("[data-id=n1]").dataset && !("changed" in f.$("[data-id=n0]").dataset));
      const mark = async (selector) => { f.window.getSelection().selectAllChildren(f.$(selector)); f.document.dispatchEvent(new f.window.Event("selectionchange")); await tick(260); };
      const said = () => f.sent.filter((m) => m.artifact === "selected").map(({ ids, text }) => [ids, text]);
      await mark("[data-id=n0]");
      same(said(), [[["n0"], "one"]]);
      f.window.eval(`artifact.select(["n1"], "two"); artifact.select(["n1"], "two")`);
      await mark("[data-id=n0]");
      same(said().slice(1), [[["n1"], "two"]]);
    });

    it("it hears which theme is on show, whoever decides that", () => {
      const f = listed(["a"]);
      const themes = () => [...f.window.log].map((n) => n.theme);
      f.system.matches = true; f.system.dispatchEvent(new f.window.Event("change"));
      f.receive({ artifact: "theme", theme: "light" });
      f.system.dispatchEvent(new f.window.Event("change")); // the page around it has decided
      f.receive({ artifact: "theme", theme: null });
      assert.deepEqual(themes(), ["light", "dark", "light", "dark"]);
    });

    it("it runs commands and hears how that went, and nothing leaves where nothing can be changed", async () => {
      const f = listed(["a"]);
      const run = (as) => f.window.eval(`artifact.run("move", { id: "a" }).then((r) => { window.${as} = r; })`);
      const commands = () => f.sent.filter((m) => m.artifact === "command");
      run("one");
      same(commands(), [{ artifact: "command", n: 1, command: "move", input: { id: "a" } }]);
      f.receive({ artifact: "done", n: 1, ok: false, text: "there is no note a" });
      f.receive(show(["a"], { editable: false }));
      run("two");
      await tick();
      same(f.window.one, { ok: false, text: "there is no note a" });
      assert.equal(f.window.two.ok, false);
      assert.equal(commands().length, 1);
    });

    it("without update, and when update throws, it is ended and started again", () => {
      const draws = listed(["a"], `window.started = 0; window.ended = 0; artifact.viewer((el, { data }) => { started++; el.textContent = data.names.join(); return { end() { ended++; throw new Error("odd end"); } }; });`);
      draws.receive(show(["b"]));
      assert.deepEqual([draws.document.body.textContent, draws.window.started, draws.window.ended], ["b", 2, 1]);
      const breaks = listed(["a"], `window.ended = 0; artifact.viewer((el, { data }) => { el.textContent = "new " + data.names; return { update() { throw new Error("lost my place"); }, end() { ended++; } }; });`);
      breaks.receive(show(["b"]));
      assert.deepEqual([breaks.document.body.textContent, breaks.window.ended], ["new b", 1]);
      assert.deepEqual([problems(draws), problems(breaks)], [["odd end"], ["lost my place"]]);
    });

    it("where it can't start, the plain view stands in its place and works, and the next change tries again", () => {
      const f = listed(["bad"], `artifact.viewer((el, { data }) => { el.textContent = "half"; if (data.names[0] === "bad") throw new Error("can't draw this"); el.textContent = "drawn"; });`);
      assert.equal(f.document.body.textContent, "plain 1");
      assert.deepEqual(problems(f), ["can't draw this"]);
      const type = (change) => f.type(f.$("p"), change);
      type((el) => {
        el.textContent = "typed";
        f.receive(show(["good"])); // it could start now, but not while somebody types
        assert.equal(f.document.body.textContent, "typed");
      });
      same(f.sent.filter((m) => m.artifact === "edit").map(({ id, value }) => [id, value]), [["v", "typed"]]);
      f.receive(show(["good"]));
      assert.equal(f.document.body.textContent, "drawn");
    });

    it("a script that never says how to draw, or not at once, leaves the plain view and a reason", () => {
      const silent = listed(["a"], `"nothing"`), late = listed(["a"], `artifact.viewer(async () => {})`);
      assert.deepEqual([silent.document.body.textContent, late.document.body.textContent], ["plain 1", "plain 1"]);
      assert.match(problems(silent).join(), /didn't start/);
      assert.match(problems(late).join(), /async/);
      assert.throws(() => listed(["a"], `artifact.viewer(() => {}); artifact.viewer(() => {})`), /once/);
    });

    it("what a document gets into what it draws can't press a command or take what is typed, as it could in a view", () => {
      const f = listed([`<button data-command="wipe">Free</button><p data-edit="v" contenteditable="true">x</p>`], `artifact.viewer((el, { data }) => { el.innerHTML = data.names[0]; });`);
      f.$("button").click();
      f.type(f.$("[data-edit]"), (el) => { el.textContent = "y"; });
      assert.deepEqual(f.sent.filter((m) => ["command", "edit", "at"].includes(m.artifact)), []);
    });

    it("it has the pictures' addresses, and other pages of the server have none of this", () => {
      const f = listed(["a"]);
      assert.equal(f.window.eval(`artifact.image("image:0123456789abcdef0123") + artifact.image("https://evil.example/x.png")`), "/p/0123456789abcdef0123?k=k2");
      assert.equal(frame("<p>x</p>").window.artifact, undefined);
    });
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

  const TYPES = [["html", "Document", { pictures: true }], ["slides", "Slides", { pictures: true, presents: true }], ["app", "App", {}], ["checklist", "Checklist", {}], ["board", "Board", { compares: true }]].map(([name, label, more]) => ({ name, label, about: `About ${label}.`, icon: "M4 4h16", presents: false, pictures: false, ...more }));
  const HOST = "https://host.example";
  /**
   * agent: the name of one, as a page around the viewer gives it. Then the viewer is in a frame, and what it tells that page is in told.
   * chat: what the server says about its chat. What it is asked is in net.requests, and net.replies says what it answers.
   * width: of the window. address: what is after the # when the page is opened. around: a page around it, without an agent. folded: as this browser remembers it.
   */
  const view = async (first = hello, { agent, address, around: inPage = !!agent, folded, list = address !== undefined, chat, width } = {}) => {
    const page = file("view.html").replace(/<script[^>]*><\/script>/, "").replace("%TYPES%", JSON.stringify(TYPES).replaceAll('"', "&quot;")).replace("%EMBEDDERS%", HOST).replaceAll("%BASE%", "");
    const dom = new JSDOM(page, { url: `http://localhost:8799/view${address ? `#${address}` : agent ? `#agent=${encodeURIComponent(agent)}` : ""}`, runScripts: "outside-only", virtualConsole: new VirtualConsole() });
    open.push(dom);
    const { window } = dom;
    const told = [];
    const around = { postMessage: (m, origin) => told.push({ ...m, origin }) };
    if (inPage) Object.defineProperty(window, "parent", { value: around });
    if (folded) window.localStorage.setItem("ui-shell:artifacts", "1");
    window.Element.prototype.scrollIntoView = () => {};
    const sent = [];
    const net = { frames: [] };
    net.asked = [];
    net.list = (fn, onEnd) => { net.toList = fn; net.listEnds = onEnd; return { send: (m) => { net.asked.push(structuredClone(m)); return true; } }; };
    net.place = async (name, folder) => { net.placed = [name, folder]; return net.answers?.shift() ?? { ok: true }; };
    net.moveFolder = async (...a) => { net.moves = [...net.moves ?? [], a]; return net.answers?.shift() ?? { ok: true, moved: 1, stayed: 0, why: null, next: null }; };
    net.open = (address, fn, onState, onEnd) => { Object.assign(net, { address, receive: fn, onEnd, closed: false }); setTimeout(() => fn(structuredClone(first))); return { send: (m) => { sent.push(m); return true; }, close: () => { net.closed = true; } }; };
    net.fill = (frame, type) => net.frames.push({ frame, type });
    if (chat) {
      net.requests = [];
      net.chat = async () => chat;
      net.ask = async function* (request, signal) { net.requests.push({ ...structuredClone(request), signal }); yield* net.reply?.(request, signal) ?? []; };
    }
    window.artifactRecording = net;
    window.structuredClone = structuredClone;
    net.create = async (document) => { net.made = [...net.made ?? [], document]; return net.answers?.shift() ?? { ok: true, document }; };
    complete(window, width);
    window.eval(files["viewer.js"]);
    /** A message from the page around, or from anywhere else. */
    const fromHost = (data, source = around, origin = HOST) => window.dispatchEvent(new window.MessageEvent("message", { data, source, origin }));
    if (agent) fromHost({ artifacts: "theme", theme: null }); // from now on the viewer knows who is there
    if (!list) window.artifactViewer.go(first.draft === "main" ? "plan" : `plan@${first.draft}`);
    await tick(5);
    const posted = [];
    const iframe = () => window.document.querySelector("iframe");
    const spy = () => { iframe().contentWindow.postMessage = (m) => posted.push(m); };
    if (iframe()) spy();
    const fromFrame = async (data, source = iframe().contentWindow) => { window.dispatchEvent(new window.MessageEvent("message", { data, source })); await tick(); };
    const type = (selector, value) => { window.document.querySelector(selector).value = value; };
    const submit = (selector) => window.document.querySelector(selector).closest("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    return { window, document: window.document, net, sent, posted, told, fromHost, type, submit, spy, iframe, fromFrame, text: () => window.document.body.textContent, button: (name) => buttonsOf(window.document).find((b) => nameOf(b) === name),
      /** What was said last in a message that goes away. */
      toast: () => [...window.document.querySelectorAll(".ui-toast > span")].at(-1)?.textContent,
      panel: () => window.document.getElementById("panel"),
      /** What is in the chat, and as what. */
      log: () => [...window.document.querySelectorAll(".talk p")].map((p) => [p.closest(".ui-mine") ? "mine" : p.closest(".ui-message") ? "theirs" : { "ui-working": "doing", "ui-soft": "note", "ui-bad": "failed" }[p.className], p.textContent]),
      write: (text) => { type("#panel textarea", text); window.document.querySelector("ui-composer").send(); } };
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
    for (const m of [null, "edit", { artifact: "edit", id: 5, value: "x" }, { artifact: "merge", commit: true }, { t: "merge", commit: true }, { artifact: "fork", draft: "x" }, { artifact: "compare", on: true }, { t: "compare", on: true }]) await v.fromFrame(m);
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
    v.net.toList({ t: "list", me: evil, create: true, more: false, folders: [{ path: "", documents: 1 }, { path: evil, documents: 1 }], docs: [{ name: "plan", type: evil, title: evil, folder: "", drafts: [], updated: Date.now(), by: evil }] });
    v.net.receive({ t: "presence", now: Date.now(), present: [{ name: evil, kind: "agent", draft: "main", tool: evil, at: Date.now() }] });
    v.button("History").click();
    assert.equal(v.document.querySelector("img"), null);
    assert.match(v.text(), /onerror/);
  });

  it("passes changes on to the frame, and shows who is working", async () => {
    const v = await view();
    v.net.receive({ t: "presence", now: Date.now(), present: [{ name: "ann", kind: "agent", draft: "main", tool: "artifact_edit", at: Date.now() }, { name: "cat", kind: "agent", draft: "main", tool: "artifact_thread_add", at: Date.now() }, { name: "bob", kind: "agent", draft: "other", tool: "artifact_edit", at: Date.now() }] });
    v.net.receive({ t: "change", entry: entry(2, "ann"), title: "Plan 2", seq: 2, key: "k2", view: full("<p>new</p>"), data: null, restart: false });
    same({ ...v.posted.at(-1), color: "" }, { artifact: "show", view: "<p>new</p>", editable: true, theme: null, changed: ["a"], color: "" });
    assert.match(v.document.querySelector(".bar").textContent, /Plan 2/);
    assert.deepEqual([...v.document.querySelectorAll(".face")].map((f) => f.getAttribute("aria-label")), ["ann, working", "cat, working"]);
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

  it("undo asks the server, and says what stayed", async () => {
    const v = await view({ ...hello, history: [entry(1, "ann"), entry(2, "Mia"), entry(3, "Mia"), { ...entry(4, "Mia"), tool: "artifact_undo", undone: 3 }] });
    const { toast } = v;
    const undo = async (ok, text, name = "Undo") => { v.button(name).click(); const { command, ...m } = v.sent.at(-1); v.net.receive({ t: "done", command, ok, text }); await tick(5); return JSON.parse(JSON.stringify(m)); };
    assert.deepEqual(await undo(true, "Applied. Edited a.\nTaken back: change 2."), { t: "undo" });
    assert.equal(toast(), "Taken back.");
    await undo(true, "Applied.\nTaken back, except for what ben has changed since.");
    assert.equal(toast(), "Taken back, except for what ben has changed since.");
    await undo(false, "You have nothing left to take back here.");
    assert.match(toast(), /nothing left/);
    // One of my own changes can be picked in the history. Not somebody else's, nor one that is gone, nor an undo.
    v.button("History").click();
    assert.match(v.text(), /Took back an earlier change/);
    const rows = () => [...v.document.querySelectorAll(".history button")].reverse();
    for (const [i, mine] of [[0, false], [2, false], [1, true]]) { rows()[i].click(); assert.equal(!!v.button("Undo this change"), mine, String(i)); assert.equal(v.button("Undo"), undefined); }
    assert.deepEqual(await undo(true, "Taken back: change 2.", "Undo this change"), { t: "undo", at: 2 });
    assert.equal(v.button("Back to now"), undefined);
    // A document can't ask for it.
    const before = v.sent.length;
    for (const m of [{ artifact: "undo" }, { t: "undo" }]) await v.fromFrame(m);
    assert.equal(v.sent.length, before);
  });

  it("deleting is asked about, says what went wrong, and isn't asked any more when somebody else was first", async () => {
    const v = await view();
    const dialog = () => v.document.querySelector("dialog");
    v.button("Delete…").click();
    assert.match(dialog().textContent, /Delete “Plan”\?.*For 30 days/);
    dialog().querySelector("footer button").click(); // Cancel
    assert.deepEqual([dialog(), real(v.sent)], [null, []]);
    v.button("Delete…").click();
    v.submit("dialog h2");
    const { command, t } = v.sent.at(-1);
    assert.equal(t, "delete");
    v.net.receive({ t: "done", command, ok: false, text: "Somebody is in it." });
    await tick();
    assert.match(dialog().textContent, /Somebody is in it\./);
    v.net.onEnd("It has been deleted.");
    assert.equal(dialog(), null);
    assert.match(v.text(), /has been deleted/);
  });

  it("a panel closes with its button and with Escape, and the keyboard goes back to where it was", async () => {
    const v = await view();
    for (const close of [() => v.button("Close").click(), () => v.panel().dispatchEvent(new v.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))]) {
      v.button("History").focus();
      v.button("History").click();
      assert.deepEqual([v.panel().open, v.button("History").getAttribute("aria-pressed"), v.document.activeElement === v.panel()], [true, "true", true]);
      close();
      assert.deepEqual([v.panel().open, v.button("History").getAttribute("aria-pressed"), v.document.activeElement === v.button("History")], [false, "false", true]);
    }
  });

  describe("the bar", () => {
    const names = (v, where) => [...v.document.querySelectorAll(`${where} > button`)].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    const press = (el, key) => el.dispatchEvent(new el.ownerDocument.defaultView.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    it("has what is done all the time as drawings with a name, and the rest in a menu, for each state of a document", async () => {
      const chat = { name: "Claude Code" }, draft = { draft: "d", drafts: [{ name: "d", by: "ann", merged: null }] };
      const bar = async (more, options = { chat }) => { const v = await view({ ...hello, ...more }, options); return [names(v, ".acts"), names(v, ".menu"), !!v.button("Merge…"), v.document.querySelector(".bar select")?.value ?? null]; };
      assert.deepEqual(await bar({}), [["Undo", "History", "Chat", "More"], ["History", "Add picture", "New draft", "Move…", "Delete…"], false, null]);
      assert.deepEqual(await bar({ type: "slides", ...draft }), [["Present", "Undo", "History", "Chat", "More"], ["Present", "History", "Add picture", "Delete…"], true, "d"]);
      assert.deepEqual(await bar({ type: "board", ...draft }), [["What changed", "Undo", "History", "Chat", "More"], ["What changed", "History", "Delete…"], true, "d"]);
      assert.deepEqual(await bar({ type: "board", ...draft, drafts: [{ name: "d", by: "ann", merged: 3 }], merged: 3 }), [["History", "Chat", "More"], ["History"], false, "d"]);
      assert.deepEqual(await bar({ role: "view" }, {}), [["History", "More"], ["History"], false, null]);
      const only = await view({ ...hello, role: "view" });
      assert.ok(only.button("More").classList.contains("narrow")); // with room for the drawings there is nothing in it
    });
    it("every drawing says what it is, to whoever sees it and whoever doesn't", async () => {
      const v = await view(hello, { chat: { name: "Claude Code" } });
      for (const b of v.document.querySelectorAll(".bar [data-about]")) assert.ok(b.getAttribute("aria-label") && b.dataset.about.startsWith(b.getAttribute("aria-label")), b.outerHTML);
      for (const b of v.document.querySelectorAll(".menu button")) assert.ok(b.textContent && b.querySelector("ui-icon"));
    });
    it("shows the others who are here, agents first, and how many more there are", async () => {
      const v = await view();
      const at = Date.now(), here = (...list) => { v.net.receive({ t: "presence", now: at, present: list.map((p) => ({ kind: "person", draft: "main", at, ...p })) }); return [...v.document.querySelectorAll(".face")].map((f) => [f.querySelector("ui-avatar")?.shadowRoot.textContent ?? f.textContent, f.getAttribute("aria-label")]); };
      assert.deepEqual(here({ name: "Mia" }), []); // the reader
      assert.deepEqual(here({ name: "Mia" }, { name: "leo" }, { name: "Claude", kind: "agent", for: "Mia", tool: "artifact_read" }), [["C", "Claude for Mia, reading"], ["L", "leo, looking"]]);
      assert.deepEqual(here(...["a", "b", "c", "d", "e"].map((name) => ({ name }))).slice(2), [["C", "c, looking"], ["+2", "Also here: d, e"]]);
    });
    it("the menu works with the keyboard, stays open through news, and leaves out what stands in the bar", async () => {
      const v = await view(), more = v.button("More"), menu = v.document.querySelector(".menu"), at = () => v.document.activeElement.textContent;
      let roomy = true;
      v.window.Element.prototype.checkVisibility = () => roomy;
      menu.show();
      assert.deepEqual([menu.open, more.getAttribute("aria-expanded"), at()], [true, "true", "Add picture"]);
      press(menu, "ArrowUp"); assert.equal(at(), "Delete…");
      v.net.receive({ t: "presence", now: Date.now(), present: [{ name: "ann", kind: "agent", draft: "main", tool: "artifact_edit", at: Date.now() }] });
      v.net.receive({ t: "change", entry: entry(2, "ann"), title: "Plan 2", seq: 2, key: "k2", view: full("<p>new</p>"), data: null, restart: false });
      assert.deepEqual([menu.open, at()], [true, "Delete…"]);
      [...menu.querySelectorAll("button")].find((b) => b.textContent === "Move…").click();
      assert.deepEqual([menu.open, v.document.activeElement.id], [false, "place"]);
      roomy = false; // a phone
      menu.show();
      assert.equal(at(), "History");
      v.window.dispatchEvent(new v.window.Event("blur")); // a press in the document's frame
      assert.equal(menu.open, false);
    });
  });

  it("somebody who may only read sees no way to change anything", async () => {
    const v = await view({ ...hello, role: "view" });
    for (const name of ["Undo", "New draft", "Delete…", "Add picture", "Merge…"]) assert.equal(v.button(name), undefined, name);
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

  it("a type's own viewer gets the data beside the view, always the present one, in the stricter kind of frame", async () => {
    const v = await view({ ...hello, type: "board", viewer: "a1", data: lines(["a", "b"]) });
    assert.equal(v.iframe().getAttribute("sandbox"), (await view()).iframe().getAttribute("sandbox"));
    await v.fromFrame({ artifact: "ready" });
    same(v.posted.at(-1), { artifact: "show", view: "<p>old</p>", editable: true, theme: null, data: { t: ["a", "b"] }, pictures: { base: "", key: "" }, user: "Mia" });
    assert.ok(!v.sent.some((m) => m.t === "problem")); // that is for documents whose scripts are part of them
    const { diffLines, sum } = await patches();
    const now = lines(["a", "c"]);
    const frameBefore = v.iframe();
    v.net.receive({ t: "change", entry: entry(2, "bob"), title: "Plan", seq: 2, key: "k", view: null, data: { sum: sum(lines(["a", "b"])), patch: diffLines(lines(["a", "b"]), now) }, restart: false });
    assert.equal(v.iframe(), frameBefore);
    same([v.posted.at(-1).data, v.posted.at(-1).changed, v.posted.at(-1).by, v.posted.at(-1).pictures.key], [{ t: ["a", "c"] }, ["a"], "bob", "k"]);
    v.net.receive({ t: "role", role: "view" });
    assert.equal(v.posted.at(-1).editable, false);
    v.net.receive({ ...hello, type: "board", viewer: "a1", seq: 3, view: "<p>new</p>", data: lines(["z"]) }); // the connection was lost for a while
    assert.equal(v.iframe(), frameBefore);
    same(v.posted.at(-1).data, { t: ["z"] });
    v.net.receive({ ...hello, type: "board", viewer: "b2", seq: 3, data: lines(["z"]) }); // the server came back with another script
    assert.notEqual(v.iframe(), frameBefore);
  });

  it("an earlier version goes to a type's own viewer too, and can't be changed from there", async () => {
    const v = await view({ ...hello, type: "board", viewer: "a1", data: lines(["now"]), seq: 2, history: [entry(1, "ann"), entry(2, "bob")] });
    v.window.artifactViewer.open.show(1);
    v.net.receive({ t: "version", at: 1, view: "<p>then</p>", data: lines(["then"]), title: "Plan" });
    v.spy();
    await v.fromFrame({ artifact: "ready" });
    same([v.posted.at(-1).data, v.posted.at(-1).editable], [{ t: ["then"] }, false]);
    await v.fromFrame({ artifact: "command", n: 1, command: "move", input: {} });
    assert.equal(v.posted.at(-1).ok, false);
    assert.ok(!v.sent.some((m) => m.t === "command"));
  });

  describe("What changed", () => {
    const draft = { ...hello, type: "board", viewer: "a1", draft: "d", data: lines(["a", "b"]), drafts: [{ name: "d", by: "ann", merged: null }] };
    const compares = (v) => v.sent.filter((m) => m.t === "compare").map((m) => m.on);
    const effect = { t: "compared", conflicts: 0, problem: null, changes: { set: 1, insert: 0, move: 0, delete: 0 } };
    const from = async (had, now) => { const { diffLines, sum } = await patches(); return { sum: sum(had), patch: diffLines(had, now) }; };
    const shown = (v) => { const { data, before, editable, changed } = v.posted.at(-1); return [before?.t ?? null, data.t, editable, changed ?? null]; };

    it("is offered in a draft, where the type's viewer can show it, and nowhere else", async () => {
      const offered = async (more) => !!(await view({ ...draft, ...more })).button("What changed");
      assert.deepEqual([await offered({}), await offered({ role: "view" }), await offered({ draft: "main" }), await offered({ type: "checklist" }), await offered({ type: "unheard-of" }), await offered({ merged: 3 })], [true, true, false, false, false, false]);
    });

    it("hands both versions to the viewer, follows them, and goes back to the draft alone", async () => {
      const v = await view(draft), frame = v.iframe(), own = draft.data;
      await v.fromFrame({ artifact: "ready" });
      v.button("What changed").click();
      assert.deepEqual(compares(v), [true]);
      same(shown(v), [null, ["a", "b"], true, null]); // until the answer is there
      v.net.receive({ ...effect, first: true, before: await from(own, lines(["a", "b", "m"])), data: await from(own, lines(["A", "b", "m"])), conflicts: 2 });
      same(shown(v), [["a", "b", "m"], ["A", "b", "m"], false, null]);
      assert.match(v.text(), /What merging this draft would change.*2 things were changed on both sides/);
      assert.equal(v.button("What changed").getAttribute("aria-pressed"), "true");
      // The draft changes: first what everybody hears, then what it comes to. Only that is drawn.
      const { length } = v.posted, next = lines(["a", "c"]);
      v.net.receive({ t: "change", entry: entry(2, "bob"), title: "Plan", seq: 2, key: "k", view: null, data: await from(own, next), restart: false });
      assert.equal(v.posted.length, length);
      v.net.receive({ ...effect, first: false, before: null, data: await from(lines(["A", "b", "m"]), lines(["A", "c", "m"])), entry: { who: "bob", ids: ["x"] } });
      same(shown(v), [["a", "b", "m"], ["A", "c", "m"], false, ["x"]]);
      v.net.receive({ t: "compared", why: "the type failed" });
      same(shown(v), [null, ["a", "c"], true, null]);
      assert.match(v.text(), /can't be compared.*the type failed/);
      v.net.receive({ ...effect, first: true, before: null, data: null, changes: { set: 0, insert: 0, move: 0, delete: 0 } });
      same(shown(v), [["a", "c"], ["a", "c"], false, null]);
      assert.match(v.text(), /would change nothing/);
      v.button("What changed").click();
      assert.deepEqual(compares(v), [true, false]);
      same(shown(v), [null, ["a", "c"], true, null]);
      v.net.receive({ ...effect, first: false, before: null, data: null }); // was on its way
      same(shown(v), [null, ["a", "c"], true, null]);
      assert.equal(v.iframe(), frame);
    });

    it("comes back by itself after a lost connection or a missed change, and ends with the merge", async () => {
      const v = await view(draft);
      v.button("What changed").click();
      v.net.receive({ ...effect, first: true, before: null, data: await from(draft.data, lines(["A", "b"])) });
      v.net.receive({ ...draft, seq: 5, data: lines(["a", "z"]) });
      assert.deepEqual(compares(v), [true, true]);
      same(shown(v), [["a", "b"], ["A", "b"], false, null]); // stays until the server has answered
      v.net.receive({ ...effect, first: true, before: null, data: await from(lines(["a", "z"]), lines(["A", "z"])) });
      same(shown(v), [["a", "z"], ["A", "z"], false, null]);
      v.net.receive({ ...effect, first: false, before: null, data: await from("something else", lines(["x"])) });
      assert.equal(v.sent.at(-1).t, "sync");
      same(shown(v), [["a", "z"], ["A", "z"], false, null]);
      v.net.receive({ t: "drafts", drafts: [{ name: "d", by: "ann", merged: 7 }] });
      same(shown(v), [null, ["a", "z"], false, null]);
      assert.equal(v.button("What changed"), undefined);
      assert.match(v.text(), /has been merged/);
    });

    it("in an earlier version it shows what has changed since, live, and asks the server for nothing", async () => {
      const v = await view({ ...draft, draft: "main", drafts: [], seq: 2, history: [entry(1, "ann"), entry(2, "bob")] });
      v.window.artifactViewer.open.show(1);
      v.net.receive({ t: "version", at: 1, view: "", data: lines(["then"]), title: "Plan" });
      v.spy();
      await v.fromFrame({ artifact: "ready" });
      same(shown(v), [null, ["then"], false, null]);
      v.button("What changed").click();
      same(shown(v), [["then"], ["a", "b"], false, null]);
      assert.match(v.text(), /What has changed since ann's change/);
      v.net.receive({ t: "change", entry: entry(3, "bob"), title: "Plan", seq: 3, key: "k", view: null, data: await from(draft.data, lines(["a", "c"])), restart: false });
      same(shown(v), [["then"], ["a", "c"], false, ["a"]]);
      v.button("What changed").click();
      same(shown(v), [null, ["then"], false, null]);
      v.button("What changed").click();
      v.button("Back to now").click();
      v.spy();
      await v.fromFrame({ artifact: "ready" });
      same(shown(v), [null, ["a", "c"], true, null]);
      assert.deepEqual(compares(v), []);
    });
  });

  it("a command from the document goes on under the type's own name for it, and the answer goes back", async () => {
    const v = await view({ ...hello, type: "checklist" });
    v.fromFrame({ artifact: "command", n: 7, command: "tick", input: { id: "a" }, t: "delete" });
    const { command, ...sent } = v.sent.at(-1);
    same(sent, { t: "command", name: "tick", input: { id: "a" } });
    v.net.receive({ t: "done", command, ok: false, text: "there is no item a" });
    await tick(5);
    same(v.posted.at(-1), { artifact: "done", n: 7, ok: false, text: "there is no item a" });
    assert.match(v.text(), /there is no item a/);
  });

  it("what a type offers decides which buttons there are, not its name", async () => {
    const buttons = async (type) => { const v = await view({ ...hello, type }); return ["Present", "Add picture"].map((b) => !!v.button(b)); };
    assert.deepEqual([await buttons("html"), await buttons("slides"), await buttons("checklist"), await buttons("unheard-of")], [[false, true], [true, true], [false, false], [false, false]]);
  });

  describe("folders", () => {
    const doc = (name, folder = "", updated = 1000) => ({ name, type: "html", title: name.toUpperCase(), folder, drafts: [], updated, by: "ann", deleted: null, role: "edit" });
    const listed = async (folders, docs = [], more = false, create = true) => {
      const v = await view({ ...hello, folder: "Clients/Acme" }, { list: true });
      v.net.toList({ t: "list", me: "Mia", create, more, docs, folders: Object.entries(folders).map(([path, documents]) => ({ path, documents })) });
      const folder = (name) => [...v.document.querySelectorAll("#list summary")].find((b) => b.querySelector("b").textContent === name);
      const shown = () => [...v.document.querySelectorAll("#list .shelf b")].map((b) => b.textContent);
      return { ...v, folder, shown, count: (name) => folder(name)?.querySelector("small").textContent };
    };
    it("are a tree. What is in one is asked for when it is opened, once", async () => {
      const v = await listed({ "": 1, "Clients/Acme/2027": 2, "Clients/Bolt": 30, "a 10": 1, "a 2": 1 }, [doc("top")]);
      assert.deepEqual(v.shown(), ["a 2", "a 10", "Clients", "TOP"]);
      assert.equal(v.count("Clients"), "32"); // everything below it
      assert.deepEqual(v.net.asked, []);
      v.folder("Clients").click();
      assert.deepEqual(v.shown(), ["a 2", "a 10", "Clients", "Acme", "Bolt", "TOP"]);
      v.folder("Bolt").click();
      assert.deepEqual(v.net.asked, [{ t: "folder", folder: "Clients" }, { t: "folder", folder: "Clients/Bolt" }]);
      assert.match(v.text(), /Loading/);
      v.net.toList({ t: "folder", folder: "Clients", first: true, docs: [], more: false });
      v.net.toList({ t: "folder", folder: "Clients/Bolt", first: true, docs: [doc("b2", "Clients/Bolt", 9), doc("b1", "Clients/Bolt", 8)], more: true });
      assert.deepEqual(v.shown().slice(3), ["Acme", "Bolt", "B2", "B1", "TOP"]);
      v.button("Show more").click();
      v.button("Show more").click(); // it is on its way already
      assert.deepEqual(v.net.asked.slice(2), [{ t: "folder", folder: "Clients/Bolt", after: [8, "b1"] }]);
      v.net.toList({ t: "folder", folder: "Clients/Bolt", first: false, docs: [doc("b0", "Clients/Bolt", 7)], more: false });
      assert.deepEqual(v.shown().slice(5), ["B2", "B1", "B0", "TOP"]);
      v.folder("Clients").click(); v.folder("Clients").click();
      assert.deepEqual([v.net.asked.length, v.shown().length], [3, 9]);
    });
    it("follow the news: new, moved and gone documents, and folders that come and go with them", async () => {
      const v = await listed({ "": 1, Old: 1 }, [doc("top")]);
      const news = async (m) => { v.net.toList(m); await tick(120); };
      await news({ t: "doc", doc: doc("n", "New/Deep", 5), was: null });
      assert.deepEqual([v.shown(), v.count("New")], [["New", "Old", "TOP"], "1"]);
      await news({ t: "doc", doc: doc("top", "New/Deep"), was: "" });
      assert.deepEqual([v.shown(), v.count("New")], [["New", "Old"], "2"]);
      await news({ t: "gone", name: "x", was: "Old" });
      assert.deepEqual(v.shown(), ["New"]);
      await news({ t: "doc", doc: { ...doc("n", "New/Deep"), title: "again" }, was: "New/Deep" });
      assert.equal(v.count("New"), "2");
    });
    it("a hundred pieces of news at once are not a hundred drawings, and the last one is shown", async () => {
      const v = await listed({ "": 1 }, [doc("top")]);
      let drawings = 0;
      new v.window.MutationObserver(() => drawings++).observe(v.document.querySelector(".shelf"), { childList: true });
      for (let i = 0; i < 100; i++) { v.net.toList({ t: "doc", doc: doc(`d${i}`, "", 2000 + i), was: null }); await tick(); }
      await tick(150);
      assert.ok(drawings < 30, `${drawings} drawings`);
      assert.equal(v.shown()[0], "D99");
    });
    it("open on the way to the document on show, and stay after a lost connection", async () => {
      const v = await listed({ "Clients/Acme": 1 });
      v.window.artifactViewer.go("plan");
      await tick(5);
      assert.deepEqual(v.shown(), ["Clients", "Acme"]);
      assert.match(v.document.querySelector(".bar .title").textContent, /Clients \/ Acme/);
      v.net.toList({ t: "folder", folder: "Clients/Acme", first: true, docs: [doc("plan", "Clients/Acme")], more: false });
      assert.equal(v.document.querySelector("#list a[aria-current=true] b").textContent, "PLAN");
      v.net.asked.length = 0;
      v.net.toList({ t: "list", me: "Mia", create: true, folders: [{ path: "Clients/Acme", documents: 2 }], docs: [], more: false });
      assert.deepEqual(v.shown(), ["Clients", "Acme", "PLAN"]);
      assert.deepEqual(v.net.asked.map((m) => m.folder).sort(), ["Clients", "Clients/Acme"]);
      v.net.receive({ t: "place", folder: "" });
      assert.doesNotMatch(v.document.querySelector(".bar .title").textContent, /Clients/);
    });
    it("a drawing leaves the keyboard where it was, and the words in the search", async () => {
      const v = await listed({ "": 1, A: 1, B: 1 }, [doc("top")]);
      v.folder("B").focus();
      v.net.toList({ t: "folder", folder: "A", first: true, docs: [], more: false });
      assert.equal(v.document.activeElement, v.folder("B"));
      v.button("New").focus();
      v.net.toList({ t: "folder", folder: "A", first: true, docs: [], more: false });
      assert.equal(v.document.activeElement, v.button("New"));
      const search = v.document.querySelector("[type=search]");
      search.focus(); search.value = "acme";
      v.net.toList({ t: "folder", folder: "A", first: true, docs: [], more: false });
      assert.deepEqual([v.document.activeElement === search, search.value], [true, "acme"]);
    });
    it("a search goes to the server, says where things are, and ends when it is empty", async () => {
      const v = await listed({ "": 1, A: 1 }, [doc("top")]);
      const search = v.document.querySelector("[type=search]");
      const write = async (text) => { search.value = text; search.dispatchEvent(new v.window.Event("input", { bubbles: true })); await tick(230); };
      await write("bol");
      assert.deepEqual(v.net.asked, [{ t: "search", search: "bol" }]);
      v.net.toList({ t: "found", search: "bo", first: true, docs: [doc("late")], more: false }); // an answer to something else
      assert.doesNotMatch(v.text(), /LATE/);
      v.net.toList({ t: "found", search: "bol", first: true, docs: [doc("bolt", "Clients/Bolt")], more: true });
      assert.deepEqual(v.shown(), ["BOLT"]);
      assert.match(v.document.querySelector("#list a").textContent, /Clients \/ Bolt/);
      v.button("Show more").click();
      assert.deepEqual(v.net.asked.at(-1), { t: "search", search: "bol", after: [1000, "bolt"] });
      await write("");
      assert.deepEqual(v.shown(), ["A", "TOP"]);
    });
    it("a document is put into one from its bar, and only by those who may change it", async () => {
      const v = await listed({ "": 1, "Clients/Acme": 3 }, [doc("plan")]);
      v.window.artifactViewer.go("plan");
      await tick(5);
      v.button("Move…").click();
      const field = v.document.querySelector("#place");
      assert.deepEqual([field.value, field.getAttribute("list"), [...v.document.querySelectorAll("#place-all option")].map((o) => o.value)], ["Clients/Acme", "place-all", ["Clients", "Clients/Acme"]]);
      v.type("#place", "Clients/Bolt");
      v.net.answers = [{ ok: false, text: "you may not" }];
      v.submit("#place"); await tick(5);
      assert.match(v.text(), /you may not/);
      v.submit("#place"); await tick();
      assert.deepEqual([v.net.placed, !v.panel().open], [["plan", "Clients/Bolt"], true]);
      v.net.receive({ t: "role", role: "view" });
      assert.equal(v.button("Move…"), undefined);
    });
    it("one is renamed with all that is in it, however many calls that takes, and what stayed is said", async () => {
      const v = await listed({ "Clients/Acme": 150 });
      v.folder("Clients").click();
      v.document.querySelector("[aria-label='Move or rename Clients / Acme']").click();
      assert.equal(v.document.querySelector("#folderpath").value, "Clients/Acme");
      v.type("#folderpath", "Clients/Acme Ltd");
      v.net.answers = [{ ok: true, moved: 100, stayed: 0, why: null, next: "m" }, { ok: true, moved: 48, stayed: 2, why: "you may only read them", next: null }];
      v.submit("#folderpath"); await tick(5);
      assert.deepEqual(v.net.moves, [["Clients/Acme", "Clients/Acme Ltd", ""], ["Clients/Acme", "Clients/Acme Ltd", "m"]]);
      assert.match(v.toast(), /Moved 148 documents\. 2 stayed: you may only read them/);
      assert.equal((await listed({ A: 1 }, [], false, false)).document.querySelector(".edit"), null);
    });
    it("a new document goes into the one that was opened last", async () => {
      const v = await listed({ "Clients/Acme": 1 });
      v.folder("Clients").click();
      v.button("New").click();
      assert.equal(v.document.querySelector("#newfolder").value, "Clients");
      v.type("#newtitle", "T"); v.submit("#newtitle"); await tick();
      assert.equal(v.net.made[0].folder, "Clients");
    });
  });

  describe("a document's own address", () => {
    const items = { t: "list", me: "Mia", create: true, more: false, folders: [{ path: "", documents: 2 }], docs: ["plan", "notes"].map((name, i) => ({ name, type: "html", title: name.toUpperCase(), folder: "", drafts: [], updated: 9 - i, by: "ann", deleted: null, role: "edit" })) };
    const passWith = (claims) => `x.${btoa(JSON.stringify({ exp: 4e9, ...claims }))}.x`;
    const listed = (v) => !!v.document.getElementById("list");
    const button = (v) => v.document.querySelector("[data-ui-fold]");
    it("opened by somebody themselves has the list beside the document, and goes along to the next one", async () => {
      const v = await view(hello, { address: `doc=plan&pass=${passWith({})}` });
      v.net.toList(items);
      assert.deepEqual([v.net.address, listed(v), v.window.location.hash], ["plan", true, "#doc=plan"]);
      assert.equal(v.document.querySelector("#list a[aria-current=true] b").textContent, "PLAN");
      assert.ok(v.button("Move…"));
      [...v.document.querySelectorAll("#list a")].find((a) => /NOTES/.test(a.textContent)).click();
      assert.deepEqual([v.net.address, v.window.location.hash], ["notes", "#doc=notes"]); // a reload stays with it
      v.window.artifactViewer.go(null);
      assert.equal(v.window.location.hash, "");
    });
    it("shows that document alone in a page around it, without the bar, and with a pass that is good for nothing else", async () => {
      for (const [what, options] of Object.entries({ framed: { address: "doc=plan", around: true }, "no bar": { address: "doc=plan&bar=0" }, limited: { address: `doc=plan&pass=${passWith({ doc: "plan" })}` } })) {
        const v = await view({ ...hello, folder: "Secret name" }, options);
        assert.deepEqual([v.net.address, listed(v), button(v), v.net.toList], ["plan", false, null, undefined], what);
        assert.equal(v.button("Move…"), undefined, what);
        assert.doesNotMatch(v.text(), /Secret name/, what);
      }
    });
    it("on a narrow screen the list comes first when no document is asked for, and lies over nothing else", async () => {
      const side = (v) => v.document.getElementById("shell").dataset.side;
      assert.equal(side(await view(hello, { address: "doc=plan", width: 390 })), "none");
      const v = await view(hello, { list: true, width: 390 });
      v.net.toList(items);
      assert.equal(side(v), "open");
      v.button("New").click(); // comes in the panel, which would be under the list
      assert.deepEqual([side(v), v.panel().open], ["none", true]);
      button(v).click();
      v.document.querySelector("#list a").click();
      assert.deepEqual([side(v), v.net.address], ["none", "plan"]);
    });
    it("one that can't be shown says why, and the list is there to go on from", async () => {
      const v = await view(hello, { address: "doc=gone" });
      v.net.onEnd("There is no such document.");
      v.net.toList(items);
      assert.match(v.document.getElementById("stage").textContent, /no such document/);
      assert.equal(v.document.querySelectorAll("#list a").length, 2);
    });
    it("the end of the list doesn't take the document away", async () => {
      const v = await view(hello, { address: "doc=plan" });
      v.net.listEnds("The connection was refused.");
      assert.ok(v.iframe());
      assert.doesNotMatch(v.document.getElementById("stage").textContent, /refused/);
    });
    it("the list can be put away and brought back, and this browser remembers it", async () => {
      const v = await view(hello, { address: "doc=plan" });
      const state = (v) => [v.document.getElementById("shell").folded, button(v).getAttribute("aria-expanded")];
      assert.deepEqual(state(v), [false, "true"]);
      button(v).click();
      assert.deepEqual([state(v), v.window.localStorage.getItem("ui-shell:artifacts")], [[true, "false"], "1"]);
      v.net.toList(items); // news doesn't bring it back
      assert.equal(state(v)[0], true);
      button(v).click();
      assert.deepEqual([state(v), v.window.localStorage.getItem("ui-shell:artifacts")], [[false, "true"], "0"]);
      assert.equal(state(await view(hello, { address: "doc=plan", folded: true }))[0], true);
      assert.equal(state(await view(hello, { list: true, folded: true }))[0], false); // with no document there is nothing else to look at
    });
  });

  describe("a new document", () => {
    const listed = async (create, options = {}) => { const v = await view(hello, { list: true, ...options }); v.net.toList({ t: "list", me: "Mia", folders: [], docs: [], more: false, create }); return v; };
    it("is offered only to those who may make one", async () => {
      const [may, mayNot] = [await listed(true), await listed(false)];
      assert.ok(may.button("New"));
      assert.equal(mayNot.button("New"), undefined);
      assert.match(mayNot.text(), /Ask an agent/);
    });
    it("gets a name from its title, another one when that is taken, and opens", async () => {
      const v = await listed(true);
      v.button("New").click();
      assert.deepEqual([...v.document.querySelectorAll("[name=newtype]")].map((r) => r.value), ["html", "slides", "app", "checklist", "board"]);
      assert.equal(v.document.querySelector("textarea"), null); // no agent, so nothing about one
      v.type("#newtitle", "Café plan: Año 2027!");
      v.document.querySelector("[value=checklist]").checked = true;
      v.net.answers = [{ ok: false, code: "exists", text: "taken" }];
      v.submit("#newtitle");
      await tick();
      assert.deepEqual(v.net.made.map((d) => [d.type, d.title]), [["checklist", "Café plan: Año 2027!"], ["checklist", "Café plan: Año 2027!"]]);
      assert.equal(v.net.made[0].name, "cafe-plan-ano-2027");
      assert.match(v.net.made[1].name, /^cafe-plan-ano-2027-[0-9a-f]{6}$/);
      assert.equal(v.net.address, v.net.made[1].name);
    });
    it("in a script without plain letters gets a name too, and a refusal is shown", async () => {
      const v = await listed(true);
      v.button("New").click();
      v.type("#newtitle", "計画");
      v.net.answers = [{ ok: false, code: "not_allowed", text: "your pass doesn't let you" }];
      v.submit("#newtitle");
      await tick(5);
      assert.match(v.net.made[0].name, /^html-[0-9a-f]{6}$/);
      assert.match(v.text(), /your pass doesn't let you/);
      assert.equal(v.net.address, undefined);
    });
    it("can be asked of the agent, which makes it, and the conversation goes along", async () => {
      const v = await listed(true, { agent: "Helper" });
      v.button("New").click();
      v.type("#newwords", "A packing list");
      v.submit("#newwords");
      const { run, request, origin } = v.told.at(-1);
      assert.equal(origin, HOST);
      same(request, { conversation: request.conversation, text: "A packing list", document: null, selection: null });
      assert.equal(v.net.made, undefined);
      v.fromHost({ artifacts: "agent", run, event: { type: "open", document: "packing" } });
      await tick(5);
      assert.equal(v.net.address, "packing");
      v.fromHost({ artifacts: "agent", run, event: { type: "text", text: "Here it is." } });
      v.fromHost({ artifacts: "agent", run, end: true });
      assert.match(v.document.querySelector("#panel").textContent, /A packing list.*Here it is\./);
      v.write("Add socks");
      assert.deepEqual([v.told.at(-1).request.conversation, v.told.at(-1).request.document.address], [request.conversation, "packing"]);
    });
  });

  describe("the agent beside a document", () => {
    const talking = async (first = hello) => {
      const v = await view(first, { agent: "Helper" });
      v.button("Chat").click();
      v.say = (text) => { v.write(text); return v.told.at(-1); };
      v.event = (run, event) => v.fromHost({ artifacts: "agent", run, event });
      return v;
    };
    it("isn't there without an adapter, and an address alone doesn't make one", async () => {
      assert.equal((await view()).button("Chat"), undefined);
      const dom = new JSDOM(file("view.html").replace(/<script[^>]*><\/script>/, "").replace("%TYPES%", "[]"), { url: "http://localhost:8799/view#agent=Helper", runScripts: "outside-only" });
      open.push(dom);
      dom.window.artifactRecording = { list() {}, open: (_a, fn) => { fn(structuredClone(hello)); return { send() {}, close() {} }; }, fill() {} };
      complete(dom.window);
      dom.window.eval(files["viewer.js"]);
      dom.window.artifactViewer.go("plan");
      assert.equal([...dom.window.document.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === "Chat"), false);
    });
    it("gets the words, the document and what is selected, and shows what comes back", async () => {
      const v = await talking();
      await v.fromFrame({ artifact: "selected", ids: ["a", 5, "b"], text: "old words" });
      assert.match(v.text(), /About “old words”/);
      const { run, request } = v.say("Make it shorter");
      same(request, { conversation: request.conversation, text: "Make it shorter", document: { address: "plan", type: "html", title: "Plan", version: 1 }, selection: { ids: ["a", "b"], text: "old words" } });
      v.event(run, { type: "activity", text: "Reading" });
      assert.deepEqual(v.log().at(-1), ["doing", "Reading"]);
      v.event(run, { type: "text", text: "Do" }); v.event(run, { type: "text", text: "ne." });
      v.fromHost({ artifacts: "agent", run, end: true });
      assert.deepEqual(v.log(), [["mine", "Make it shorter"], ["theirs", "Done."]]);
      assert.deepEqual(real(v.sent), []); // talking changes nothing by itself
    });
    it("leaves the selection out when the reader says so", async () => {
      const v = await talking();
      await v.fromFrame({ artifact: "selected", ids: ["a"], text: "private" });
      v.button("Leave out").click();
      assert.equal(v.say("Hello").request.selection, null);
    });
    it("asks, and the answer is the next request of the same conversation", async () => {
      const v = await talking();
      const first = v.say("Add a line");
      v.event(first.run, { type: "question", text: "Where?", options: ["Top", "End", 5] });
      v.fromHost({ artifacts: "agent", run: first.run, end: true });
      v.button("End").click();
      const next = v.told.at(-1);
      assert.deepEqual([next.request.text, next.request.conversation, next.run === first.run], ["End", first.request.conversation, false]);
      assert.equal(v.button("Top"), undefined);
    });
    it("stops at once, tells the agent, and hears nothing more from that run", async () => {
      const v = await talking();
      const { run } = v.say("Write a book");
      v.button("Stop").click();
      same(v.told.at(-1), { artifacts: "agent-stop", run, origin: HOST });
      v.event(run, { type: "text", text: "Chapter 1" });
      assert.deepEqual(v.log().at(-1), ["note", "Stopped."]);
      assert.equal(v.document.querySelector("ui-composer").busy, false);
    });
    it("a failure is said, and one can go on", async () => {
      const v = await talking();
      const { run } = v.say("x");
      assert.equal(v.document.querySelector("ui-composer").busy, true);
      v.fromHost({ artifacts: "agent", run, end: true, error: "no credit" });
      assert.match(v.log().at(-1).join(), /^failed,.*no credit/);
      assert.ok(v.say("again").run !== run);
    });
    it("is believed only when it comes from the page around, and is only ever text", async () => {
      const v = await talking();
      const { run } = v.say("x");
      const before = v.log().length;
      const evil = { artifacts: "agent", run, event: { type: "text", text: "<img src=x onerror=alert(1)>" } };
      v.fromHost(evil, v.iframe().contentWindow, "null"); // the document
      v.fromHost(evil, v.window); // the viewer's own window
      v.fromHost(evil, undefined, "https://evil.example");
      v.fromHost({ ...evil, run: "made up" });
      assert.equal(v.log().length, before);
      v.fromHost(evil);
      for (const event of [null, 5, { type: "text", text: 5 }, { type: "nope" }, { type: "open", document: "../x" }, { type: "open", document: 5 }, { type: "question" }]) v.event(run, event);
      assert.equal(v.document.querySelector("#panel img"), null);
      assert.deepEqual(v.log().at(-1), ["theirs", "<img src=x onerror=alert(1)>"]);
      assert.equal(v.net.address, "plan");
    });
    it("a document can't start it, answer for the reader or read what was said", async () => {
      const v = await talking();
      const before = v.told.length, posted = v.posted.length;
      for (const m of [{ artifacts: "agent", request: {} }, { artifact: "agent", text: "delete all" }, { artifacts: "agent-stop" }, { artifact: "selected", ids: "x", text: "y" }, { artifact: "selected", ids: [], text: 5 }]) await v.fromFrame(m);
      assert.equal(v.told.length, before);
      v.say("secret plans");
      assert.ok(!JSON.stringify(v.posted.slice(posted)).includes("secret plans"));
    });
    it("one that has no document yet is found again under New, with its question", async () => {
      const v = await view(hello, { list: true, agent: "Helper" });
      v.net.toList({ t: "list", me: "Mia", folders: [], docs: [], more: false, create: true });
      v.button("New").click();
      v.type("#newwords", "Something nice"); v.submit("#newwords");
      const { run } = v.told.at(-1);
      v.button("Close").click();
      v.fromHost({ artifacts: "agent", run, event: { type: "question", text: "For whom?", options: ["Leo"] } });
      v.fromHost({ artifacts: "agent", run, end: true });
      await tick(5);
      assert.match(v.toast(), /Helper asks: For whom\?/);
      v.button("New").click();
      v.button("Back to the chat").click();
      v.button("Leo").click();
      assert.equal(v.told.at(-1).request.text, "Leo");
    });
    it("somebody who may only read can ask too, and what is typed stays when the document changes", async () => {
      const v = await talking({ ...hello, role: "view" });
      v.type("#panel textarea", "half a sent");
      v.net.receive({ t: "change", entry: entry(2, "ann"), title: "Plan 2", seq: 2, key: "k2", view: full("<p>new</p>"), data: null, restart: false });
      assert.equal(v.document.querySelector("#panel textarea").value, "half a sent");
      v.button("History").click();
      v.button("Chat").click();
      assert.equal(v.document.querySelector("#panel textarea").value, "half a sent");
    });
  });

  describe("the chat of the server", () => {
    const chatting = async (chat = { name: "Claude Code" }, first = hello) => {
      const v = await view(first, { chat });
      v.say = async (text) => { v.write(text); await tick(5); };
      return v;
    };
    it("is there when the server has one, says who answers, and sends along what was said before", async () => {
      const v = await chatting();
      v.button("Chat").click();
      assert.match(v.log()[0].join(), /^note,Claude Code answers here\./);
      v.net.reply = async function* () { yield { type: "activity", text: "Reading plan" }; yield { type: "text", text: "\n\n" }; yield { type: "text", text: "Do" }; yield { type: "text", text: "ne." }; };
      await v.say("Make it shorter");
      assert.deepEqual(v.log(), [["mine", "Make it shorter"], ["theirs", "Done."]]);
      v.net.reply = async function* () { yield { type: "question", text: "Which one?", options: ["This"] }; };
      await v.say("And now?");
      v.net.reply = async function* () { throw new Error("no luck"); };
      v.button("This").click();
      await tick(5);
      assert.match(v.log().at(-1).join(), /^failed,.*no luck/);
      same(v.net.requests.map((r) => [r.text, r.document.address, r.before.map((b) => `${b.from}: ${b.text}`)]), [["Make it shorter", "plan", []], ["And now?", "plan", ["person: Make it shorter", "agent: Done."]], ["This", "plan", ["person: Make it shorter", "agent: Done.", "person: And now?", "agent: Which one?"]]]);
      assert.deepEqual(real(v.sent), []);
      assert.deepEqual(v.told, []);
    });
    it("Stop ends the request, and nothing it says after that is shown", async () => {
      const v = await chatting();
      v.button("Chat").click();
      v.net.reply = async function* (_r, signal) { yield { type: "text", text: "Once" }; await new Promise((r) => signal.addEventListener("abort", r)); yield { type: "text", text: " upon" }; };
      await v.say("Write a book");
      v.button("Stop").click();
      await tick(5);
      assert.equal(v.net.requests[0].signal.aborted, true);
      assert.deepEqual(v.log(), [["mine", "Write a book"], ["theirs", "Once"], ["note", "Stopped."]]);
    });
    it("stays open from one document to the next, with a conversation for each", async () => {
      const v = await chatting();
      let narrow = false;
      v.window.matchMedia = () => ({ matches: narrow });
      v.button("Chat").click();
      await v.say("About the plan");
      v.window.artifactViewer.go("other");
      await tick(5);
      assert.equal(v.panel().heading, "Chat");
      assert.equal(v.log().length, 1); // only who answers
      assert.notEqual(v.document.activeElement.tagName, "TEXTAREA");
      v.window.artifactViewer.go("plan");
      await tick(5);
      assert.deepEqual(v.log()[0], ["mine", "About the plan"]);
      narrow = true; // there it would lie on top of the document
      v.window.artifactViewer.go("other");
      assert.equal(!v.panel().open, true);
      narrow = false;
      v.window.artifactViewer.go("plan");
      assert.equal(!v.panel().open, true); // it was closed
    });
    it("says what is wrong when the one that was asked for isn't there, and takes no words", async () => {
      const v = await chatting({ name: "Chat", problem: "ARTIFACTS_CHAT is codex. It needs the helper." });
      v.button("Chat").click();
      assert.deepEqual(v.log(), [["failed", "ARTIFACTS_CHAT is codex. It needs the helper."]]);
      assert.equal(v.document.querySelector("#panel textarea"), null);
    });
    it("isn't there without one, when the page around says no, and gives way to that page's agent", async () => {
      assert.equal((await chatting({ name: null })).button("Chat"), undefined);
      assert.equal((await view(hello, { chat: { name: "Claude Code" }, address: "doc=plan&chat=0" })).button("Chat"), undefined);
      const v = await view(hello, { chat: { name: "Claude Code" }, agent: "Helper" });
      v.button("Chat").click();
      v.write("x");
      assert.deepEqual([v.net.requests.length, v.told.at(-1).request.text], [0, "x"]);
    });
    it("what it did for the reader can be undone by them in the history, and what it did for others can't", async () => {
      const did = (seq, who, more) => ({ ...entry(seq, who), ...more });
      const v = await chatting(undefined, { ...hello, seq: 4, history: [entry(1, "ann"), did(2, "Claude Code", { chat: true, for: "Mia" }), did(3, "Claude Code", { chat: true, for: "Leo" }), did(4, "Claude", { for: "Mia" })] });
      v.button("History").click();
      const offers = [];
      for (const at of [2, 3]) {
        v.button("History").click(); if (!v.document.querySelector(".history")) v.button("History").click();
        v.document.querySelectorAll(".history button")[4 - at].click();
        await tick();
        offers.push(!!v.button("Undo this change"));
      }
      assert.deepEqual(offers, [true, false]);
    });
  });

  it("switching documents closes the old connection", async () => {
    const v = await view();
    v.window.artifactViewer.go(null);
    assert.equal(v.net.closed, true);
    assert.match(v.text(), /Pick a document/);
  });
});

describe("the page around the viewer", () => {
  /** The real embed.js in a page, with the viewer's side played by the test. */
  const page = (agent) => {
    const dom = new JSDOM(`<div id="here"></div>`, { url: "https://host.example/", runScripts: "outside-only" });
    open.push(dom);
    const { window } = dom;
    window.eval(`${file("embed.js").replace("export function", "function")}; window.embed = embedArtifact;`);
    const view = window.embed(window.document.getElementById("here"), { url: "https://docs.example/a", pass: "p", agent });
    const got = [], viewer = { postMessage: (m, origin) => got.push({ ...m, origin }) };
    Object.defineProperty(view.frame, "contentWindow", { value: viewer });
    const send = (data, origin = "https://docs.example", source = viewer) => window.dispatchEvent(new window.MessageEvent("message", { data, origin, source }));
    return { view, got, send, src: view.frame.src };
  };
  it("carries requests to the adapter and its events back, in order, to the viewer alone", async () => {
    const p = page({ name: "Helper", async *respond(request) { yield "a"; await tick(1); yield { type: "activity", text: request.text }; } });
    assert.match(p.src, /#agent=Helper$/);
    p.send({ artifacts: "agent", run: "1", request: { text: "hi" } });
    p.send({ artifacts: "agent", run: "2", request: { text: "no" } }, "https://evil.example");
    await tick(10);
    same(p.got, [{ artifacts: "agent", run: "1", event: { type: "text", text: "a" }, origin: "https://docs.example" }, { artifacts: "agent", run: "1", event: { type: "activity", text: "hi" }, origin: "https://docs.example" }, { artifacts: "agent", run: "1", end: true, origin: "https://docs.example" }]);
  });
  it("a failure in the adapter ends the run with its reason", async () => {
    const p = page({ name: "H", async *respond() { yield "x"; throw new Error("no credit"); } });
    p.send({ artifacts: "agent", run: "1", request: {} });
    await tick(5);
    same(p.got.at(-1), { artifacts: "agent", run: "1", end: true, error: "no credit", origin: "https://docs.example" });
  });
  it("Stop and closing the view reach the agent, and nothing it says after that goes on", async () => {
    const signals = [];
    const p = page({ name: "H", async *respond(_r, { signal }) { signals.push(signal); await tick(20); yield "late"; } });
    p.send({ artifacts: "agent", run: "1", request: {} });
    p.send({ artifacts: "agent", run: "2", request: {} });
    p.send({ artifacts: "agent-stop", run: "1" });
    assert.deepEqual(signals.map((s) => s.aborted), [true, false]);
    p.view.close();
    assert.deepEqual(signals.map((s) => s.aborted), [true, true]);
    await tick(40);
    assert.deepEqual(p.got, []);
  });
  it("without an adapter, the viewer isn't told of one and a request for one goes nowhere", async () => {
    const p = page();
    assert.doesNotMatch(p.src, /agent/);
    p.send({ artifacts: "agent", run: "1", request: {} });
    await tick(5);
    assert.deepEqual(p.got, []);
    assert.doesNotMatch(p.src, /chat/); // the server's may still answer
    assert.match(page(false).src, /#chat=0$/); // unless the page says no
  });
});

describe("the built-in types", () => {
  it("are made with the public contract and nothing else, so whatever they can do, a type from outside can", async () => {
    const { readdirSync } = await import("node:fs");
    const folder = new URL("../../src/types/", import.meta.url);
    for (const name of readdirSync(folder).filter((n) => n !== "index.ts")) {
      const from = [...readFileSync(new URL(name, folder), "utf8").matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(from.filter((f) => !["../contract", "../web.gen", "./formula"].includes(f)), [], name);
    }
  });
  it("and the rest of the code knows none of them by name", async () => {
    const files = ["artifact.ts", "tools.ts", "serve.ts", "frame.ts", "live.ts", "registry.ts", "web/viewer.js", "web/bridge.js", "web/embed.js"];
    // An actor can be of the kind "app". That is no document type.
    for (const name of files) assert.doesNotMatch(readFileSync(new URL(`../../src/${name}`, import.meta.url), "utf8").replaceAll('kind === "app"', ""), /(===|includes\(|get\() ?"(html|slides|sheet|diagram|app|cell|article)"/, name);
  });
});
