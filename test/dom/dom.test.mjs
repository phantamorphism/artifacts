// The two scripts that run in a browser, in a simulated one (jsdom). It has no layout, and does not enforce
// sandboxes or content policies: the document "Sandbox check" does that in a real browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";
import { files } from "../../scripts/web.mjs";
import { buttonsOf, complete, keyboard, nameOf } from "../page.mjs";

const file = (name) => readFileSync(new URL(`../../src/web/${name}`, import.meta.url), "utf8");
const open = [];
afterEach(() => open.splice(0).forEach((dom) => dom.window.close()));
/** Objects made inside jsdom have other prototypes, so compare what they hold. */
/** The server's own patches, so that both ends are tested against each other. */
const patches = async () => { const { stripTypeScriptTypes } = await import("node:module"); return import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(readFileSync(new URL("../../src/core/patch.ts", import.meta.url), "utf8")))}`); };
const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
const turn = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** Lets so much time pass, and then what was due meanwhile: on a busy machine that comes late, and some of it only leads to the next. */
const tick = async (ms = 0) => { await turn(ms); if (ms) for (let i = 0; i < 5; i++) await turn(1); };
/** Waits until this holds, for what has no moment of its own, such as a message that comes up. */
const soon = async (holds) => { for (const end = Date.now() + 5000; ;) { try { return holds(); } catch (e) { if (Date.now() > end) throw e; await turn(5); } } };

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

  describe("what is drawn around the document", () => {
    const text = `<article data-read data-id="r"><h1 data-id="t" data-edit="t">T</h1><p data-id="a" data-edit="a">A</p><p data-id="b" data-edit="b">B</p><p data-id="c" data-edit="c">C</p></article>`;
    const marks = [{ at: 4, ids: ["a", "b"], color: "#f60", fade: 1, about: "Claude, 2 minutes ago", what: "Edited 2 parts" }];
    /** As if each part were twenty high, one under the other. */
    const laid = (window) => { window.Element.prototype.getBoundingClientRect = function () { const i = [...window.document.querySelectorAll("[data-id]")].indexOf(this); return { top: i * 20, left: 40, right: 400, width: 360, height: 20, bottom: i * 20 + 20 }; }; };
    const drawn = (f) => new Promise((done) => f.window.requestAnimationFrame(() => setTimeout(done)));
    it("says beside each part who changed it last, and leads to that change. It is no part of the document", async () => {
      const f = frame(text); laid(f.window);
      f.receive({ artifact: "show", view: text, editable: true, marks }); await drawn(f);
      const lines = f.document.querySelectorAll(".by");
      assert.equal(lines.length, 1); // two parts under each other, one change
      assert.equal(lines[0].getAttribute("aria-label"), "Claude, 2 minutes ago: Edited 2 parts. Show this change");
      assert.ok(!f.document.body.contains(lines[0]));
      lines[0].click();
      same(f.sent.at(-1), { artifact: "look", at: 4 });
      f.receive({ artifact: "show", view: text, editable: true, marks: [] }); await drawn(f);
      assert.equal(f.document.querySelector(".by"), null);
    });
    it("the end of a text is never under the bar at the foot, whatever the type does with the page's padding", () => {
      const f = frame(text), html = f.document.documentElement, { body } = f.document, show = (room) => { f.receive({ artifact: "show", view: text, editable: true, room }); return [html.style.getPropertyValue("--room"), html.style.paddingBottom]; };
      body.style.paddingBottom = "116px"; // as the page has it by itself, with the bar's 88 in it
      assert.deepEqual(show(88), ["88px", ""]);
      body.style.paddingBottom = "0px"; // a type that fills its page
      assert.deepEqual(show(88), ["88px", "88px"]);
      body.style.paddingBottom = "28px";
      assert.deepEqual(show(88), ["88px", "60px"]);
      assert.deepEqual(show(0), ["0px", ""]);
    });
    it("the viewer's letters come beside a type's own, and not in the place of one with the same name", () => {
      const f = frame(text), added = [];
      const all = new Set([{ family: '"Theirs"' }, { family: "Geist Mono" }]);
      Object.defineProperty(f.document, "fonts", { value: { [Symbol.iterator]: () => all[Symbol.iterator](), get size() { return all.size; }, add: (face) => { added.push(face.family); all.add(face); } } });
      f.window.FontFace = class { constructor(family) { this.family = family; } async load() {} };
      const fonts = [["Geist", "100 900", 0], ["Geist Serif", "400", 0], ["Geist Mono", "100 900", 0]];
      f.receive({ artifact: "fonts", fonts });
      f.receive({ artifact: "fonts", fonts });
      assert.deepEqual(added, ["Geist", "Geist Serif"]);
    });
    it("is not there where a type has no text to read from top to bottom", async () => {
      const plain = text.replace(" data-read", ""), f = frame(plain); laid(f.window);
      f.receive({ artifact: "show", view: plain, editable: true, marks }); await drawn(f);
      assert.equal(f.document.querySelector(".by"), null);
    });
    it("shows whose change has just come in, and what an earlier version's own change was", async () => {
      const f = frame(text); f.window.Element.prototype.scrollIntoView = () => {};
      f.receive({ artifact: "show", view: text.replace(">A<", ">A2<"), editable: true, changed: ["a"], by: "<b>Ann</b>", color: "#f60" });
      assert.equal(f.$(".flag").textContent, "<b>Ann</b>"); // a name is text
      f.receive({ artifact: "show", view: text, editable: false, lit: { ids: ["b", "r"], color: "#06f" } });
      assert.deepEqual([...f.document.querySelectorAll("[data-lit]")].map((el) => el.dataset.id), ["b"]);
      f.receive({ artifact: "show", view: text, editable: true });
      assert.equal(f.$("[data-lit]"), null);
    });
    describe("what is different from before", () => {
      const was = `<article data-read data-id="r"><h1 data-id="t" data-edit="t">Plan</h1><p data-id="a" data-edit="a">We <strong>sell</strong> four things here.</p><ul data-id="u"><li data-id="l1" data-edit="l1">Load</li><li data-id="l2" data-edit="l2">Drive</li></ul></article>`;
      /** Shows a view with what it was before, and gives back the page as HTML without what is only for the frame itself. */
      const compare = (now, before, ids, more = {}) => {
        const f = frame(before, { editable: false }); f.window.Element.prototype.scrollIntoView = function () { f.scrolled = this; };
        f.receive({ artifact: "show", view: now, was: before, editable: false, lit: { key: "draft", ids, color: "#06f", colors: { a: "#f60" }, ...more } });
        return f;
      };
      const html = (el) => el.innerHTML.replace(/ data-(new|old)=""/g, "");

      it("is marked by the word, also across what is bold, in the color of whoever changed it", () => {
        const f = compare(was.replace("<strong>sell</strong> four things here.", "<strong>bring</strong> four good things"), was, ["a"]);
        assert.equal(html(f.$("[data-id=a]")), "We <strong><del>sell</del><ins>bring</ins></strong> four <ins>good</ins> things <del>here.</del>");
        assert.equal(f.$("[data-id=a]").style.getPropertyValue("--who"), "#f60");
        f.receive({ artifact: "show", view: was, editable: true }); // and nothing of it stays
        assert.equal(f.$("[data-id=a]").innerHTML, "We <strong>sell</strong> four things here.");
        assert.equal(f.$("ins, del, [data-lit], [data-gone]"), null);
      });

      it("what is new is marked whole, what has gone is struck out where it was, and what only looks different lights up", () => {
        const f = compare(was.replace(/<li data-id="l1".*?<\/li>/, "").replace("</ul>", `<li data-id="l3" data-edit="l3">Open <em>at</em> eight</li></ul><p data-id="b" data-edit="b"></p>`).replace('<h1 data-id="t"', '<h1 class="big" data-id="t"'), was, ["l3", "t", "b"]);
        assert.equal(html(f.$("[data-id=l3]")), "<ins>Open </ins><em><ins>at</ins></em><ins> eight</ins>");
        assert.deepEqual([...f.$("ul").children].map((li) => [li.textContent, "gone" in li.dataset]), [["Load", true], ["Drive", false], ["Open at eight", false]]);
        assert.deepEqual([...f.document.querySelectorAll("[data-lit]")].map((el) => el.dataset.id), ["t", "b"]);
        const all = compare(was.replace(/<ul.*<\/ul>/, ""), was, []);
        assert.equal(all.$("article").lastElementChild.outerHTML, `<ul data-gone=""><li>Load</li><li>Drive</li></ul>`);
        const none = compare(was.replace(/<li.*<\/li>/, ""), was, []);
        assert.deepEqual([...none.$("ul").children].map((li) => li.textContent), ["Load", "Drive"]);
      });

      it("a column that has gone keeps its place in every row, also in one that is new", () => {
        const row = (id, ...cells) => `<tr data-id="${id}">${cells.map((c) => (id === "h" ? `<th data-id="${c}">${c}</th>` : `<td data-id="${c}${id}">${c}${id}</td>`)).join("")}</tr>`;
        const table = (...rows) => `<table><tbody>${rows.join("")}</tbody></table>`;
        const f = compare(table(row("h", "A", "C"), row("1", "A", "C"), row("2", "A", "C")), table(row("h", "A", "B", "C"), row("1", "A", "B", "C")), ["2", "A2", "C2"]);
        assert.deepEqual([...f.document.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent + ("gone" in c.dataset ? "-" : "")).join()), ["A,B-,C", "A1,B1-,C1", "A2,-,C2"]);
      });

      it("a part that moved out of what was deleted isn't there twice", () => {
        const f = compare(was.replace(/<ul.*<\/ul>/, `<p data-id="l2" data-edit="l2">Drive</p>`), was, ["l2"]);
        assert.equal(f.$("article").textContent, "PlanWe sell four things here.LoadDrive");
      });

      it("nothing in a text, now or before, gets to be markup, and what has gone can't be pressed, picked or typed in", async () => {
        const evil = "&lt;img src=x onerror=alert(1)&gt; &lt;/del&gt;&lt;b&gt;bold&lt;/b&gt;", row = (id, text) => `<li data-id="${id}"><button data-command="tick" data-command-input="{}">x</button><span data-edit="${id}" data-plain contenteditable="true">${text}</span><input data-command="add" data-command-value="items"></li>`;
        const list = (...rows) => `<main><ul data-id="u">${rows.join("")}</ul></main>`;
        const f = compare(list(row("a", `${evil} now`)), list(row("a", `before ${evil}`), row("z", evil)), ["a"]);
        assert.deepEqual([...f.document.querySelectorAll("img, b")], []);
        assert.match(f.$("del").textContent, /before/);
        const gone = f.$("[data-gone]");
        assert.match(gone.textContent, /<img src=x onerror=alert\(1\)>/);
        assert.equal(gone.querySelector("[data-id], [data-edit], [data-command], [contenteditable], button:not([disabled]), input:not([disabled])"), null);
        const { length } = f.sent;
        gone.querySelector("button").click();
        assert.equal(f.sent.slice(length).filter((m) => m.artifact === "command").length, 0);
      });

      it("a text that is too long to go through word by word is marked whole, and a long one isn't slow", () => {
        const many = (n, word) => Array.from({ length: n }, (_, i) => `${word}${i}`).join(" "), p = (text) => `<article data-id="r"><p data-id="a" data-edit="a">${text}</p></article>`;
        const f = compare(p(many(2000, "b")), p(many(2000, "a")), ["a"]);
        assert.deepEqual([f.$("ins"), "lit" in f.$("[data-id=a]").dataset], [null, true]);
        const g = compare(p(`${many(20000, "a")} end`), p(many(20000, "a")), ["a"]);
        assert.equal(g.$("ins").textContent.trim(), "end");
      });

      it("the first of it comes into view once, and not again when more comes in", () => {
        const f = compare(was.replace("sell", "bring"), was, ["a"], { key: 4 });
        assert.equal(f.scrolled.tagName, "DEL");
        f.scrolled = null;
        f.receive({ artifact: "show", view: was.replace("sell", "make"), was, editable: false, lit: { key: 4, ids: ["a"], color: "#06f" } });
        assert.deepEqual([f.scrolled, html(f.$("strong"))], [null, "<del>sell</del><ins>make</ins>"]);
      });
    });
    describe("an agent's change, written out when it arrives", () => {
      const before = `<article data-read data-id="r"><p data-id="a" data-edit="a">We <strong>sell</strong> nine things.</p><p data-id="b" data-edit="b">The end</p><p data-id="l" data-edit="l">See <a href="#x">this</a> old</p></article>`, after = before.replace("sell", "bring").replace("nine things.", "four good things.");
      const change = (view, more = {}) => ({ artifact: "show", view, editable: true, changed: ["a"], by: "Claude", color: "#f60", pen: true, ...more });
      /** Everything is in view here, unless a test says otherwise. */
      const start = (view = before, more) => { const f = frame(view, more); f.window.Element.prototype.getBoundingClientRect = function () { return this.at ?? { top: 10, bottom: 30, left: 0, right: 50, width: 50, height: 20 }; }; f.p = f.$("[data-id=a]"); return f; };
      const plays = (f) => !!f.$("[data-pen]");
      const clean = (f, view) => { assert.equal(f.$("[data-pen], ins, del, [data-written]"), null); assert.equal(f.p.innerHTML, /data-id="a"[^>]*>(.*?)<\/p>/.exec(view)[1]); assert.equal(f.p.style.minHeight, ""); };

      it("starts from what was there, ends with what is there, and leaves the very same page behind", async () => {
        const f = start();
        f.receive(change(after));
        assert.ok(plays(f));
        assert.equal(f.$("[data-pen]").dataset.pen, "Claude");
        assert.match(f.p.textContent, /^We sell\s+nine\s+things\.$/);
        assert.equal(f.p.style.minHeight, "20px");
        assert.ok(!("changed" in f.p.dataset) && !f.$(".flag")); // one sign for it is enough
        const seen = new Set(); for (let i = 0; i < 40 && plays(f); i++) { seen.add(f.p.textContent); await tick(25); }
        assert.ok(seen.size > 3, [...seen].join(" | "));
        assert.equal(f.p.textContent.replace(/\s+/g, " "), "We bring four good things.");
        await tick(1300);
        clean(f, after);
      });

      it("any key, press, selection, step into it or newer document ends it at once, with everything in its place", async () => {
        const ends = {
          key: (f) => f.document.body.dispatchEvent(new f.window.KeyboardEvent("keydown", { key: "x", bubbles: true })),
          press: (f) => f.$("[data-id=b]").dispatchEvent(new f.window.Event("pointerdown", { bubbles: true })),
          selection: (f) => { const r = f.document.createRange(); r.selectNodeContents(f.$("[data-id=b]")); f.window.getSelection().addRange(r); f.document.dispatchEvent(new f.window.Event("selectionchange")); },
          focus: (f) => f.$("[data-id=b]").dispatchEvent(new f.window.FocusEvent("focusin", { bubbles: true })),
          presenting: (f) => f.receive({ artifact: "present", on: false }),
        };
        for (const [name, end] of Object.entries(ends)) {
          const f = start(); f.receive(change(after)); assert.ok(plays(f), name);
          end(f);
          clean(f, after);
        }
        const f = start(), next = after.replace("four", "five");
        f.receive(change(after));
        f.receive({ artifact: "show", view: next, editable: true, changed: ["a"] });
        clean(f, next);
        f.receive(change(next.replace("five", "six")));
        f.receive({ artifact: "theme", theme: "dark" }); // that is no reason
        assert.ok(plays(f));
      });

      it("whoever steps into the very words that are being written types in the whole text, and nothing of it is lost", async () => {
        const f = start(), { length } = f.sent;
        f.receive(change(after));
        await tick(60);
        f.type(f.p, (el) => { assert.equal(el.innerHTML, "We <strong>bring</strong> four good things."); el.append(" Yes!"); });
        same(f.sent.slice(length).filter((m) => m.artifact === "edit"), [{ artifact: "edit", id: "a", value: "We <strong>bring</strong> four good things. Yes!", base: "We <strong>bring</strong> four good things." }]);
      });

      it("somebody who is typing, or has something selected, sees the change and nothing moves", () => {
        const f = start(), b = f.$("[data-id=b]");
        b.dispatchEvent(new f.window.FocusEvent("focusin", { bubbles: true }));
        b.append(" is ne");
        f.receive(change(after));
        assert.ok(!plays(f));
        assert.deepEqual([f.p.textContent, b.textContent], ["We bring four good things.", "The end is ne"]);
        const g = start(), r = g.document.createRange();
        r.selectNodeContents(g.$("[data-id=b]")); g.window.getSelection().addRange(r);
        const nodes = [...g.$("[data-id=b]").childNodes];
        g.receive(change(after));
        assert.ok(!plays(g));
        assert.deepEqual([g.window.getSelection().toString(), g.$("[data-id=b]").childNodes[0] === nodes[0]], ["The end", true]);
      });

      it("isn't there with less motion, for what a person did, out of sight, in numbers, where something can be pressed, or when a lot changed", () => {
        const not = (why, run, view = after, more = {}, from = before) => { const f = start(from); run(f); f.receive(change(view, more)); assert.ok(!plays(f), why); assert.equal(f.$("ins, del"), null, why); };
        not("less motion", (f) => { f.system.matches = true; });
        not("no agent", () => {}, after, { pen: undefined });
        not("without a name", () => {}, after, { by: undefined });
        not("below", (f) => { f.p.at = { top: 9000, bottom: 9020, height: 20 }; });
        not("another tab", (f) => { Object.defineProperty(f.document, "visibilityState", { value: "hidden" }); });
        not("a link", () => {}, before.replace(" old", " new"), { changed: ["l"] });
        const cell = (v) => `<table><tr><td data-id="a" data-edit="a" data-plain data-source="${v}">${v}</td></tr></table>`, many = (v) => `<article>${"abcdef".split("").map((id) => `<p data-id="${id}" data-edit="${id}">${v}</p>`).join("")}</article>`;
        not("a number", () => {}, cell(8), {}, cell(7));
        not("many", () => {}, many("new"), { changed: [..."abcdef"] }, many("old"));
      });

      it("what is new is written from nothing, and a name or a text is never markup", () => {
        const f = start(), evil = "&lt;img src=x onerror=alert(1)&gt;";
        f.receive(change(before.replace("</article>", `<p data-id="n" data-edit="n">A ${evil} line</p></article>`), { changed: ["n"], by: "<b>Claude</b>" }));
        assert.deepEqual([f.$("[data-pen]").dataset.pen, f.$("[data-id=n]").textContent, f.$("[data-id=n] b, img")], ["<b>Claude</b>", "", null]);
        f.receive({ artifact: "present", on: false });
        assert.equal(f.$("[data-id=n]").innerHTML, `A ${evil} line`);
      });

      it("a document that carries our own marks keeps them, and can't keep the replay from ending", async () => {
        const mine = before.replace("nine things.", 'nine <span class="pen" data-pen="x" data-written="">things</span>.'), then = mine.replace("sell", "bring"), f = start(mine);
        f.receive(change(then));
        assert.equal(f.document.querySelectorAll("[data-pen=Claude]").length, 1);
        f.type(f.p, (el) => el.append(" Yes!"));
        assert.equal(f.p.innerHTML, 'We <strong>bring</strong> nine <span class="pen" data-pen="x" data-written="">things</span>. Yes!');
        assert.equal(f.$("[data-pen=Claude], ins, del"), null);
      });
    });
    it("numbers stand on the right, and nothing of that is saved", async () => {
      const table = `<article data-read><table><tr><th>Item</th><th>Price</th></tr><tr><td data-id="n" data-edit="n">Tart</td><td data-id="p" data-edit="p">$4</td></tr><tr><td>Bread</td><td>$7</td></tr></table></article>`, f = frame(table);
      f.receive({ artifact: "show", view: table, editable: true });
      assert.deepEqual([...f.document.querySelectorAll("[data-number]")].map((c) => c.textContent), ["Price", "$4", "$7"]);
      f.type(f.$("[data-id=p]"), (el) => { el.textContent = "$5"; });
      same(f.sent.filter((m) => m.artifact === "edit"), [{ artifact: "edit", id: "p", value: "$5", base: "$4" }]);
    });
    it("the viewer's keys go there, except while somebody types", async () => {
      const f = frame(text), sent = () => f.sent.filter((m) => m.artifact === "key").map((m) => [m.key, m.cmd]);
      f.receive({ artifact: "show", view: text, editable: true, keys: "Ctrl " });
      const press = (el, key, more) => el.dispatchEvent(new f.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
      press(f.document.body, "h"); press(f.document.body, "x"); press(f.document.body, "j", { ctrlKey: true }); press(f.document.body, "z", { ctrlKey: true });
      assert.deepEqual(sent(), [["h", false], ["j", true], ["z", true]]);
      const input = f.document.body.appendChild(f.document.createElement("input"));
      press(input, "h"); press(input, "z", { ctrlKey: true }); press(input, "k", { ctrlKey: true });
      assert.deepEqual(sent().slice(3), [["k", true]]);
    });
  });

  describe("Enter in a text", () => {
    const ENTER = { h1: "p", p: "p", li: "li" };
    const page = (...parts) => `<article data-id="r">${parts.map(([kind, id, text]) => `<${kind} data-id="${id}" data-edit="${id}">${text}</${kind}>`).join("\n")}</article>`;
    const START = [["h1", "h", "Plan"], ["p", "a", "Bread <em>and tarts</em>."]];
    const frameOf = (...parts) => {
      const f = frame("", { enter: ENTER });
      complete(f.window);
      f.window.matchMedia = () => f.system;
      const keys = keyboard(f.window), show = (more, ...to) => f.receive({ artifact: "show", editable: true, enter: ENTER, view: page(...to), ...more });
      show({}, ...parts);
      return { ...f, keys, show, texts: () => [...f.document.querySelectorAll("[data-edit]")].map((el) => `${el.localName}: ${el.innerHTML}`), last: (what) => JSON.parse(JSON.stringify(f.sent.filter((m) => m.artifact === what).at(-1) ?? null)), count: (what) => f.sent.filter((m) => m.artifact === what).length };
    };

    it("goes on in a new part at once, and nothing typed is lost before the server has it", () => {
      const f = frameOf(...START);
      f.keys.click(f.$("h1"));
      f.keys.type(" B\nWe open");
      const { next, ...split } = f.last("split");
      assert.match(next, /^[a-z2-9]{10}$/);
      assert.deepEqual(split, { artifact: "split", id: "h", value: "Plan B", rest: "", base: "Plan" });
      assert.deepEqual(f.texts(), ["h1: Plan B", "p: We open", "p: Bread <em>and tarts</em>."]);
      // Somebody else's change comes first. It knows nothing of the new one.
      f.show({ changed: ["a"] }, ["h1", "h", "Plan"], ["p", "z", "Theirs"], ["p", "a", "Cake."]);
      assert.deepEqual(f.texts(), ["h1: Plan", "p: We open", "p: Theirs", "p: Cake."]);
      f.keys.type(" at");
      // Then the one that has it, and only then the answer. What was typed since goes after it.
      f.show({ changed: ["h", next] }, ["h1", "h", "Plan B"], ["p", next, ""], ["p", "z", "Theirs"], ["p", "a", "Cake."]);
      f.keys.type(" eight");
      assert.equal(f.count("edit"), 0);
      f.receive({ artifact: "saved", id: next, ok: true });
      f.keys.press("Escape"); // takes back what nobody has saved
      assert.deepEqual([f.keys.at, f.texts()[1]], [null, "p: "]);
      f.keys.click(f.$(`[data-id="${next}"]`)); f.keys.type("We open at eight"); f.keys.at.blur();
      assert.deepEqual(f.last("edit"), { artifact: "edit", id: next, value: "We open at eight", base: "" });
    });

    it("what was typed before the answer came is sent when it has come", () => {
      const f = frameOf(...START);
      f.keys.click(f.$("h1")); f.keys.type("\nOne\nTwo");
      const [one, two] = f.sent.filter((m) => m.artifact === "split").map((m) => m.next);
      assert.deepEqual(f.last("split"), { artifact: "split", id: one, value: "One", rest: "", next: two, base: "" });
      f.keys.at.blur();
      assert.equal(f.count("edit"), 0);
      f.show({}, ["h1", "h", "Plan"], ["p", one, ""], ["p", "a", "x"]);
      f.receive({ artifact: "saved", id: one, ok: true });
      assert.deepEqual(f.texts(), ["h1: Plan", "p: ", "p: Two", "p: x"]); // the server will say "One" with its next view
      f.show({}, ["h1", "h", "Plan"], ["p", one, "One"], ["p", two, ""], ["p", "a", "x"]);
      f.receive({ artifact: "saved", id: two, ok: true });
      assert.deepEqual(f.last("edit"), { artifact: "edit", id: two, value: "Two", base: "" });
    });

    it("cuts a text at the cursor, with its tags on both sides, and what was chosen goes", () => {
      const f = frameOf(...START), p = f.$("p");
      f.keys.click(p, 10);
      f.keys.press("Enter");
      const { value, rest } = f.last("split");
      assert.deepEqual([value, rest], ["Bread <em>and </em>", "<em>tarts</em>."]);
      assert.equal(f.keys.at, f.document.querySelectorAll("p")[1]);
      f.keys.type("x");
      assert.equal(f.texts()[2], "p: x<em>tarts</em>.");
      const g = frameOf(...START), em = g.$("em").firstChild;
      g.keys.click(g.$("p"));
      g.window.getSelection().setBaseAndExtent(em, 0, em, 4);
      g.keys.press("Enter");
      assert.deepEqual([g.last("split").value, g.last("split").rest], ["Bread ", "<em>tarts</em>."]);
    });

    it("leaves a heading its words, ends typing where nothing follows, and leaves Shift+Enter and half-written letters alone", () => {
      const f = frameOf(...START, ["td", "c", "7"], ["pre", "x", "code"]);
      f.keys.click(f.$("h1"), 0); f.keys.press("Enter");
      assert.deepEqual([f.count("split"), f.keys.at], [0, f.$("h1")]);
      f.keys.click(f.$("pre")); f.keys.press("Enter");
      assert.deepEqual([f.count("split"), f.keys.at], [0, null]);
      f.keys.click(f.$("p"));
      for (const more of [{ shiftKey: true }, { isComposing: true }]) f.$("p").dispatchEvent(new f.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...more }));
      assert.equal(f.count("split"), 0);
      // A keyboard on a screen that only says what should happen.
      const e = new f.window.InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true });
      f.$("p").dispatchEvent(e);
      assert.deepEqual([e.defaultPrevented, f.count("split")], [true, 1]);
    });

    it("refused, it all goes back to where it came from, and on its way again from there", () => {
      const f = frameOf(...START);
      f.keys.click(f.$("h1")); f.keys.type("\nOne\nTwo");
      const [one, two] = f.sent.filter((m) => m.artifact === "split").map((m) => m.next);
      f.receive({ artifact: "saved", id: one, ok: false });
      f.receive({ artifact: "saved", id: two, ok: false });
      assert.deepEqual(f.texts(), ["h1: Plan One Two", "p: Bread <em>and tarts</em>."]);
      assert.equal(f.keys.at, f.$("h1"));
      f.receive({ artifact: "saved", id: "h", ok: true });
      f.keys.at.blur();
      f.receive({ artifact: "saved", id: "h", ok: true });
      assert.equal(f.last("edit").value, "Plan One Two");
    });

    it("Backspace takes out an empty one and goes on behind the one before, and nothing else", () => {
      const f = frameOf(...START);
      f.keys.click(f.$("p")); f.keys.press("Enter"); f.keys.press("Backspace");
      assert.deepEqual(f.last("drop"), { artifact: "drop", id: f.last("split").next, base: "" });
      assert.equal(f.keys.at, f.$("p"));
      f.keys.type("!");
      assert.deepEqual(f.texts(), ["h1: Plan", "p: Bread <em>and tarts</em>.!"]);
      f.keys.click(f.$("h1")); for (let i = 0; i < 9; i++) f.keys.press("Backspace");
      assert.deepEqual([f.count("drop"), f.keys.at, f.texts()[0]], [1, f.$("h1"), "h1: "]);
    });

    describe("where words only stand in for a title", () => {
      const NEW = `<article data-id="r"><h1 data-id="h" data-edit="h" data-stand-in="Untitled">Untitled</h1></article>`;
      const fresh = () => { const f = frameOf(); f.receive({ artifact: "show", editable: true, enter: ENTER, view: NEW }); return { ...f, h1: f.$("h1") }; };
      it("they are out of the way for whoever goes there, wherever they press", () => {
        for (const at of [0, 4, 8]) {
          const f = fresh();
          f.keys.click(f.h1, at); f.keys.type("Check page");
          assert.equal(f.h1.textContent, "Check page");
          f.keys.at.blur();
          assert.deepEqual(f.last("edit"), { artifact: "edit", id: "h", value: "Check page", base: "Untitled" });
          assert.equal(f.h1.dataset.standIn, undefined); // no longer pale, before the server has answered
        }
      });
      it("they come back when nothing is typed, and nothing is sent", () => {
        for (const leave of [(f) => f.keys.at.blur(), (f) => f.keys.press("Escape"), (f) => { f.keys.type("ab"); f.keys.press("Backspace"); f.keys.press("Backspace"); f.keys.at.blur(); }, (f) => { f.keys.type("ab"); f.keys.press("Escape"); }]) {
          const f = fresh();
          f.keys.click(f.h1); assert.equal(f.h1.textContent, "");
          leave(f);
          assert.deepEqual([f.h1.textContent, f.h1.dataset.standIn, f.count("edit")], ["Untitled", "Untitled", 0]);
        }
      });
      it("Enter leads past them, and Escape after something was saved goes back to that", async () => {
        const f = fresh();
        f.keys.click(f.h1); f.keys.type("\nFirst");
        const { value, base, rest } = f.last("split");
        assert.deepEqual([value, base, rest, f.h1.textContent, f.keys.at.textContent], ["Untitled", "Untitled", "", "Untitled", "First"]);
        const g = fresh();
        g.keys.click(g.h1); g.keys.type("Saved"); await tick(750);
        g.receive({ artifact: "saved", id: "h", ok: true });
        g.keys.type(" not"); g.keys.press("Escape");
        assert.deepEqual([g.h1.textContent, g.count("edit")], ["Saved", 1]);
      });
      it("somebody else's title comes in while one is there without a word", () => {
        const f = fresh();
        f.keys.click(f.h1);
        f.receive({ artifact: "show", editable: true, enter: ENTER, view: `<article data-id="r"><h1 data-id="h" data-edit="h">Menu</h1></article>` });
        assert.equal(f.h1.textContent, "");
        f.keys.at.blur();
        assert.deepEqual([f.h1.textContent, f.h1.dataset.standIn, f.count("edit")], ["Menu", undefined, 0]);
        f.keys.click(f.h1);
        assert.equal(f.h1.textContent, "Menu"); // a real one stays
      });
    });

    it("whoever types keeps the keyboard, whatever comes, goes or moves around them", () => {
      const f = frameOf(...START, ["p", "b", "Two"], ["p", "c", "Three"]), p = f.$("[data-id=b]");
      f.keys.click(p);
      for (const ids of ["habc", "hxabc", "hxbac", "bh", "hzyxbc", "cbah", "b"]) {
        f.show({}, ...[...ids].map((id) => [id === "h" ? "h1" : "p", id, id === "b" ? "Two" : id]));
        assert.equal([...f.document.querySelectorAll("[data-id]:not(article)")].map((el) => el.dataset.id).join(""), ids);
        assert.equal(f.keys.at, p, ids);
        f.keys.type(".");
      }
      assert.equal(p.textContent, "Two.......");
    });
  });

  describe("beginning something by hand", () => {
    const row = (n, real, cells = ["A", "B"]) => `<tr data-${real ? "id" : "next"}="${n}"><th>${n}</th>${cells.map((c) => `<td data-${real ? "id" : "next"}="${c}${n}" data-edit="${c}${n}" data-plain></td>`).join("")}</tr>`;
    const sheet = (...rows) => `<table data-grid><tbody>${rows.join("")}</tbody></table>`;
    const edits = (f) => f.sent.filter((m) => m.artifact === "edit").map(({ id, value }) => [id, value]);
    /** As somebody with a keyboard: into it, then what they type. jsdom gives the keyboard to nothing that is only editable. */
    const into = (f, el) => el.dispatchEvent(new f.window.FocusEvent("focusin", { bubbles: true }));
    const frameOf = (view, start) => {
      const f = frame(view, start);
      f.window.HTMLElement.prototype.focus = function () { f.at = this; into(f, this); };
      f.window.HTMLElement.prototype.blur = function () { this.dispatchEvent(new f.window.FocusEvent("focusout", { bubbles: true })); };
      f.window.Element.prototype.scrollIntoView = () => {};
      f.key = (el, key) => el.dispatchEvent(new f.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      return f;
    };

    it("what somebody types into goes on being the same element when it comes to be there", () => {
      const f = frameOf(sheet(row(1), row(2))), cell = f.$("[data-edit=A2]");
      f.type(f.$("[data-edit=A1]"), (el) => { el.textContent = "Bread"; });
      into(f, cell);
      cell.textContent = "Tar";
      f.receive({ artifact: "show", editable: true, view: sheet(row(1, true), row(2, true), row(3)), changed: ["1"] });
      assert.equal(f.$("[data-edit=A2]"), cell);
      assert.equal(cell.textContent, "Tar");
      cell.textContent = "Tart";
      cell.dispatchEvent(new f.window.FocusEvent("focusout", { bubbles: true }));
      same(edits(f), [["A1", "Bread"], ["A2", "Tart"]]);
      assert.equal(f.$("[data-edit=A2]").dataset.id, "A2");
    });

    it("Enter goes to the cell below in a table to fill in, and only there", () => {
      const f = frameOf(`<table data-grid><thead><tr><th></th><th><span data-edit="A" data-plain></span></th><th></th></tr></thead><tbody>${row(1)}${row(2)}</tbody></table>`);
      const go = (from) => { f.at?.blur(); f.at = null; const el = f.$(`[data-edit=${from}]`); into(f, el); f.key(el, "Enter"); return f.at?.dataset.edit ?? null; };
      assert.deepEqual([go("A"), go("B1"), go("B2")], ["A1", "B2", null]);
      const plain = frameOf(`<table><tr><td data-edit="x">1</td></tr><tr><td data-edit="y">2</td></tr></table>`);
      into(plain, plain.$("[data-edit=x]")); plain.key(plain.$("[data-edit=x]"), "Enter");
      assert.equal(plain.at, undefined);
    });

    it("the page says whether it can be changed, for what is only there then", () => {
      const f = frameOf(sheet(row(1)));
      assert.ok(f.document.documentElement.hasAttribute("data-editable"));
      f.receive({ artifact: "show", editable: false, view: sheet(row(1)) });
      assert.ok(!f.document.documentElement.hasAttribute("data-editable"));
    });

    const shape = (id, text = id) => `<div class="shape" data-id="${id}" data-command-target><span data-edit="${id}" data-plain>${text}</span></div>`;
    const ADD = `<button id="add" data-command="edit" data-command-input='{"add":[{"text":""}]}' data-command-then="type">Add</button>`;
    const JOIN = `<button id="join" data-command="edit" data-command-input="{}" data-command-pick="connect.0.from connect.0.to" aria-pressed="false">Join</button>`;
    const commands = (f) => f.sent.filter((m) => m.artifact === "command").map(({ command, input }) => ({ command, input }));

    it("what a command has put in is ready to be typed into, unless it was refused or somebody types elsewhere", () => {
      const f = frameOf(ADD + shape("a"));
      const press = () => { f.at = null; f.$("#add").click(); return f.sent.at(-1).n; };
      let n = press();
      f.receive({ artifact: "show", editable: true, view: ADD + shape("a") + shape("b", "") });
      assert.equal(f.at, null); // not before the answer
      f.receive({ artifact: "done", n, ok: true });
      assert.equal(f.at.dataset.edit, "b");
      f.at.blur();
      n = press();
      f.receive({ artifact: "done", n, ok: false });
      assert.equal(f.at, null);
      n = press();
      into(f, f.$("[data-edit=a]"));
      f.receive({ artifact: "show", editable: true, view: ADD + shape("a") + shape("b", "") + shape("c", "") });
      f.receive({ artifact: "done", n, ok: true });
      assert.equal(f.at, null);
    });

    it("a command that needs two parts asks for one after the other, and a press there doesn't edit", () => {
      const f = frameOf(JOIN + shape("a") + shape("b") + `<p id="else">x</p>`), root = f.document.documentElement;
      f.$("#join").click();
      assert.deepEqual([root.dataset.picking, f.$("#join").getAttribute("aria-pressed"), commands(f).length], ["0", "true", 0]);
      const down = new f.window.MouseEvent("mousedown", { bubbles: true, cancelable: true });
      f.$("[data-edit=a]").dispatchEvent(down);
      assert.ok(down.defaultPrevented);
      f.$("#else").click();
      assert.equal(root.dataset.picking, "0");
      f.$("[data-edit=a]").click();
      assert.equal(root.dataset.picking, "1");
      f.$("[data-edit=a]").click(); // twice on the same one is no arrow to itself
      // Somebody else changes something meanwhile. It goes on.
      f.receive({ artifact: "show", editable: true, view: JOIN + shape("a") + shape("b") + shape("c") });
      assert.deepEqual([root.dataset.picking, f.$("#join").getAttribute("aria-pressed")], ["1", "true"]);
      f.$("[data-edit=c]").click();
      same(commands(f), [{ command: "edit", input: { connect: [{ from: "a", to: "c" }] } }]);
      assert.deepEqual([root.dataset.picking, f.$("#join").getAttribute("aria-pressed"), f.$("[data-picked]")], [undefined, "false", null]);
      assert.equal(edits(f).length, 0);
    });

    it("that can be done with the keyboard, given up, and ends when nothing can be changed any more", () => {
      const f = frameOf(JOIN + shape("a") + shape("b")), root = f.document.documentElement;
      f.$("#join").click(); f.key(f.$("[data-edit=b]"), "Enter"); f.key(f.$("[data-edit=a]"), "Enter");
      same(commands(f), [{ command: "edit", input: { connect: [{ from: "b", to: "a" }] } }]);
      f.$("#join").click(); f.key(f.document.body, "Escape");
      assert.equal(root.dataset.picking, undefined);
      f.$("#join").click(); f.$("#join").click();
      assert.equal(root.dataset.picking, undefined);
      f.$("#join").click();
      f.receive({ artifact: "show", editable: false, view: JOIN + shape("a") + shape("b") });
      assert.equal(root.dataset.picking, undefined);
      f.$("#join").disabled = false; f.$("#join").click(); // past the button being off
      f.$("[data-edit=a]").click(); f.$("[data-edit=b]").click();
      assert.equal(commands(f).length, 1);
    });

    it("a part without a name, or something inside a text that looks like one, can't be picked", () => {
      const f = frameOf(JOIN + `<div data-command-target><b>no name</b></div><p data-id="p" data-edit="p">text <span data-id="a">a</span></p>` + shape("a"));
      f.$("#join").click();
      f.$("b").click(); f.$("p span").click();
      assert.equal(f.document.documentElement.dataset.picking, "0");
    });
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
  /** As the server does it: it says whose everything is. Here that is simply their name. */
  const marked = (m) => {
    const by = (p) => ({ by: p.for ?? p.name ?? p.who, ...p });
    return { ...m, ...(m.t === "hello" && { mine: m.mine ?? m.me }), ...(m.history && { history: m.history.map(by) }), ...(m.entry && { entry: by(m.entry) }), ...(m.present && { present: m.present.map(by) }) };
  };
  const full = (text) => ({ full: text });
  const lines = (records) => `{"t":[\n${records.map((r) => JSON.stringify(r)).join(",\n")}\n]}`;

  const TYPES = [["html", "Document", { pictures: true, compares: true }], ["slides", "Slides", { pictures: true, presents: true }], ["app", "App", { starter: { label: "Start with a list", about: "ticking off things" } }], ["checklist", "Checklist", {}], ["board", "Board", { compares: true }]].map(([name, label, more]) => ({ name, label, about: `About ${label}.`, icon: "M4 4h16", presents: false, pictures: false, ...more }));
  const HOST = "https://host.example";
  /**
   * agent: the name of one, as a page around the viewer gives it. Then the viewer is in a frame, and what it tells that page is in told.
   * chat: what the server says about its chat. What it is asked is in net.requests, and net.replies says what it answers.
   * width: of the window. types: what the server says it has. address: what is after the # when the page is opened. around: a page around it, without an agent. folded: as this browser remembers it.
   */
  const view = async (first = hello, { agent, address, around: inPage = !!agent, folded, list = address !== undefined, chat, width, types = TYPES } = {}) => {
    const page = file("view.html").replace(/<script[^>]*><\/script>/, "").replace("%TYPES%", JSON.stringify(types).replaceAll('"', "&quot;")).replace("%EMBEDDERS%", HOST).replaceAll("%BASE%", "");
    const dom = new JSDOM(page, { url: `http://localhost:8799/view${address ? `#${address}` : agent ? `#agent=${encodeURIComponent(agent)}` : ""}`, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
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
    net.bringBack = async (address) => { net.back = address; return net.answers?.shift() ?? { ok: true }; };
    net.moveFolder = async (...a) => { net.moves = [...net.moves ?? [], a]; return net.answers?.shift() ?? { ok: true, moved: 1, stayed: 0, why: null, next: null }; };
    net.open = (address, fn, onState, onEnd) => { Object.assign(net, { address, receive: (m) => fn(marked(m)), onEnd, closed: false }); setTimeout(() => net.receive(structuredClone(first))); return { send: (m) => { sent.push(m); return true; }, close: () => { net.closed = true; } }; };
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
      dialog: () => window.document.querySelector("dialog[open]"),
      dock: () => window.document.getElementById("dock").textContent,
      /** Opens the history, which the words on when it was last changed do. */
      history: () => { const { body } = window.document; if (!body.classList.contains("paneled") || body.classList.contains("chatting")) window.document.querySelector(".edited").click(); return [...window.document.querySelectorAll("#times .time")]; },
      /** What is in the chat, and as what. */
      log: () => [...window.document.querySelectorAll(".talk p")].map((p) => [p.className, p.textContent]),
      chat: () => window.document.querySelector("#dock [data-key=ask]")?.click(),
      write: (text) => { type("#panel textarea", text); window.document.querySelector("ui-composer").send(); },
      /** Types into the list that everything is found in, and says what it offers. */
      find: async (words) => { const field = window.document.querySelector("dialog.ui-find input"); field.value = words; field.dispatchEvent(new window.Event("input", { bubbles: true })); await tick(150); return [...window.document.querySelectorAll("dialog.ui-find [role=option]")].map((o) => o.textContent); },
      pick: async (name) => { [...window.document.querySelectorAll("dialog.ui-find [role=option]")].find((o) => o.textContent.startsWith(name)).click(); await tick(5); } };
  };
  const real = (sent) => sent.filter((m) => m.t !== "problem");
  /** What the frame is given of the document itself, without what the viewer has drawn around it. */
  const core = ({ room, titled, asks, keys, marks, lit, ...m }) => m;

  it("puts the document in a sandbox without an origin of its own", async () => {
    const plain = (await view()).iframe().getAttribute("sandbox").split(" ");
    const app = (await view({ ...hello, type: "app", data: {} })).iframe().getAttribute("sandbox").split(" ");
    for (const list of [plain, app]) for (const bad of ["allow-same-origin", "allow-top-navigation", "allow-top-navigation-by-user-activation", "allow-modals"]) assert.ok(!list.includes(bad));
    assert.ok(!app.includes("allow-popups"));
  });

  it("listens only to the frame it opened, and only to messages of the right shape", async () => {
    const v = await view();
    await v.fromFrame({ artifact: "edit", id: "a", value: "evil" }, v.window);
    for (const m of [null, "edit", { artifact: "edit", id: 5, value: "x" }, { artifact: "split", id: "a", value: "x", rest: "y" }, { artifact: "split", id: "a", value: "x", rest: {}, next: "b" }, { artifact: "drop" }, { artifact: "merge", commit: true }, { t: "merge", commit: true }, { artifact: "fork", draft: "x" }, { artifact: "compare", on: true }, { t: "compare", on: true }]) await v.fromFrame(m);
    assert.deepEqual(real(v.sent), []);
    await v.fromFrame({ artifact: "edit", id: "a", value: "fine", base: "b", t: "merge", commit: true });
    assert.deepEqual(real(v.sent).map(({ command, ...m }) => m), [{ t: "edit", id: "a", value: "fine", base: "b" }]);
  });

  it("passes on Enter and Backspace as they are, and not from a document that runs scripts of its own", async () => {
    const split = { id: "a", value: "one", rest: "two", next: "b", base: "one two" }, all = [{ artifact: "split", ...split, t: "merge" }, { artifact: "drop", id: "b", base: "", commit: true }];
    const v = await view(), app = await view({ ...hello, type: "app", data: {} });
    for (const m of all) { await v.fromFrame(m); await app.fromFrame(m); }
    assert.deepEqual(real(v.sent).map(({ command, ...m }) => m), [{ t: "split", ...split }, { t: "drop", id: "b", base: "" }]);
    assert.deepEqual(real(app.sent), []);
    v.net.receive({ t: "done", command: real(v.sent)[0].command, ok: true, text: "" });
    await tick();
    same(v.posted.filter((m) => m.artifact === "saved"), [{ artifact: "saved", id: "b", ok: true }]);
  });

  it("closes a document that goes somewhere else", async () => {
    const v = await view();
    assert.ok(v.iframe()); // has loaded once
    v.iframe().dispatchEvent(new v.window.Event("load"));
    assert.equal(v.iframe(), null);
    assert.match(v.text(), /tried to open another page/);
  });

  it("a document with scripts of its own can't press what is around it, and one without only in the right shape", async () => {
    const asks = [{ artifact: "ask" }, { artifact: "key", key: "k", cmd: true }, { artifact: "key", key: "z", cmd: true }, { artifact: "key", key: "[" }, { artifact: "look", at: 1 }];
    const state = (v) => [v.panel().hidden, v.dialog(), v.document.getElementById("shell").folded, real(v.sent).length];
    const evil = await view({ ...hello, type: "app", data: lines([]), view: "code" }, { chat: { name: "Claude Code" } });
    const was = state(evil);
    for (const m of asks) await evil.fromFrame(m);
    assert.deepEqual(state(evil), was);
    const v = await view(hello, { chat: { name: "Claude Code" } });
    for (const m of [{ artifact: "look", at: 99 }, { artifact: "look", at: "1" }, { artifact: "key", key: 5 }, { artifact: "key", key: "Delete", cmd: true }, { artifact: "key", key: "z", cmd: "yes" }]) await v.fromFrame(m);
    assert.deepEqual(state(v), was);
    await v.fromFrame({ artifact: "look", at: 1 });
    assert.deepEqual([v.panel().hidden, v.document.body.classList.contains("chatting")], [false, false]);
    await v.fromFrame({ artifact: "ask" });
    assert.ok(v.document.body.classList.contains("chatting"));
    await v.fromFrame({ artifact: "key", key: "z", cmd: true });
    assert.equal(v.sent.at(-1).t, "undo");
    await v.fromFrame({ artifact: "key", key: "k", cmd: true });
    assert.ok(v.dialog());
  });

  it("the frame hears what to draw around a document, and one with scripts of its own only how much room there is", async () => {
    const at = Date.now(), did = (seq, who, more) => ({ ...entry(seq, who), ts: at - 60_000, ids: ["a", "b"], ...more });
    const history = [did(1, "ann", { tool: "artifact_create" }), did(2, "ann"), did(3, "Mia", { kind: "person", ids: ["b"] }), did(4, "ann", { ids: ["c"] }), did(5, "ann", { tool: "artifact_undo", undone: 4, ids: ["c"] })];
    const v = await view({ ...hello, seq: 5, history }, { chat: { name: "Claude Code" } });
    await v.fromFrame({ artifact: "ready" });
    assert.ok(v.posted[0].fonts.every(([name, weight, bytes]) => name && weight && bytes.byteLength > 1000));
    const { room, asks, marks } = v.posted.at(-1);
    assert.ok(room > 0 && asks);
    same(marks.map((m) => [m.at, m.ids, m.about]), [[2, ["a"], "ann, 1 minute ago"], [3, ["b"], "You, 1 minute ago"]]); // the last one of each part, and nothing that was taken back
    const app = await view({ ...hello, type: "app", data: lines([]), history }, { chat: { name: "Claude Code" } });
    await app.fromFrame({ artifact: "ready" });
    assert.deepEqual(Object.keys(app.posted.at(-1)).sort(), ["artifact", "data", "pictures", "room", "theme", "user", "view"]);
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
    v.net.receive({ t: "presence", now: Date.now(), present: [{ name: "ann", kind: "agent", draft: "main", tool: "artifact_edit", at: Date.now() }, { name: "cat", kind: "agent", draft: "main", tool: "artifact_thread_add", at: Date.now() }, { name: "dan", kind: "agent", draft: "main", tool: "artifact_wait", at: Date.now(), done: true }, { name: "bob", kind: "agent", draft: "other", tool: "artifact_edit", at: Date.now() }] });
    v.net.receive({ t: "change", entry: entry(2, "ann"), title: "Plan 2", seq: 2, key: "k2", view: full("<p>new</p>"), data: null, restart: false });
    same({ ...core(v.posted.at(-1)), color: "" }, { artifact: "show", view: "<p>new</p>", editable: true, theme: null, changed: ["a"], color: "", by: "ann", pen: true });
    // Only what an agent did is written out: not what another person typed, nor what the reader did themselves.
    for (const [seq, who, kind, pen] of [[3, "Noor", "person", undefined], [4, "Mia", "person", undefined], [5, "Claude", "agent", true]]) { v.net.receive({ t: "change", entry: { ...entry(seq, who), kind, ...(pen && { for: "Mia" }) }, title: "Plan 2", seq, key: "k2", view: full(`<p>${seq}</p>`), data: null, restart: false }); assert.equal(v.posted.at(-1).pen, pen, who); }
    assert.match(v.document.querySelector(".bar").textContent, /Plan 2/);
    assert.deepEqual([...v.document.querySelectorAll(".bar .face")].map((f) => f.getAttribute("aria-label")), ["ann, working", "cat, working"]);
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
    same(v.posted.at(-1), { artifact: "show", room: 0, view: "code 1", data: { t: [] }, pictures: { base: "", key: "" }, user: "Mia", theme: null });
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
    v.history();
    v.button("Show earlier changes").click();
    assert.deepEqual([v.sent.at(-1).t, v.sent.at(-1).at], ["history", 1]);
    v.history().at(-1).click();
    assert.deepEqual([v.sent.at(-1).t, v.sent.at(-1).at], ["version", 1]);
    v.net.receive({ t: "version", at: 1, title: "Plan", view: "<p>first</p>", data: null });
    v.spy();
    await v.fromFrame({ artifact: "ready" });
    assert.equal(v.posted.at(-1).view, "<p>first</p>");
    assert.equal(v.posted.at(-1).editable, false);
    assert.equal(v.document.querySelector("#dock [title]").title, "As it was after ann's change: Edited 1 part");
    assert.deepEqual([...v.document.querySelectorAll("#times [aria-current=true]")].map((b) => b.querySelector("b").textContent), ["ann"]);
    same(v.posted.at(-1).lit.ids, ["a"]); // what that change was, in the document
    const before = v.sent.length;
    await v.fromFrame({ artifact: "edit", id: "a", value: "x" });
    await v.fromFrame({ artifact: "split", id: "a", value: "x", rest: "", next: "b" });
    await v.fromFrame({ artifact: "drop", id: "a" });
    assert.equal(v.sent.length, before);
    assert.doesNotMatch(v.text(), /false|null|undefined/);
    v.button("Restore").click();
    assert.deepEqual([v.sent.at(-1).t, v.sent.at(-1).at], ["restore", 1]);
    assert.equal(v.button("Back to now"), undefined);
  });

  // There is no layout here. In a browser the heading is as wide as its button, less whatever that reaches out of it, and the
  // button is at most as wide as the heading. So if it reaches out, every title loses its end, however much room there is.
  it("the title's button lies inside the heading whole, or a title that fits would be cut", () => {
    const css = file("viewer.css").replace(/\/\*[\s\S]*?\*\//g, ""), rules = [...css.matchAll(/([^{}]*\.title h1[^{}]*)\{([^{}]*)\}/g)].map(([, where, what]) => ({ where: where.trim(), what }));
    const button = rules.filter(({ where }) => /> button$/.test(where)), heading = rules.filter(({ where }) => /h1(:has\(> button\))?$/.test(where));
    assert.ok(button.length && heading.length > 1);
    for (const { where, what } of button) assert.doesNotMatch(what, /margin[\w-]*:[^;]*-\d/, where);
    for (const { where, what } of heading) assert.doesNotMatch(what, /padding|(^|[ ;])(max-)?(width|inline-size):/, where);
  });

  it("history says what each change was, in the words of the document, and only as text", async () => {
    const said = (seq, tool, said, more = {}) => ({ ...entry(seq, "ann"), tool, said, ...more });
    const v = await view({ ...hello, seq: 9, history: [entry(1, "ann"), said(2, "artifact_edit", "edited “Rain” and 2 more, deleted “Rye”"), said(3, "typed", "edited “Sun <b>”", { kind: "person" }), said(4, "typed", "deleted Rye, Price", { kind: "person" }),
      said(5, "app", "edited “Borrow it”", { kind: "app" }), said(6, "artifact_merge", "added “Storm”", { draft: "short" }), said(7, "artifact_undo", "edited “Rain”", { undone: 2 }), said(8, "artifact_restore", "edited “Sun”", { version: 3 }), said(9, "artifact_restore", "edited “Sun”", { version: 77 })] });
    const rows = v.history().map((row) => row.querySelector(".what").textContent).reverse();
    assert.match(rows[7], /^Went back to .*\d/);
    assert.deepEqual(rows.toSpliced(7, 1), ["Edited 1 part", "Edited “Rain” and 2 more, deleted “Rye”", "Typed in “Sun <b>”", "Cleared Rye, Price", "Used the app: edited “Borrow it”", "Merged the draft “short”: added “Storm”", "Took back an earlier change: edited “Rain”", "Went back to an earlier version"]);
  });

  it("history says of Enter and Backspace what somebody did, not what it came to", async () => {
    const by = (seq, tool, said) => ({ ...entry(seq, "Mia"), tool, said, kind: "person" });
    const v = await view({ ...hello, seq: 5, history: [by(1, "split", "added a p"), by(2, "split", "edited “Rain”, added a li"), by(3, "split", "edited “Rain”, added “Sun”"), by(4, "split", ""), by(5, "drop", "deleted a p")] });
    assert.deepEqual(v.history().map((row) => row.querySelector(".what").textContent).reverse(), ["Began a new line", "Typed in “Rain”, began a new line", "Typed in “Rain”, added “Sun”", "Began a new line", "Took out an empty line"]);
  });

  it("undo asks the server, and says what stayed", async () => {
    const v = await view({ ...hello, history: [entry(1, "ann"), entry(2, "Mia"), entry(3, "Mia"), { ...entry(4, "Mia"), tool: "artifact_undo", undone: 3 }] });
    const { toast } = v;
    const undo = async (ok, text, name = "Undo") => { v.button(name).click(); const { command, ...m } = v.sent.at(-1); v.net.receive({ t: "done", command, ok, text }); await tick(5); return JSON.parse(JSON.stringify(m)); };
    assert.deepEqual(await undo(true, "Applied. Edited a.\nTaken back: change 2."), { t: "undo" });
    await soon(() => assert.equal(toast(), "Taken back."));
    await undo(true, "Applied.\nTaken back, except for what ben has changed since.");
    await soon(() => assert.equal(toast(), "Taken back, except for what ben has changed since."));
    await undo(false, "You have nothing left to take back here.");
    await soon(() => assert.match(toast(), /nothing left/));
    // One of my own changes can be picked in the history. Not somebody else's, nor one that is gone, nor an undo.
    assert.match(v.history()[0].textContent, /Took back an earlier change/);
    for (const [i, mine] of [[0, false], [2, false], [1, true]]) { v.history().reverse()[i].click(); assert.equal(!!v.button("Undo this change"), mine, String(i)); assert.equal(v.button("Undo"), undefined); }
    assert.deepEqual(await undo(true, "Taken back: change 2.", "Undo this change"), { t: "undo", at: 2 });
    assert.equal(v.button("Back to now"), undefined);
    // A document can't ask for it.
    const before = v.sent.length;
    for (const m of [{ artifact: "undo" }, { t: "undo" }]) await v.fromFrame(m);
    assert.equal(v.sent.length, before);
  });

  describe("the bar", () => {
    const names = (v, where) => [...v.document.querySelectorAll(`${where} > button`)].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    const press = (el, key) => el.dispatchEvent(new el.ownerDocument.defaultView.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    it("has what is done all the time on it, and the rest in a menu, for each state of a document", async () => {
      const chat = { name: "Claude Code" }, draft = { draft: "d", drafts: [{ name: "d", by: "ann", merged: null }] };
      const bar = async (more, options = { chat }) => {
        const v = await view({ ...hello, ...more }, options), shown = (el) => !el.hidden;
        return [[...v.document.querySelectorAll(".bar > button")].filter(shown).map(nameOf).filter((n) => !["Show the list", "Documents"].includes(n)).map((n) => n.replace(/ on \d.*| ago| just now/, "")), [...v.document.querySelectorAll(".bar > ui-menu:last-of-type button")].map(nameOf), [...v.document.querySelectorAll("#dock button")].map((b) => b.querySelector("span")?.textContent ?? nameOf(b))];
      };
      const fresh = { history: [{ ...entry(1, "ann"), ts: Date.now() }] };
      assert.deepEqual(await bar(fresh), [["More", "Edited", "Undo"], ["New draft…", "Move to…", "Add picture", "Delete…"], ["Ask for a change"]]);
      assert.deepEqual(await bar({ ...fresh, type: "slides", ...draft }), [["d", "More", "Edited", "Undo", "Present"], ["Add picture", "Delete draft…"], ["Ask", "Merge…"]]);
      assert.deepEqual(await bar({ ...fresh, type: "board", ...draft }), [["d", "More", "Edited", "Undo"], ["Delete draft…"], ["Ask", "Changes", "Merge…"]]);
      assert.deepEqual(await bar({ ...fresh, type: "board", ...draft, drafts: [{ name: "d", by: "ann", merged: 3 }], merged: 3 }), [["d", "Edited"], [], ["Open Main"]]);
      assert.deepEqual(await bar({ ...fresh, role: "view" }, {}), [["Edited"], [], []]);
      // With less room the history, the drafts and what is done now and then are all in the menu.
      assert.deepEqual(await bar({ ...fresh, drafts: draft.drafts }, { chat, width: 390 }), [["Undo", "More"], ["History", "Draft: d", "New draft…", "Move to…", "Add picture", "Delete…"], ["Ask for a change"]]);
    });
    it("every drawing says what it is, to whoever sees it and whoever doesn't", async () => {
      const v = await view(hello, { chat: { name: "Claude Code" }, list: false });
      for (const b of v.document.querySelectorAll(".ui-only")) assert.ok(b.getAttribute("aria-label") && b.dataset.uiTip, b.outerHTML);
      for (const b of v.document.querySelectorAll("ui-menu button")) assert.ok(nameOf(b) && b.querySelector("svg, ui-icon"), b.outerHTML);
    });
    it("shows the others who are here, agents first, and how many more there are", async () => {
      const v = await view();
      const at = Date.now(), here = (...list) => { v.net.receive({ t: "presence", now: at, present: list.map((p) => ({ kind: "person", draft: "main", at, ...p })) }); return [...v.document.querySelectorAll(".bar .face")].map((f) => [f.textContent, f.getAttribute("aria-label")]); };
      assert.deepEqual(here({ name: "Mia" }), []); // the reader
      assert.deepEqual(here({ name: "Mia" }, { name: "leo" }, { name: "Claude", kind: "agent", for: "Mia", tool: "artifact_read" }), [["", "Claude for you, reading"], ["L", "leo, looking"]]);
      assert.deepEqual(here(...["a", "b", "c", "d", "e"].map((name) => ({ name }))).slice(2), [["C", "c, looking"], ["+2", "Also here: d, e"]]);
      assert.deepEqual(here({ name: "Claude", kind: "agent", tool: "artifact_edit" }).length, 1);
      assert.match(v.document.querySelector(".bar").textContent, /Claude is changing it/);
    });
    it("each menu belongs to its button, also where that comes later than the menu", async () => {
      const v = await view(hello), menus = () => [...v.document.querySelectorAll(".bar > button[aria-haspopup=menu]")].map((b) => b.popoverTargetElement?.isConnected);
      assert.deepEqual(menus(), [true]);
      v.net.receive({ t: "drafts", drafts: [{ name: "d", by: "ann", merged: null }] });
      assert.deepEqual(menus(), [true, true]);
    });
    it("the menu stays open through news, with the keyboard where it was", async () => {
      const v = await view(), menu = v.document.querySelector(".bar > ui-menu:last-of-type"), item = [...menu.querySelectorAll("button")].find((b) => nameOf(b) === "Add picture");
      menu.showPopover(); item.focus();
      assert.ok(menu.matches(":popover-open"));
      v.net.receive({ t: "presence", now: Date.now(), present: [{ name: "ann", kind: "agent", draft: "main", tool: "artifact_edit", at: Date.now() }] });
      v.net.receive({ t: "change", entry: entry(2, "ann"), title: "Plan 2", seq: 2, key: "k2", view: full("<p>new</p>"), data: null, restart: false });
      assert.deepEqual([menu.matches(":popover-open"), item.isConnected, v.document.activeElement], [true, true, item]);
    });
    it("leaves the keyboard on the button that was pressed", async () => {
      const v = await view(), history = v.document.querySelector(".edited");
      history.focus(); history.click();
      assert.deepEqual([v.document.activeElement, history.isConnected, history.getAttribute("aria-pressed")], [history, true, "true"]);
    });
  });

  it("somebody who may only read sees no way to change anything", async () => {
    const v = await view({ ...hello, role: "view" });
    for (const name of ["Undo", "New draft…", "Delete…", "Add picture", "Merge…"]) assert.equal(v.button(name), undefined, name);
    assert.ok(v.history().length);
    v.net.receive({ t: "role", role: "edit" });
    assert.ok(v.button("New draft…"));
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

  it("what draws by itself ends above the bar at the foot, and a text goes on under it", async () => {
    const chat = { name: "Claude Code" }, above = (v) => v.document.body.classList.contains("above");
    for (const [what, more, ends] of [["a text", {}, false], ["an app", { type: "app", data: lines([]) }, true], ["a type's own viewer", { type: "board", viewer: "a1", data: lines([]) }, true]]) {
      const v = await view({ ...hello, ...more }, { chat });
      await v.fromFrame({ artifact: "ready" });
      assert.deepEqual([above(v), v.posted.at(-1).room], [ends, ends ? 0 : 88], what);
      await v.fromFrame({ artifact: "scrolled", down: true });
      assert.equal(v.document.body.classList.contains("down"), !ends, what); // on a phone the bar goes while one reads on
      v.chat();
      assert.equal(above(v), false, what); // with the chat open there is no bar
    }
    assert.equal(above(await view({ ...hello, type: "app", data: lines([]) })), false); // nor where nobody answers
  });

  it("a merge that comes too late is looked at again, and that is said", async () => {
    const v = await view({ ...hello, draft: "short", drafts: [{ name: "short", merged: null }] });
    const merge = { changes: { set: 1, insert: 0, move: 0, delete: 0 }, blended: [], conflicts: [], problem: null, recheck: [], people: [] };
    const answer = async (more) => { v.net.receive({ t: "done", command: v.sent.at(-1).command, ok: true, text: "", ...more }); await tick(10); };
    v.button("Merge…").click(); await answer({ merge });
    assert.match(v.dialog().textContent, /Edited 1 part without a problem/);
    v.button("Merge").click(); await answer({ ok: false, text: "changed" });
    await soon(() => assert.match(v.toast(), /Look again/));
    assert.equal(v.sent.at(-1).commit, false);
    await answer({ merge });
    v.button("Merge").click(); await answer({});
    await soon(() => assert.deepEqual([v.net.address, v.toast()], ["plan", "Merged."]));
  });

  it("deleting is asked about first, and says what went wrong", async () => {
    const v = await view();
    v.button("Delete…").click();
    assert.match(v.dialog().textContent, /Delete “Plan”\?.*30 days.*bring it back, under Deleted/);
    v.button("Cancel").click(); await tick();
    assert.deepEqual([v.dialog(), real(v.sent)], [null, []]);
    v.button("Delete…").click(); v.submit("dialog footer"); await tick();
    const { command, ...sent } = v.sent.at(-1);
    same(sent, { t: "delete" });
    v.net.receive({ t: "done", command, ok: false, text: "you may not" }); await tick();
    assert.match(v.dialog().textContent, /you may not/);
    v.submit("dialog footer"); await tick();
    v.net.onEnd("This document was deleted."); await tick(5); // comes instead of an answer, or before it
    await soon(() => assert.deepEqual([v.dialog(), v.toast(), v.iframe()], [null, "Deleted “Plan”.", null]));
  });

  it("what was deleted can be brought back at once, and is on show again", async () => {
    const draft = { ...hello, draft: "short", drafts: [{ name: "short", merged: null }] };
    for (const [first, address, button, said] of [[hello, "plan", "Delete…", "Deleted “Plan”."], [draft, "plan@short", "Delete draft…", "Deleted the draft “short”."]]) {
      const v = await view(first);
      const remove = async () => { v.button(button).click(); v.submit("dialog footer"); v.net.onEnd("This was deleted."); await tick(5); };
      await remove();
      await soon(() => assert.equal(v.toast(), said));
      v.net.answers = [{ ok: false, code: "not_allowed", text: "only somebody who manages it may" }, { ok: true }, { ok: false, code: "no_change", text: "It isn't deleted." }];
      v.button("Bring it back").click(); await tick(20);
      await soon(() => assert.deepEqual([v.net.back, v.toast()], [address, "only somebody who manages it may"]));
      await v.window.artifactViewer.go(address); await tick(20); await remove();
      v.button("Bring it back").click(); await tick(20);
      assert.deepEqual([v.net.address, v.net.closed, !!v.iframe()], [address, false, true]);
      await remove(); // and when somebody else has been quicker
      v.button("Bring it back").click(); await tick(20);
      assert.deepEqual([v.net.address, v.net.closed, !!v.iframe()], [address, false, true]);
    }
  });

  describe("what was deleted", () => {
    const DAY = 864e5, at = Date.now();
    const gone = (name, more = {}) => ({ name, draft: null, type: "html", title: name.toUpperCase(), folder: "", deleted: at - 3 * DAY, by: "Kim", until: at + 27 * DAY, ...more });
    const some = [gone("plan", { folder: "Clients/Acme", type: "slides" }), gone("notes", { draft: "short", deleted: at - 4 * DAY, until: at + 1.2 * DAY, by: null }), gone("old", { folder: "Was/There", deleted: at - 29.5 * DAY, until: at + DAY / 2 })];
    /** The list, and what was deleted in it. server.items is what the server would say now. */
    const listed = async (items, { deletes = true, width, open = true } = {}) => {
      const v = await view(hello, { list: true, address: "theme=light", width }), server = { items };
      v.net.toList({ t: "list", me: "Mia", create: true, deletes, more: false, docs: [], folders: [{ path: "", documents: 1 }, { path: "Clients/Acme", documents: 1 }] });
      const answer = async () => { await tick(); for (const m of v.net.asked.splice(0)) if (m.t === "deleted") {
        const key = (g) => `${g.name}@${g.draft ?? ""}`, all = server.items.filter((g) => `${g.name} ${g.title}`.toLowerCase().includes(m.search)), from = m.after ? all.findIndex((g) => key(g) === m.after[1]) + 1 : 0;
        v.net.toList({ t: "deleted", search: m.search, first: !m.after, items: structuredClone(all.slice(from, from + 10)), more: all.length > from + 10 });
        await answer();
      } };
      const bin = () => v.document.getElementById("deleted");
      if (open) { bin().focus(); bin().click(); await answer(); }
      const rows = () => [...v.document.querySelectorAll("dialog .one")], texts = () => rows().map((r) => [r.querySelector("b").textContent, ...[...r.querySelectorAll(".what > span")].map((s) => s.textContent), r.querySelector("button").textContent]);
      return { ...v, server, answer, bin, rows, texts, news: async () => { v.net.toList({ t: "deletions" }); await answer(); }, at: () => v.document.activeElement };
    };

    it("says what each was, where, who deleted it and how long is left", async () => {
      const v = await listed(some);
      assert.deepEqual(v.texts(), [
        ["PLAN", "Slides in Clients / Acme", "Deleted by Kim 3 days ago. 27 days left", "Bring back"],
        ["short", "Draft of “NOTES”", "Deleted 4 days ago. 1 day left", "Bring back"],
        ["OLD", "Document in Was / There, a folder that comes back with it", `Deleted by Kim on ${new Date(some[2].deleted).toLocaleDateString(undefined, { day: "numeric", month: "short" })}. Less than a day left`, "Bring back"]]);
      assert.deepEqual(v.rows().map((r) => !!r.querySelector(".soon")), [false, true, true]);
      assert.equal(v.rows()[1].querySelector("button").getAttribute("aria-label"), "Bring back “short”");
      assert.equal(v.dialog().querySelector("input").hidden, true); // three need no search
      // What is in a title is only ever text.
      const evil = await listed([gone("x", { title: "<img src=x onerror=alert(1)>", by: "<b>Kim</b>", folder: "<i>a</i>" })]);
      assert.deepEqual([evil.texts()[0][0], evil.dialog().querySelectorAll("img, i, .what b").length], ["<img src=x onerror=alert(1)>", 1]);
    });
    it("one press brings one back, and says where it is. Then the same button opens it", async () => {
      const v = await listed(some), button = v.rows()[0].querySelector("button");
      assert.equal(v.at().getAttribute("aria-label"), "Close"); // and not on a button that does something
      button.focus(); button.click(); button.click(); // twice is once
      assert.equal(button.getAttribute("aria-busy"), "true");
      v.server.items = some.slice(1);
      await v.news(); await tick(5); // the server says so before or after the answer
      assert.equal(v.net.back, "plan");
      assert.deepEqual(v.texts()[0], ["PLAN", "Back in Clients / Acme", "Open"]);
      assert.deepEqual([v.texts().length, v.at() === button, button.getAttribute("aria-label")], [3, true, "Open “PLAN”"]);
      assert.match([...v.dialog().querySelectorAll("[role=status]")].at(-1).textContent, /“PLAN”: Back in Clients/);
      v.rows()[1].querySelector("button").click(); await tick(5);
      assert.deepEqual([v.net.back, v.texts()[1][1]], ["notes@short", "Back, as a draft of “NOTES”"]);
      assert.equal(v.net.address, undefined); // nothing has opened by itself
      button.click(); await tick(5);
      assert.deepEqual([v.dialog(), v.net.address], [null, "plan"]);
    });
    it("somebody else can be quicker, or it can fail", async () => {
      const v = await listed(some);
      v.net.answers = [{ ok: false, code: "no_change", text: "It isn't deleted." }, { ok: false, code: "no_such_artifact", text: "there is nothing like that" }];
      v.rows()[0].querySelector("button").click(); await tick(5);
      assert.equal(v.texts()[0][1], "Back in Clients / Acme");
      v.server.items = [some[2]];
      const button = v.rows()[1].querySelector("button");
      button.focus(); button.click(); await tick(5); await v.answer();
      await soon(() => assert.equal(v.toast(), "there is nothing like that"));
      assert.deepEqual(v.texts().map((t) => [t[0], t.at(-1)]), [["PLAN", "Open"], ["OLD", "Bring back"]]);
      assert.ok(v.dialog().contains(v.at()) && v.at().isConnected); // the keyboard isn't lost with the row
    });
    it("follows what others delete and bring back, and keeps the rows that stay as they are", async () => {
      const v = await listed(some), [first, , last] = v.rows();
      last.querySelector("button").focus();
      v.server.items = [gone("new", { deleted: at - 1000, until: at + 30 * DAY }), some[0], some[2]];
      await v.news();
      assert.deepEqual(v.texts().map((t) => t[0]), ["NEW", "PLAN", "OLD"]);
      assert.match(v.texts()[0][2], /just now\. 30 days left/);
      assert.ok(v.rows()[1] === first && v.at() === last.querySelector("button"));
      v.server.items = [];
      await v.news();
      assert.match(v.dialog().textContent, /Nothing to bring back/);
      v.dialog().querySelector(".shut").click(); await tick();
      assert.equal(v.dialog(), null);
      await v.news(); // with nothing on show nobody asks
      assert.equal(v.net.asked.length, 0);
    });
    it("many come in pages and can be searched", async () => {
      const v = await listed(Array.from({ length: 25 }, (_, i) => gone(`d${String(i).padStart(2, "0")}`, { deleted: at - i * 1000 })));
      const field = v.dialog().querySelector("input");
      assert.deepEqual([v.rows().length, field.hidden], [10, false]);
      v.button("Show more").focus(); v.button("Show more").click(); await v.answer();
      assert.equal(v.rows().length, 20);
      v.button("Show more").focus(); v.button("Show more").click(); await v.answer();
      assert.deepEqual([v.rows().length, v.button("Show more").hidden, v.at() === v.rows()[20].querySelector("button")], [25, true, true]);
      assert.equal(new Set(v.texts().map((t) => t[0])).size, 25);
      field.value = "d1"; field.dispatchEvent(new v.window.Event("input", { bubbles: true })); await tick(140); await v.answer();
      assert.equal(v.rows().length, 10);
      field.closest("form").dispatchEvent(new v.window.Event("submit", { bubbles: true, cancelable: true })); await tick(); // Enter
      assert.ok(v.dialog());
      field.value = "nope"; field.dispatchEvent(new v.window.Event("input", { bubbles: true })); await tick(140); await v.answer();
      assert.match(v.dialog().textContent, /Nothing matches/);
    });
    it("is at the foot of the list and among what the search can do, but not for somebody who may only look", async () => {
      const v = await listed(some, { open: false });
      assert.deepEqual([v.bin().textContent, v.bin().hidden], ["Deleted", false]);
      v.button("Search").click(); await tick();
      await v.pick("Deleted documents"); await v.answer();
      assert.equal(v.rows().length, 3);
      const looks = await listed(some, { deletes: false, open: false });
      assert.equal(looks.bin().hidden, true);
      looks.button("Search").click(); await tick();
      assert.ok(!(await looks.find("")).some((name) => /Deleted/.test(name)));
    });
    it("on a phone the list stays where it is under it, and what is opened from it is on show", async () => {
      const v = await listed(some, { width: 400, open: false }), shell = v.document.getElementById("shell");
      await tick(50);
      assert.equal(shell.dataset.side, "open");
      v.bin().click(); await v.answer();
      assert.deepEqual([shell.dataset.side, v.rows().length], ["open", 3]);
      v.rows()[0].querySelector("button").click(); await tick(5);
      v.rows()[0].querySelector("button").click(); await tick(5);
      assert.deepEqual([shell.dataset.side, v.net.address], ["none", "plan"]);
    });
  });

  it("on a phone a folder in a folder opens in the list, and a new document takes its place", async () => {
    const v = await view(hello, { list: true, address: "theme=light", width: 400 }), shell = v.document.getElementById("shell");
    v.net.toList({ t: "list", me: "Mia", create: true, more: false, docs: [], folders: [{ path: "A/B", documents: 1 }] });
    await tick(50);
    v.document.querySelector("#list .sub button").click();
    assert.equal(shell.dataset.side, "open");
    v.button("New document").click(); await tick(5);
    v.document.querySelector(".kind button").click(); await tick(10);
    assert.deepEqual([v.net.address, shell.dataset.side], ["untitled", "none"]);
  });

  it("colors: as the device has it, as somebody chooses, and as the page around it says above all", async () => {
    const v = await view(hello, { around: true, list: true }), { documentElement: root } = v.document;
    v.net.toList({ t: "list", me: "Mia", folders: [], docs: [], more: false, create: true });
    assert.equal(root.dataset.theme, undefined);
    v.button("Dark").click();
    assert.deepEqual([root.dataset.theme, v.window.localStorage.getItem("theme")], ["dark", "dark"]);
    v.fromHost({ artifacts: "theme", theme: "light" });
    assert.deepEqual([root.dataset.theme, v.document.getElementById("you").disabled], ["light", true]);
    v.fromHost({ artifacts: "theme", theme: null });
    assert.equal(root.dataset.theme, "dark");
    v.button("Like this device").click();
    assert.deepEqual([root.dataset.theme, v.window.localStorage.getItem("theme")], [undefined, null]);
  });

  describe("the agents that are connected", () => {
    const list = (more) => ({ t: "list", me: "Mia", folders: [], docs: [], more: false, create: true, connections: true, ...more });
    const one = { id: "a1", agent: "claude-code", name: "Claude", person: "me", max: "edit", document: null, grant: null, share: null, made: Date.now() - 864e5, until: Date.now() + 80 * 864e5, last: Date.now() - 5 * 6e4 };
    const asked = async (connections, options) => {
      const v = await view(hello, { list: true, ...options });
      v.ended = [];
      v.net.connections = async () => (Array.isArray(connections) ? { ok: true, connections: connections.filter((c) => !v.ended.includes(c.id)) } : connections);
      v.net.endConnection = async (id) => { const said = v.net.answers?.shift() ?? { ok: true }; if (said.ok) v.ended.push(id); return said; };
      v.net.toList(list());
      v.button("Connected agents").click(); await tick();
      v.rows = () => [...v.document.querySelectorAll(".joined > li")];
      return v;
    };

    it("are in the menu under the reader's name for those who may see them, also where the page around it decides on the colors", async () => {
      const v = await view(hello, { around: true, list: true }), you = () => v.document.getElementById("you");
      v.net.toList(list({ connections: false }));
      assert.equal(v.button("Connected agents"), undefined);
      v.net.toList(list());
      assert.deepEqual([...v.document.querySelectorAll("ui-menu[for=you] button")].map(nameOf), ["Connected agents", "Light", "Dark", "Like this device"]);
      v.button("Dark").click();
      assert.equal(v.button("Connected agents").hasAttribute("aria-checked"), false); // it isn't one of the colors
      v.fromHost({ artifacts: "theme", theme: "light" });
      assert.deepEqual([[...v.document.querySelectorAll("ui-menu[for=you] button")].map(nameOf), you().disabled], [["Connected agents"], false]);
      v.net.toList(list({ connections: false }));
      assert.equal(you().disabled, true);
    });
    it("are found by search too", async () => {
      const v = await view(hello, { list: true });
      v.net.connections = async () => ({ ok: true, connections: [] });
      v.net.toList(list());
      v.button("Search").click(); await v.find(""); await v.pick("Connected agents"); await tick();
      assert.match(v.dialog().textContent, /None is connected/);
    });
    it("say what each may do, since when and until when, and when it was last here", async () => {
      const v = await asked([one, { ...one, id: "a2", name: null, max: "manage", share: "manage" }, { ...one, id: "a3", max: "view", grant: { plan: "manage", notes: "view" } }, { ...one, id: "a4", document: "plan" }, { ...one, id: "a5", grant: {} }]);
      const [first, full, some, single, none] = v.rows().map((r) => r.textContent);
      assert.match(first, /^Claude claude-codeReads and changes your documents\. It can’t share or delete them\.Last used 5 minutes ago\. Made on .+, good until .+\.Disconnect$/);
      assert.match(full, /^claude-codeReads, changes, shares and deletes your documents\. What it makes, everyone here may change, share and delete\./);
      assert.match(some, /Nothing but plan \(may only read\), notes \(may only read\)\./); // the pass says at most, so that comes first
      assert.match(single, /Nothing but plan \(may change\)\./);
      assert.match(none, /Opens no document at all\./);
    });
    it("end one at a time, after a question, and a refusal is said where it was asked", async () => {
      const v = await asked([one, { ...one, id: "a2", name: "Codex" }]), dialogs = () => [...v.document.querySelectorAll("dialog[open]")];
      const press = (row) => row.querySelector("button").click(), yes = async () => { dialogs().at(-1).querySelector("form").dispatchEvent(new v.window.Event("submit", { cancelable: true })); await tick(); };
      press(v.rows()[1]); await tick();
      assert.match(dialogs().at(-1).textContent, /^Disconnect Codex\?/);
      assert.deepEqual(v.ended, []);
      dialogs().at(-1).close(); await tick(); // no
      assert.deepEqual([v.ended, v.rows().length], [[], 2]);
      press(v.rows()[1]); await tick();
      v.net.answers = [{ ok: false, code: "not_allowed", text: "Not now." }];
      await yes();
      assert.match(dialogs().at(-1).textContent, /Not now\./);
      await yes(); await tick(20);
      await soon(() => assert.deepEqual([v.ended, v.rows().map((r) => r.querySelector("b").textContent), v.toast(), dialogs().length], [["a2"], ["Claude claude-code"], "Codex is disconnected.", 1]));
      press(v.rows()[0]); await tick();
      v.net.answers = [{ ok: false, code: "no_such_connection", text: "There is none." }]; // somebody was faster
      v.ended.push("a1");
      await yes();
      assert.deepEqual(v.rows().map((r) => r.textContent), ["None is connected."]);
    });
    it("a name or a document is text, never markup, and no answer is said", async () => {
      const v = await asked([{ ...one, name: "<img src=x>", document: "<b>plan</b>" }]);
      assert.equal(v.document.querySelector(".joined img, .joined p b"), null);
      assert.match(v.rows()[0].textContent, /<img src=x>/);
      for (const answer of [null, { ok: false, text: "Only a person may." }]) {
        const w = await view(hello, { list: true });
        w.net.connections = async () => { if (!answer) throw new Error("no network"); return answer; };
        w.net.toList(list());
        w.button("Connected agents").click(); await tick();
        assert.match(w.dialog().textContent, /Not connected\.|Only a person may\./);
      }
    });
  });

  it("a type's own viewer gets the data beside the view, always the present one, in the stricter kind of frame", async () => {
    const v = await view({ ...hello, type: "board", viewer: "a1", data: lines(["a", "b"]) });
    assert.equal(v.iframe().getAttribute("sandbox"), (await view()).iframe().getAttribute("sandbox"));
    await v.fromFrame({ artifact: "ready" });
    same(core(v.posted.at(-1)), { artifact: "show", view: "<p>old</p>", editable: true, theme: null, data: { t: ["a", "b"] }, pictures: { base: "", key: "" }, user: "Mia" });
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
      const offered = async (more) => !!(await view({ ...draft, ...more })).button("Changes");
      assert.deepEqual([await offered({}), await offered({ role: "view" }), await offered({ draft: "main" }), await offered({ type: "checklist" }), await offered({ type: "unheard-of" }), await offered({ merged: 3 })], [true, true, false, false, false, false]);
    });

    it("hands both versions to the viewer, follows them, and goes back to the draft alone", async () => {
      const v = await view(draft), frame = v.iframe(), own = draft.data;
      await v.fromFrame({ artifact: "ready" });
      v.button("Changes").click();
      assert.deepEqual(compares(v), [true]);
      same(shown(v), [null, ["a", "b"], true, null]); // until the answer is there
      v.net.receive({ ...effect, first: true, before: await from(own, lines(["a", "b", "m"])), data: await from(own, lines(["A", "b", "m"])), conflicts: 2 });
      same(shown(v), [["a", "b", "m"], ["A", "b", "m"], false, null]);
      assert.match(v.text(), /What merging this draft would change.*2 things were changed on both sides/);
      assert.equal(v.button("Changes").getAttribute("aria-pressed"), "true");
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
      v.button("Changes").click();
      assert.deepEqual(compares(v), [true, false]);
      same(shown(v), [null, ["a", "c"], true, null]);
      v.net.receive({ ...effect, first: false, before: null, data: null }); // was on its way
      same(shown(v), [null, ["a", "c"], true, null]);
      assert.equal(v.iframe(), frame);
    });

    it("comes back by itself after a lost connection or a missed change, and ends with the merge", async () => {
      const v = await view(draft);
      v.button("Changes").click();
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
      assert.equal(v.button("Changes"), undefined);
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

  describe("Changes, for a type that only has a view", () => {
    const draft = { ...hello, type: "html", draft: "d", view: "<p>a</p>\n<p>b</p>", seq: 3, drafts: [{ name: "d", by: "ann", merged: null }], history: [{ ...entry(2, "bob"), kind: "person", ids: ["a", "b"] }, { ...entry(3, "ann"), ids: ["b"] }] };
    const effect = { t: "compared", conflicts: 0, problem: null, changes: { set: 2, insert: 0, move: 0, delete: 1 }, ids: ["a", "b"], gone: "“Rye rolls”" };

    it("the frame gets the view and what it was, with who changed what, and nobody can change that", async () => {
      const v = await view(draft, { chat: { name: "Claude" } });
      await v.fromFrame({ artifact: "ready" });
      v.button("Changes").click();
      assert.deepEqual([v.posted.at(-1).was, v.posted.at(-1).lit, v.posted.at(-1).editable], [undefined, undefined, true]); // until the answer is there
      v.net.receive({ ...effect, first: true, before: full("<p>main</p>"), data: full("<p>A</p>\n<p>b</p>") });
      const now = v.posted.at(-1);
      assert.deepEqual([now.view, now.was, now.editable, now.asks, now.marks.length, now.lit.key, now.lit.ids.join()], ["<p>A</p>\n<p>b</p>", "<p>main</p>", false, false, 0, "draft", "a,b"]);
      assert.notEqual(now.lit.colors.a, undefined);
      assert.match(v.text(), /would change in Main as it is now\. It deletes “Rye rolls”\./);
      v.button("Changes").click();
      assert.deepEqual([v.posted.at(-1).view, v.posted.at(-1).was, v.posted.at(-1).lit, v.posted.at(-1).editable], [draft.view, undefined, undefined, true]);
    });

    it("an earlier version comes with what it was before, has no button for it, and the first one has nothing marked", async () => {
      const v = await view({ ...draft, history: [{ ...entry(1, "ann"), tool: "artifact_create" }, ...draft.history] });
      const look = async (at, more) => { v.window.artifactViewer.open.show(at); v.net.receive({ t: "version", at, view: "<p>then</p>", data: null, title: "Plan", ...more }); v.spy(); await v.fromFrame({ artifact: "ready" }); return v.posted.at(-1); };
      const then = await look(2, { was: full("<p>before</p>") });
      assert.deepEqual([then.view, then.was, then.lit.ids.join(), then.editable], ["<p>then</p>", "<p>before</p>", "a,b", false]);
      assert.equal(v.button("What changed"), undefined);
      assert.equal((await look(2, { was: null })).was, "<p>then</p>"); // the same: then it is something one can't see
      const first = await look(1, {});
      assert.deepEqual([first.was, first.lit], [undefined, undefined]);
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
    await soon(() => assert.match(v.toast(), /there is no item a/));
  });

  it("what a type offers decides which buttons there are, not its name", async () => {
    const buttons = async (type) => { const v = await view({ ...hello, type }); return ["Present", "Add picture"].map((b) => !!v.button(b)); };
    assert.deepEqual([await buttons("html"), await buttons("slides"), await buttons("checklist"), await buttons("unheard-of")], [[false, true], [true, true], [false, false], [false, false]]);
  });

  describe("the title in the bar", () => {
    const named = { ...hello, retitles: true };
    const press = (v) => v.document.querySelector(".title h1 button").click();
    const field = (v) => v.document.querySelector(".title input");
    const key = (v, name) => field(v).dispatchEvent(new v.window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    const sent = (v) => v.sent.filter((m) => m.t === "title").map((m) => m.text);

    it("becomes a field when it is pressed, and what was typed goes to the server once", async () => {
      const v = await view(named);
      press(v);
      assert.equal(field(v).value, "Plan");
      field(v).value = "  Plan   B ";
      key(v, "Enter");
      assert.equal(field(v), null);
      assert.deepEqual(sent(v), ["Plan B"]);
      v.net.receive({ t: "change", entry: entry(2, "Mia"), title: "Plan B", seq: 2, view: null, data: null, restart: false });
      assert.equal(v.document.querySelector(".title h1").textContent, "Plan B");
    });
    it("stays as it was with Escape, with nothing in it or with nothing new, and going elsewhere keeps what was typed", async () => {
      const v = await view(named);
      for (const [text, end] of [["X", "Escape"], ["  ", "Enter"], ["Plan", "Enter"]]) { press(v); field(v).value = text; key(v, end); assert.equal(v.document.querySelector(".title h1").textContent, "Plan"); }
      assert.deepEqual(sent(v), []);
      press(v); field(v).value = "Plan C"; field(v).blur();
      assert.deepEqual(sent(v), ["Plan C"]);
    });
    it("news from others doesn't take away what somebody is typing, and a refusal is said", async () => {
      const v = await view(named);
      press(v); field(v).value = "Mi";
      v.net.receive({ t: "change", entry: entry(2, "ann"), title: "Theirs", seq: 2, view: null, data: null, restart: false });
      assert.equal(field(v).value, "Mi");
      key(v, "Enter");
      v.net.receive({ t: "done", command: v.sent.at(-1).command, ok: false, text: "the title is too long" });
      await tick(5);
      await soon(() => assert.match(v.toast(), /too long/));
      assert.equal(v.document.querySelector(".title h1").textContent, "Theirs");
    });
    it("is in the menu too, and only there for those who may change it, of what has one to change, as it is now", async () => {
      const v = await view(named);
      v.button("More").click(); v.button("Rename…").click(); await tick(5);
      assert.ok(field(v));
      for (const no of [{ role: "view" }, { retitles: false }, { retitles: undefined }, { draft: "x", merged: 3 }]) { const other = await view({ ...named, ...no }); assert.equal(other.document.querySelector(".title h1 button"), null); assert.equal(other.button("Rename…"), undefined); }
      const old = await view({ ...named, seq: 2, history: [entry(1, "ann"), entry(2, "ann")] });
      old.history().at(-1).click();
      assert.equal(old.document.querySelector(".title h1 button"), null);
    });
    it("is text, never markup", async () => {
      const v = await view({ ...named, title: `<img src=x>` });
      assert.equal(v.document.querySelector(".title img"), null);
      press(v);
      assert.equal(field(v).value, "<img src=x>");
    });
  });

  describe("a document that is empty and can't be begun by typing", () => {
    const blank = { ...hello, type: "app", title: "Board", view: "", data: {}, blank: true };
    const change = (more) => ({ t: "change", entry: entry(2, "Mia"), title: "Board", seq: 2, view: null, data: null, restart: false, blank: false, ...more });

    it("says so in its place, with what there is to begin with, and is on show when something is there", async () => {
      const v = await view(blank);
      assert.equal(v.iframe(), null);
      assert.match(v.text(), /This app is empty.*An agent can build it\. Or start with something small that works: ticking off things\./);
      assert.equal(v.button("Describe it"), undefined); // there is nobody to say it to
      v.button("Start with a list").click();
      assert.equal(v.sent.at(-1).t, "begin");
      v.net.receive(change({ view: full("<p>there</p>"), restart: true }));
      assert.ok(v.iframe());
      assert.doesNotMatch(v.text(), /is empty/);
      // Taken back, it is empty again.
      v.net.receive(change({ seq: 3, view: full(""), restart: true, blank: true }));
      assert.equal(v.iframe(), null);
      assert.match(v.text(), /is empty/);
      // Something that doesn't show yet, such as an app's records without a page, is something too.
      v.net.receive(change({ seq: 4, blank: false }));
      assert.ok(v.iframe());
    });
    it("leads to the chat where there is one, also when that comes later", async () => {
      const v = await view(blank, { chat: { name: "Claude" } });
      v.button("Describe it").click();
      assert.equal(v.document.activeElement, v.document.querySelector("#panel textarea"));
    });
    it("offers nothing to those who may only look, and a refusal is said", async () => {
      const reader = await view({ ...blank, role: "view" });
      assert.match(reader.text(), /This app is empty/);
      assert.equal(reader.button("Start with a list"), undefined);
      const v = await view(blank);
      v.net.receive({ t: "role", role: "view" });
      assert.equal(v.button("Start with a list"), undefined);
      v.net.receive({ t: "role", role: "edit" });
      v.button("Start with a list").click();
      v.net.receive({ t: "done", command: v.sent.at(-1).command, ok: false, text: "Somebody has begun it already." });
      await tick(5);
      await soon(() => assert.match(v.toast(), /begun it already/));
    });
    it("is an empty page for every other type, and a document that was closed for what it did doesn't come back with a change", async () => {
      assert.ok((await view({ ...hello, view: "", blank: true })).iframe());
      const v = await view({ ...blank, blank: false, view: "<p>x</p>" });
      const frame = v.iframe();
      frame.dispatchEvent(new v.window.Event("load")); frame.dispatchEvent(new v.window.Event("load"));
      assert.equal(v.iframe(), null);
      v.net.receive(change({}));
      assert.equal(v.iframe(), null);
    });
  });

  describe("folders", () => {
    const doc = (name, folder = "", updated = 1000) => ({ name, type: "html", title: name.toUpperCase(), folder, drafts: [], updated, by: "ann", deleted: null, role: "edit" });
    const listed = async (folders, docs = [], more = false, create = true) => {
      const v = await view({ ...hello, folder: "Clients/Acme" }, { list: true });
      v.net.toList({ t: "list", me: "Mia", create, more, docs, folders: Object.entries(folders).map(([path, documents]) => ({ path, documents })) });
      const folder = (name) => [...v.document.querySelectorAll("#list .shelf [aria-expanded]")].find((b) => b.querySelector(".ui-item-text").textContent === name);
      const shown = () => [...v.document.querySelectorAll("#list .shelf .ui-item-text")].map((b) => b.textContent);
      return { ...v, folder, shown, count: (name) => folder(name)?.querySelector("small").textContent };
    };
    it("are a tree. What is in one is asked for when it is opened, once", async () => {
      const some = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`z ${n}`, 1])), zs = Object.keys(some); // with so many, none stands open by itself
      const v = await listed({ "": 1, "Clients/Acme/2027": 2, "Clients/Bolt": 30, "a 10": 1, "a 2": 1, ...some }, [doc("top")]);
      assert.deepEqual(v.shown(), ["a 2", "a 10", "Clients", ...zs, "TOP"]);
      assert.equal(v.count("Clients"), "32"); // everything below it
      assert.deepEqual(v.net.asked, []);
      v.folder("Clients").click();
      assert.deepEqual(v.shown(), ["a 2", "a 10", "Clients", "Acme", "Bolt", ...zs, "TOP"]);
      v.folder("Bolt").click();
      assert.deepEqual(v.net.asked, [{ t: "folder", folder: "Clients" }, { t: "folder", folder: "Clients/Bolt" }]);
      assert.match(v.text(), /Loading/);
      v.net.toList({ t: "folder", folder: "Clients", first: true, docs: [], more: false });
      v.net.toList({ t: "folder", folder: "Clients/Bolt", first: true, docs: [doc("b2", "Clients/Bolt", 9), doc("b1", "Clients/Bolt", 8)], more: true });
      assert.deepEqual(v.shown().slice(3), ["Acme", "Bolt", "B2", "B1", ...zs, "TOP"]);
      v.button("Show more").click();
      v.button("Show more").click(); // it is on its way already
      assert.deepEqual(v.net.asked.slice(2), [{ t: "folder", folder: "Clients/Bolt", after: [8, "b1"] }]);
      v.net.toList({ t: "folder", folder: "Clients/Bolt", first: false, docs: [doc("b0", "Clients/Bolt", 7)], more: false });
      assert.deepEqual(v.shown().slice(5), ["B2", "B1", "B0", ...zs, "TOP"]);
      v.folder("Clients").click(); v.folder("Clients").click();
      assert.deepEqual([v.net.asked.length, v.shown().length], [3, 14]);
    });
    it("stand open by themselves the first time, when there are only a few", async () => {
      const v = await listed({ "": 1, A: 1, "B/C": 1 }, [doc("top")]);
      assert.deepEqual(v.net.asked.map((m) => m.folder).sort(), ["A", "B", "B/C"]);
      v.folder("A").click();
      v.net.toList({ t: "list", me: "Mia", create: true, more: false, docs: [doc("top")], folders: [{ path: "", documents: 1 }, { path: "A", documents: 1 }, { path: "B/C", documents: 1 }] });
      assert.equal(v.folder("A").getAttribute("aria-expanded"), "false"); // and then stay as somebody has left them
      assert.equal(v.folder("C").getAttribute("aria-expanded"), "true");
    });
    it("follow the news: new, moved and gone documents, and folders that come and go with them", async () => {
      const v = await listed({ "": 1, Old: 1 }, [doc("top")]);
      v.folder("Old").click();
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
      assert.match(v.document.querySelector(".bar .title").textContent, /ClientsAcme/);
      v.net.toList({ t: "folder", folder: "Clients/Acme", first: true, docs: [doc("plan", "Clients/Acme")], more: false });
      assert.equal(v.document.querySelector("#list [aria-current=page] .ui-item-text").textContent, "PLAN");
      v.net.asked.length = 0;
      v.net.toList({ t: "list", me: "Mia", create: true, folders: [{ path: "Clients/Acme", documents: 2 }], docs: [], more: false });
      assert.deepEqual(v.shown(), ["Clients", "Acme", "PLAN"]);
      assert.deepEqual(v.net.asked.map((m) => m.folder).sort(), ["Clients", "Clients/Acme"]);
      v.net.receive({ t: "place", folder: "" });
      assert.doesNotMatch(v.document.querySelector(".bar .title").textContent, /Clients/);
    });
    it("a drawing leaves the keyboard where it was", async () => {
      const v = await listed({ "": 1, A: 1, B: 1 }, [doc("top")]);
      for (const at of [() => v.folder("B"), () => v.button("New document"), () => v.button("Search"), () => v.button("New document in B")]) {
        at().focus();
        v.net.toList({ t: "folder", folder: "A", first: true, docs: [], more: false });
        assert.equal(v.document.activeElement, at());
      }
    });
    it("a search goes to the server, says where things are, and can do things too", async () => {
      const v = await listed({ "": 1 }, [doc("top")]);
      v.button("Search").click(); await tick();
      assert.ok((await v.find("")).some((row) => row.startsWith("TOP")));
      assert.deepEqual(v.net.asked, []); // what is there already
      await v.find("bol");
      assert.deepEqual(v.net.asked, [{ t: "search", search: "bol" }]);
      v.net.toList({ t: "found", search: "bo", first: true, docs: [doc("late")], more: false }); // an answer to something else
      v.net.toList({ t: "found", search: "bol", first: true, docs: [doc("bolt", "Clients/Bolt")], more: true });
      await tick();
      assert.deepEqual([...v.dialog().querySelectorAll("[role=option]")].map((o) => o.textContent), ["BOLTClients / Bolt"]);
      assert.match(v.dialog().textContent, /There are more/);
      await v.pick("BOLT");
      assert.equal(v.net.address, "bolt");
      v.button("Search").click();
      const asked = v.find("new doc"); await tick(130);
      v.net.toList({ t: "found", search: "new doc", first: true, docs: [], more: false });
      assert.deepEqual(await asked, ["New document"]);
      await v.pick("New document");
      assert.match(v.dialog().className, /make/);
    });
    it("a document is put into one from its bar, and only by those who may change it", async () => {
      const v = await listed({ "": 1, "Clients/Acme": 3 }, [doc("plan")]);
      v.window.artifactViewer.go("plan");
      await tick(5);
      v.button("Move to…").click(); await tick();
      assert.deepEqual(await v.find(""), ["Clients", "Clients / AcmeIt is here", "The top, in no folder"]);
      assert.deepEqual(await v.find("Clients / Bolt"), ["Make the folder “Clients / Bolt”"]);
      v.net.answers = [{ ok: false, text: "you may not" }];
      await v.pick("Make");
      await soon(() => assert.match(v.toast(), /you may not/));
      v.button("Move to…").click(); await tick();
      await v.pick("The top");
      await soon(() => assert.deepEqual([v.net.placed, v.toast(), v.dialog()], [["plan", ""], "Moved to the top.", null]));
      v.net.receive({ t: "role", role: "view" });
      assert.equal(v.button("Move to…"), undefined);
    });
    it("one is renamed with all that is in it, however many calls that takes, and what stayed is said", async () => {
      const v = await listed({ "Clients/Acme": 150 });
      v.button("Move or rename Clients / Acme").click();
      assert.equal(v.document.querySelector("[name=path]").value, "Clients/Acme");
      v.type("[name=path]", "Clients/Acme Ltd");
      v.net.answers = [{ ok: true, moved: 100, stayed: 0, why: null, next: "m" }, { ok: true, moved: 48, stayed: 2, why: "you may only read them", next: null }];
      v.submit("[name=path]"); await tick(20);
      assert.deepEqual(v.net.moves, [["Clients/Acme", "Clients/Acme Ltd", ""], ["Clients/Acme", "Clients/Acme Ltd", "m"]]);
      await soon(() => assert.match(v.toast(), /Moved 148 documents\. 2 stayed: you may only read them/));
      assert.equal((await listed({ A: 1 }, [], false, false)).button("Move or rename A"), undefined);
    });
    it("a new document goes into the one that was opened last", async () => {
      const v = await listed({ "Clients/Acme": 1 });
      v.folder("Clients").click(); v.folder("Clients").click();
      v.button("New document").click();
      assert.equal(v.document.querySelector("select[name=folder]").value, "Clients");
      v.type("[name=title]", "T"); v.document.querySelector(".kinds button").click(); await tick();
      assert.equal(v.net.made[0].folder, "Clients");
    });
  });

  describe("a document's own address", () => {
    const items = { t: "list", me: "Mia", create: true, more: false, folders: [{ path: "", documents: 2 }], docs: ["plan", "notes"].map((name, i) => ({ name, type: "html", title: name.toUpperCase(), folder: "", drafts: [], updated: 9 - i, by: "ann", deleted: null, role: "edit" })) };
    const passWith = (claims) => `x.${btoa(JSON.stringify({ exp: 4e9, ...claims }))}.x`;
    const listed = (v) => !!v.document.querySelector("#list h1");
    it("opened by somebody themselves has the list beside the document, and goes along to the next one", async () => {
      const v = await view(hello, { address: `doc=plan&pass=${passWith({})}` });
      v.net.toList(items);
      assert.deepEqual([v.net.address, listed(v), v.window.location.hash], ["plan", true, "#doc=plan"]);
      assert.equal(v.document.querySelector("#list [aria-current=page] .ui-item-text").textContent, "PLAN");
      assert.ok(v.button("Move to…"));
      [...v.document.querySelectorAll("#list a")].find((a) => /NOTES/.test(a.textContent)).click();
      assert.deepEqual([v.net.address, v.window.location.hash], ["notes", "#doc=notes"]); // a reload stays with it
    });
    it("shows that document alone in a page around it, without the bar, and with a pass that is good for nothing else", async () => {
      for (const [what, options] of Object.entries({ framed: { address: "doc=plan", around: true }, "no bar": { address: "doc=plan&bar=0" }, limited: { address: `doc=plan&pass=${passWith({ doc: "plan" })}` } })) {
        const v = await view({ ...hello, folder: "Secret name" }, options);
        assert.deepEqual([v.net.address, listed(v), v.document.getElementById("list"), v.net.toList], ["plan", false, null, undefined], what);
        assert.equal(v.button("Move to…") ?? v.document.querySelector(".back, .unfold"), null, what);
        assert.doesNotMatch(v.text(), /Secret name/, what);
      }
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
      const shell = (v) => v.document.getElementById("shell"), press = (v) => { v.document.body.dispatchEvent(new v.window.KeyboardEvent("keydown", { key: "[", bubbles: true })); };
      assert.equal(shell(v).folded, false);
      v.button("Hide the list").click();
      assert.deepEqual([shell(v).folded, v.window.localStorage.getItem("ui-shell:artifacts")], [true, "1"]);
      v.net.toList(items); // news doesn't bring it back
      assert.equal(shell(v).folded, true);
      press(v);
      assert.equal(shell(v).folded, false);
      assert.equal(shell(await view(hello, { address: "doc=plan", folded: true })).folded, true);
      assert.equal(shell(await view(hello, { list: true, folded: true })).folded, false); // with no document there is nothing else to look at
    });
  });

  describe("a new document", () => {
    const listed = async (create, options = {}) => { const v = await view(hello, { list: true, ...options }); v.net.toList({ t: "list", me: "Mia", folders: [], docs: [], more: false, create }); return v; };
    it("is offered only to those who may make one", async () => {
      const [may, mayNot] = [await listed(true), await listed(false)];
      assert.ok(may.button("New document"));
      assert.equal(mayNot.button("New document"), undefined);
      assert.match(mayNot.text(), /Ask an agent to create one/);
    });
    const cards = (v) => [...v.document.querySelectorAll(".kinds button")], card = (v, name) => cards(v).find((b) => b.value === name);
    const key = (el, key) => { const e = new el.ownerDocument.defaultView.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented; };
    it("gets a name from its title, another one when that is taken, and opens", async () => {
      const v = await listed(true);
      v.button("New document").click();
      assert.equal(v.document.querySelector("[name=fill]"), null); // no agent, so nothing about one
      v.type("[name=title]", "Café plan: Año 2027!");
      v.net.answers = [{ ok: false, code: "exists", text: "taken" }];
      card(v, "checklist").click();
      await tick();
      assert.deepEqual(v.net.made.map((d) => [d.type, d.title]), [["checklist", "Café plan: Año 2027!"], ["checklist", "Café plan: Año 2027!"]]);
      assert.equal(v.net.made[0].name, "cafe-plan-ano-2027");
      assert.match(v.net.made[1].name, /^cafe-plan-ano-2027-[0-9a-f]{6}$/);
      assert.equal(v.net.address, v.net.made[1].name);
      assert.equal(v.dialog(), null);
    });
    it("in a script without plain letters gets a name too, and after a refusal another kind can be picked", async () => {
      const v = await listed(true);
      v.button("New document").click();
      v.type("[name=title]", "計画");
      v.net.answers = [{ ok: false, code: "not_allowed", text: "your pass doesn't let you" }];
      card(v, "html").click();
      await tick();
      assert.match(v.net.made[0].name, /^html-[0-9a-f]{6}$/);
      assert.match(v.text(), /your pass doesn't let you/);
      assert.equal(v.net.address, undefined);
      assert.equal(v.document.querySelector("[aria-busy=true]"), null);
      card(v, "slides").click();
      await tick();
      assert.deepEqual([v.net.made[1].type, v.net.address], ["slides", v.net.made[1].name]);
    });
    it("can be filled by the agent, which is asked about it in the chat beside it", async () => {
      const v = await listed(true, { agent: "Helper" });
      v.button("New document").click();
      v.type("[name=title]", "A packing list");
      v.document.querySelector("[name=fill]").checked = true;
      card(v, "html").click(); await tick(10);
      assert.equal(v.net.made[0].name, "a-packing-list");
      const { request, origin } = v.told.filter((m) => m.artifacts === "agent").at(-1);
      assert.equal(origin, HOST);
      same([request.text, request.document?.address ?? null], ["Make a first version of “A packing list”.", "a-packing-list"]);
      assert.deepEqual(v.log(), [["mine", "Make a first version of “A packing list”."]]);
      // Without that, nobody is asked.
      const other = await listed(true, { agent: "Helper" });
      other.button("New document").click(); card(other, "html").click(); await tick(10);
      assert.deepEqual([other.net.made[0].title, other.told.filter((m) => m.artifacts === "agent")], ["Untitled", []]);
    });
    it("is made from a card for each type, with what its contract says and nothing else", async () => {
      const v = await listed(true, { types: [{ ...TYPES[0], preview: [{ as: "heading", d: "M1 1h9" }, { as: "ink", d: "M2 2h9v9z" }] }, TYPES[3], { name: "plain", label: "<b>Plain</b>", about: "<img src=x onerror=alert(1)>" }] });
      v.button("New document").click();
      assert.deepEqual(cards(v).map((b) => [b.value, b.textContent]), [["html", "Document"], ["checklist", "Checklist"], ["plain", "<b>Plain</b>"]]);
      const [drawn, named, plain] = cards(v).map((b) => b.closest("article"));
      assert.deepEqual([...drawn.querySelectorAll("path")].map((p) => [p.getAttribute("class"), p.getAttribute("d")]), [["as-heading", "M1 1h9"], ["as-ink", "M2 2h9v9z"]]);
      assert.deepEqual([named, plain].map((c) => c.querySelector("ui-icon").getAttribute("name")), ["type-checklist", "page"]);
      assert.equal(plain.querySelector("img, b"), null);
      assert.equal(v.document.getElementById(cards(v)[1].getAttribute("aria-describedby")).textContent, "About Checklist."); // read out with the name
    });
    it("is made once, however often a card is pressed", async () => {
      const v = await listed(true), made = [];
      let answer; v.net.create = (document) => { made.push(document); return new Promise((resolve) => { answer = resolve; }); };
      v.button("New document").click();
      card(v, "html").click(); card(v, "html").click(); card(v, "slides").click(); await tick();
      assert.deepEqual([made.map((d) => d.type), card(v, "html").getAttribute("aria-busy")], [["html"], "true"]);
      answer({ ok: true, document: made[0] }); await tick();
      assert.deepEqual([v.net.address, v.dialog(), made.length], [made[0].name, null, 1]);
    });
    it("works by the keyboard: Enter leads from the title to the cards, and the arrows through them", async () => {
      const v = await listed(true), at = () => v.document.activeElement.value;
      v.button("New document").click();
      const title = v.document.querySelector("[name=title]");
      assert.equal(v.document.activeElement, title);
      v.submit("[name=title]"); await tick(); // what Enter does
      assert.deepEqual([at(), v.net.made], ["html", undefined]);
      title.focus(); assert.ok(key(title, "ArrowDown")); assert.equal(at(), "html");
      cards(v).forEach((b, i) => { b.closest("article").getBoundingClientRect = () => ({ top: Math.floor(i / 3) * 100, left: (i % 3) * 100 }); }); // three and two
      const walk = (...keys) => keys.map((k) => { key(v.document.activeElement, k); return at(); });
      assert.deepEqual(walk("ArrowRight", "ArrowDown", "ArrowUp", "End", "ArrowRight", "ArrowDown", "Home", "ArrowLeft"), ["slides", "board", "slides", "board", "board", "board", "html", "html"]);
      assert.deepEqual(walk("ArrowRight", "ArrowRight", "ArrowDown"), ["slides", "app", "board"]); // there is nothing right under it
      walk("Home", "ArrowUp");
      assert.equal(v.document.activeElement, title);
      assert.equal(key(title, "ArrowUp"), false);
    });
    it("says when there are more cards below, until the last one is in view", async () => {
      const v = await listed(true);
      v.button("New document").click();
      const all = v.document.querySelector(".kinds"), more = () => all.hasAttribute("data-more");
      await tick(5);
      assert.equal(more(), false);
      const size = (more) => { for (const [name, value] of Object.entries(more)) Object.defineProperty(all, name, { configurable: true, writable: true, value }); all.dispatchEvent(new v.window.Event("scroll")); };
      size({ scrollHeight: 500, clientHeight: 300, scrollTop: 0 }); assert.equal(more(), true);
      size({ scrollTop: 150 }); assert.equal(more(), true);
      size({ scrollTop: 199.5 }); assert.equal(more(), false); // as far as it goes, which needn't be a whole number
      size({ scrollTop: 20 }); assert.equal(more(), true);
      size({ clientHeight: 500, scrollTop: 0 }); assert.equal(more(), false);
    });
    it("needs no choice where there is one type, and with a finger the title waits until it is touched", async () => {
      const one = await listed(true, { types: [TYPES[3]] });
      one.button("New document").click();
      one.type("[name=title]", "Camping"); one.submit("[name=title]"); await tick();
      assert.deepEqual(one.net.made.map((d) => [d.type, d.title]), [["checklist", "Camping"]]);
      const phone = await listed(true, { width: 390 });
      phone.button("New document").click();
      assert.equal(phone.document.activeElement, cards(phone)[0]);
    });
  });

  describe("the agent beside a document", () => {
    const talking = async (first = hello) => {
      const v = await view(first, { agent: "Helper" });
      v.chat();
      v.say = (text) => { v.write(text); return v.told.filter((m) => m.artifacts === "agent").at(-1); };
      v.event = (run, event) => v.fromHost({ artifacts: "agent", run, event });
      return v;
    };
    it("isn't there without an adapter, and an address alone doesn't make one", async () => {
      assert.equal((await view()).dock(), "");
      const dom = new JSDOM(file("view.html").replace(/<script[^>]*><\/script>/, "").replace("%TYPES%", "[]"), { url: "http://localhost:8799/view#agent=Helper", runScripts: "outside-only", pretendToBeVisual: true });
      open.push(dom);
      complete(dom.window);
      dom.window.artifactRecording = { list() {}, open: (_a, fn) => { fn(structuredClone(hello)); return { send() {}, close() {} }; }, fill() {} };
      dom.window.eval(files["viewer.js"]);
      dom.window.artifactViewer.go("plan");
      assert.equal(dom.window.document.getElementById("dock").textContent, "");
    });
    it("gets the words, the document and what is selected, and shows what comes back", async () => {
      const v = await talking();
      await v.fromFrame({ artifact: "selected", ids: ["a", 5, "b"], text: "old words" });
      assert.match(v.text(), /“old words”/);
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
    it("what it asks while nobody is looking is said, and is there to answer", async () => {
      const v = await talking();
      const { run } = v.say("Something nice");
      v.button("Close").click();
      v.event(run, { type: "question", text: "For whom?", options: ["Leo"] });
      v.fromHost({ artifacts: "agent", run, end: true }); await tick(5);
      await soon(() => assert.match(v.toast(), /Helper asks: For whom\?/));
      v.chat();
      v.button("Leo").click();
      assert.equal(v.told.at(-1).request.text, "Leo");
    });
    it("one that has no document yet is there where none is open, and goes along with what comes of it", async () => {
      const v = await view(hello, { list: true, agent: "Helper" });
      v.net.toList({ t: "list", me: "Mia", folders: [], docs: [], more: false, create: true });
      assert.match(v.dock(), /Ask for something new/);
      v.chat(); v.write("Something nice");
      const { run, request } = v.told.at(-1);
      same(request, { conversation: request.conversation, text: "Something nice", document: null, selection: null });
      v.button("Close").click();
      v.fromHost({ artifacts: "agent", run, event: { type: "question", text: "For whom?", options: ["Leo"] } });
      v.fromHost({ artifacts: "agent", run, end: true });
      v.chat(); v.button("Leo").click();
      const next = v.told.at(-1);
      assert.equal(next.request.conversation, request.conversation);
      v.fromHost({ artifacts: "agent", run: next.run, event: { type: "open", document: "packing" } });
      await tick(5);
      assert.equal(v.net.address, "packing");
      assert.deepEqual(v.log().map(([, text]) => text), ["Something nice", "For whom?", "Leo"]);
      v.window.artifactViewer.go(null); v.chat();
      assert.equal(v.log().length, 1); // the next one begins anew
    });
    it("what it has made opens where the conversation is, and the conversation goes along", async () => {
      const v = await talking();
      const { run, request } = v.say("A packing list");
      v.event(run, { type: "open", document: "packing" }); await tick(5);
      assert.equal(v.net.address, "packing");
      v.event(run, { type: "text", text: "Here it is." });
      v.fromHost({ artifacts: "agent", run, end: true });
      assert.deepEqual(v.log(), [["mine", "A packing list"], ["theirs", "Here it is."]]);
      const next = v.say("Add socks");
      assert.deepEqual([next.request.conversation, next.request.document.address], [request.conversation, "packing"]);
    });
    it("somebody who may only read can ask too, and what is typed stays when the document changes", async () => {
      const v = await talking({ ...hello, role: "view" });
      v.type("#panel textarea", "half a sent");
      v.net.receive({ t: "change", entry: entry(2, "ann"), title: "Plan 2", seq: 2, key: "k2", view: full("<p>new</p>"), data: null, restart: false });
      assert.equal(v.document.querySelector("#panel textarea").value, "half a sent");
      v.history();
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
      v.chat();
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
      v.chat();
      v.net.reply = async function* (_r, signal) { yield { type: "text", text: "Once" }; await new Promise((r) => signal.addEventListener("abort", r)); yield { type: "text", text: " upon" }; };
      await v.say("Write a book");
      v.button("Stop").click();
      await tick(5);
      assert.equal(v.net.requests[0].signal.aborted, true);
      assert.deepEqual(v.log(), [["mine", "Write a book"], ["theirs", "Once"], ["note", "Stopped."]]);
    });
    it("stays open from one document to the next, with a conversation for each", async () => {
      const v = await chatting();
      v.chat();
      await v.say("About the plan");
      v.window.artifactViewer.go("other");
      await tick(5);
      assert.equal(v.document.querySelector("#panel [role=tab][aria-selected=true]").textContent, "Chat");
      assert.equal(v.log().length, 1); // only who answers
      assert.notEqual(v.document.activeElement.tagName, "TEXTAREA");
      v.window.artifactViewer.go("plan");
      await tick(5);
      assert.deepEqual(v.log()[0], ["mine", "About the plan"]);
      v.window.innerWidth = 390; // there it would lie on top of the document
      v.window.artifactViewer.go("other");
      assert.equal(v.document.querySelector("#panel").hidden, true);
      v.window.innerWidth = 1280;
      v.window.artifactViewer.go("plan");
      assert.equal(v.document.querySelector("#panel").hidden, true); // it was closed
    });
    it("says what is wrong when the one that was asked for isn't there, and takes no words", async () => {
      const v = await chatting({ name: "Chat", problem: "ARTIFACTS_CHAT is codex. It needs the helper." });
      v.chat();
      assert.deepEqual(v.log(), [["failed", "ARTIFACTS_CHAT is codex. It needs the helper."]]);
      assert.equal(v.document.querySelector("#panel textarea"), null);
    });
    it("isn't there without one, when the page around says no, and gives way to that page's agent", async () => {
      assert.equal((await chatting({ name: null })).dock(), "");
      assert.equal((await view(hello, { chat: { name: "Claude Code" }, address: "doc=plan&chat=0" })).dock(), "");
      const v = await view(hello, { chat: { name: "Claude Code" }, agent: "Helper" });
      v.chat();
      v.write("x");
      assert.deepEqual([v.net.requests.length, v.told.at(-1).request.text], [0, "x"]);
    });
    it("what it did for the reader can be undone by them in the history, and what it did for others can't", async () => {
      const did = (seq, who, more) => ({ ...entry(seq, who), ...more });
      const v = await chatting(undefined, { ...hello, seq: 4, history: [entry(1, "ann"), did(2, "Claude Code", { chat: true, for: "Mia" }), did(3, "Claude Code", { chat: true, for: "Leo" }), did(4, "Claude", { for: "Mia" })] });
      const offers = [];
      for (const at of [2, 3]) {
        v.history()[4 - at].click();
        await tick();
        offers.push(!!v.button("Undo this change"));
      }
      assert.deepEqual(offers, [true, false]);
    });
  });

  it("knows what is the reader's own by whose it is, not by a name", async () => {
    const did = (seq, who, more) => ({ ...entry(seq, who), kind: "person", ...more });
    // They were called "Me" until this computer could tell their name, and somebody else has the same one.
    const v = await view({ ...hello, me: "Mia Jansen", mine: "m1", seq: 4, history: [did(1, "ann"), did(2, "Me", { by: "m1" }), did(3, "Mia Jansen", { by: "m2" }), did(4, "Claude", { kind: "agent", for: "Me", by: "m1" })] });
    const rows = v.history(), offers = [];
    assert.deepEqual(rows.map((row) => row.querySelector(".who")?.textContent ?? row.textContent).map((text) => /You|Mia Jansen|Claude for you/.exec(text)?.[0]), ["Claude for you", "Mia Jansen", "You", undefined]);
    for (const at of [2, 3]) { v.history()[4 - at].click(); await tick(); offers.push(!!v.button("Undo this change")); }
    assert.deepEqual(offers, [true, false]);
    v.net.receive({ t: "presence", now: Date.now(), present: [["Mia Jansen", "m1"], ["Mia Jansen", "m2"]].map(([name, by]) => ({ name, by, kind: "person", draft: "main", at: Date.now() })) });
    assert.deepEqual([...v.document.querySelectorAll(".bar .face")].map((f) => f.textContent), ["M"]);
  });
  it("names the reader, unless the computer couldn't tell", async () => {
    const v = await view();
    for (const [me, says] of [["Mia Jansen", "Mia Jansen"], ["Me", "You"]]) {
      v.net.toList({ t: "list", me, folders: [], docs: [], more: false, create: true });
      await tick();
      assert.equal(v.document.querySelector("#you .ui-item-text").textContent, says);
    }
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
      assert.deepEqual(from.filter((f) => !["../contract", "../web.gen", "./formula", "./app-start"].includes(f)), [], name);
    }
  });
  it("and the rest of the code knows none of them by name", async () => {
    const files = ["artifact.ts", "tools.ts", "serve.ts", "frame.ts", "live.ts", "registry.ts", "web/viewer.js", "web/bridge.js", "web/embed.js"];
    // An actor can be of the kind "app". That is no document type.
    for (const name of files) assert.doesNotMatch(readFileSync(new URL(`../../src/${name}`, import.meta.url), "utf8").replaceAll('kind === "app"', ""), /(===|includes\(|get\() ?"(html|slides|sheet|diagram|app|cell|article)"/, name);
  });
});
