// Artifacts as a server of its own, used by a page and a server at another address that know nothing about Workers.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Artifacts, ArtifactsError } from "../../dist/client.js";
import { secret } from "../../scripts/dev.mjs";
import { Browser, until } from "./browser.mjs";
import { turn } from "../model.mjs";
import { start } from "./server.mjs";

const PAGE = "http://localhost:8791", STRANGER = "http://localhost:8792";
let server, pages, artifacts;
/** What the model says next, and what it was asked. It stands in for Anthropic's API, at an address of its own. */
const answers = [], questions = [];
let seconds = 600, handedOut = 0;
const mia = { id: "42", name: "Mia", groups: ["board"] };
const page = (options) => `<!doctype html><html><body><h1>A page</h1><div id="here"></div><script type="module" src="/app.js"></script></body></html>`;
const app = (query) => `import { embedArtifact } from "${server.base}/embed.js";
window.states = []; window.closed = [];
window.view = embedArtifact(document.getElementById("here"), { url: "${server.base}", document: new URLSearchParams(location.search).get("doc") || undefined, fit: true, theme: "dark", pass: () => fetch("/pass").then((r) => r.text()), onState: (s) => states.push(s), onClosed: (r) => closed.push(r) });`;

before(async () => {
  server = await start(fileURLToPath(new URL("../../", import.meta.url)), 8790, "/view", ["--var", `ARTIFACTS_FRAME_ANCESTORS:${PAGE}`, "--var", "ANTHROPIC_API_KEY:not-a-key", "--var", "ANTHROPIC_BASE_URL:http://localhost:8793"]);
  artifacts = new Artifacts({ url: server.base, secret });
  pages = [8791, 8792].map((port) => createServer(async (request, response) => {
    if (request.url === "/pass") { handedOut++; return response.end(await artifacts.passFor(mia, { seconds })); }
    response.setHeader("content-type", request.url === "/app.js" ? "text/javascript" : "text/html");
    response.end(request.url === "/app.js" ? app() : page());
  }).listen(port));
  pages.push(createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    questions.push(JSON.parse(body));
    response.setHeader("content-type", "text/event-stream");
    const next = answers.shift();
    if (next) response.end(next); else response.write(": thinking\n\n"); // and never comes to an end
    request.socket.on("close", () => { questions.at(-1).hungUp = true; });
  }).listen(8793));
});
after(async () => { pages?.forEach((p) => p.close()); await server?.stop(); });

describe("the client", () => {
  it("creates, reads, changes, shares, lists, deletes and restores", async () => {
    const made = await artifacts.create({ name: "plan", type: "html", title: "Plan", content: "<article><h1>Plan</h1><p>One.</p></article>", access: { members: { "user:42": "edit" } } });
    assert.deepEqual([made.name, made.role, made.seq, made.access], ["plan", "manage", 1, { everyone: null, members: { "user:42": "edit" } }]);
    await assert.rejects(artifacts.create({ name: "plan", type: "html", title: "Again" }), (e) => e instanceof ArtifactsError && e.code === "exists" && e.status === 409);
    await assert.rejects(artifacts.create({ name: "Not A Name", type: "html", title: "x" }), (e) => e.code === "bad_input");
    const hers = artifacts.as(mia);
    assert.equal((await hers.get("plan")).role, "edit");
    assert.equal(await artifacts.as({ id: "7" }).get("plan"), null);
    assert.equal(await artifacts.as({ id: "7" }).content("plan"), null);
    assert.match((await hers.content("plan")).markup, /<p id="\w+">One\.<\/p>/);
    const agent = artifacts.as({ agent: "helper", for: mia, session: "run-1" });
    assert.equal((await agent.call("artifact_edit", { artifact: "plan", old_string: "One", new_string: "Two" })).code, "not_read");
    await agent.call("artifact_read", { artifact: "plan" });
    const twice = [await agent.call("artifact_edit", { artifact: "plan", old_string: "One", new_string: "One and" }, "call-1"), await agent.call("artifact_edit", { artifact: "plan", old_string: "One", new_string: "One and" }, "call-1")];
    assert.deepEqual(twice.map((r) => r.code), ["ok", "replayed"]);
    assert.match((await hers.content("plan")).markup, />One and\.</);
    assert.match((await hers.content("plan", 1)).markup, />One\.</);
    assert.deepEqual((await hers.changes("plan")).map((c) => [c.seq, c.name, c.for]), [[1, "System", null], [2, "helper run", "Mia"]]);
    await assert.rejects(hers.share("plan", { everyone: "view" }), (e) => e.status === 403);
    await assert.rejects(hers.delete("plan"), (e) => e.status === 403);
    await artifacts.share("plan", { members: { "user:42": null, "group:board": "manage" } });
    assert.equal((await hers.get("plan")).role, "manage");
    await hers.restore("plan", 1);
    assert.match((await hers.content("plan")).markup, />One\.</);
    await hers.delete("plan");
    assert.deepEqual([(await hers.list()).length, (await hers.list({ deleted: true })).length, await hers.content("plan")], [0, 1, null]);
    await hers.restore("plan");
    assert.equal((await hers.list({ search: "pla" }))[0].name, "plan");
    await artifacts.create({ name: "gone", type: "sheet", title: "Gone" });
    await artifacts.delete("gone", { forever: true });
    assert.equal((await artifacts.list({ deleted: true })).length, 0);
  });
  it("puts documents into folders, and moves a folder larger than one call can", async () => {
    const shelf = artifacts.space("shelf");
    await Promise.all(Array.from({ length: 130 }, (_, i) => shelf.create({ name: `n${i}`, type: "html", title: `N ${i}`, folder: i ? "Clients/Acme" : "Clients" })));
    assert.deepEqual(await shelf.folders(), [{ path: "Clients", documents: 1 }, { path: "Clients/Acme", documents: 129 }]);
    assert.deepEqual(await shelf.moveFolder("Clients", "People/All"), { moved: 130, stayed: 0, why: null });
    assert.equal((await shelf.place("n0", "")).folder, "");
    assert.deepEqual([(await shelf.list({ folder: "" })).map((d) => d.name), (await shelf.list({ folder: "People", nested: true })).length, (await shelf.list({ folder: "People" })).length], [["n0"], 129, 0]);
    await assert.rejects(shelf.moveFolder("Clients", "x"), (e) => e.status === 404);
  });
  it("keeps spaces apart", async () => {
    const other = artifacts.space("other");
    await other.create({ name: "plan", type: "html", title: "Another plan", access: { everyone: "manage" } });
    assert.equal((await artifacts.get("plan")).title, "Plan");
    assert.equal((await other.as(mia).get("plan")).title, "Another plan");
    assert.deepEqual((await other.as(mia).list()).map((d) => d.title), ["Another plan"]);
  });
  it("hands tools to a model in the shape that model APIs take", async () => {
    const tools = await artifacts.as({ agent: "helper", for: mia }).tools();
    assert.ok(tools.length >= 17);
    for (const tool of tools) { assert.match(tool.name, /^[a-z_]{1,64}$/); assert.equal(tool.input_schema.type, "object"); assert.ok(tool.description.length > 20); }
    const edit = tools.find((t) => t.name === "artifact_edit");
    assert.deepEqual(edit.input_schema.required, ["artifact"]);
  });
  it("says which types there are and what can be done to each", async () => {
    const types = await artifacts.types();
    assert.deepEqual(types.map((t) => t.name), ["html", "slides", "sheet", "diagram", "app"]);
    assert.deepEqual(types.flatMap((t) => t.commands.map((c) => c.tool)), ["artifact_sheet_edit", "artifact_diagram_edit", "artifact_app_data"]);
    assert.ok(types.every((t) => t.version === 1 && t.label && t.about));
  });
  it("a wrong secret is an error in the set-up, not an answer for the model", async () => {
    const wrong = new Artifacts({ url: server.base, secret: "x".repeat(40) });
    await assert.rejects(wrong.list(), (e) => e.status === 401 && e.code === "signature");
    await assert.rejects(wrong.call("artifact_list", {}), (e) => e.status === 401);
    await assert.rejects(new Artifacts({ url: server.base, secret: "short" }).list(), /at least 32/);
  });
  it("a guest's link opens one document, read only, without a page around it", async () => {
    await artifacts.create({ name: "public-note", type: "html", title: "Note", content: "<article><h1>Note</h1><p>For guests.</p></article>" });
    const link = await artifacts.link({ id: "guest" }, { document: "public-note", grant: { "public-note": "view" }, seconds: 60 });
    const browser = new Browser();
    const view = await browser.open(link);
    assert.equal(view.window.location.hash, "#doc=public-note"); // the pass is out of the address
    const frame = await until(() => browser.pages[1]?.window.document.querySelector("p") && browser.pages[1], "the document");
    assert.match(frame.window.document.body.textContent, /For guests/);
    assert.equal(frame.window.document.querySelector("[contenteditable]"), null);
    assert.equal(view.window.document.getElementById("list").hidden, true); // there is nothing else for them
    assert.deepEqual([browser.blocked, browser.errors], [[], []]);
    browser.close();
  });
  it("somebody who opens a document's address has their other documents beside it, and can go to one", async () => {
    for (const name of ["first-one", "second-one"]) await artifacts.create({ name, type: "html", title: name, content: `<article><h1>${name}</h1><p>Text of ${name}.</p></article>`, access: { members: { "user:7": "view" } } });
    const browser = new Browser();
    const { window } = await browser.open(`${server.base}/view#doc=first-one&pass=${await artifacts.passFor({ id: "7", name: "Ada" })}`);
    const shown = (text) => until(() => browser.pages.some((p) => p.parent && Browser.shown(p) && p.window.document.body.textContent.includes(text)), text);
    const links = await until(() => { const all = [...window.document.querySelectorAll("#list a")]; return all.length === 2 && all; }, "the list");
    await shown("Text of first-one");
    links.find((a) => /second-one/.test(a.textContent)).click();
    await shown("Text of second-one");
    assert.equal(window.location.hash, "#doc=second-one");
    assert.deepEqual([browser.blocked, browser.errors], [[], []]);
    browser.close();
  });
});

describe("a page on another address", () => {
  const visit = async (origin, doc) => {
    const browser = new Browser();
    const page = await browser.open(`${origin}/?doc=${doc}`);
    return { browser, page, frame: () => browser.pages.findLast((p) => p.url.pathname.startsWith("/frame/") && Browser.shown(p)) };
  };
  before(() => artifacts.get("public-note").then((d) => d ?? artifacts.create({ name: "public-note", type: "html", title: "Note", content: "<article><h1>Note</h1><p>For guests.</p></article>" })));
  it("shows a document, hears its title, role and height, and can switch to another", async () => {
    await artifacts.create({ name: "board", type: "slides", title: "Board", access: { members: { "user:42": "edit" } } });
    const { browser, page, frame } = await visit(PAGE, "public-note");
    await artifacts.share("public-note", { members: { "user:42": "view" } });
    await until(() => page.window.closed.length || page.window.states.length, "an answer");
    if (!page.window.states.length) page.window.view.open("public-note");
    await until(() => /For guests/.test(frame()?.window.document.body.textContent), "the document");
    assert.deepEqual({ ...page.window.states.at(-1) }, { document: "public-note", title: "Note", type: "html", role: "view" });
    assert.equal(frame().window.document.documentElement.style.colorScheme, "dark");
    await until(() => /px$/.test(page.window.view.frame.style.height), "its height");
    page.window.view.open("board");
    await until(() => frame()?.url.pathname === "/frame/slides" && /Board/.test(frame().window.document.body.textContent), "the slides");
    assert.equal(page.window.states.at(-1).title, "Board");
    assert.deepEqual([browser.blocked, browser.errors], [[], []]);
    browser.close();
  });
  it("an address that isn't on the list can't", async () => {
    const { browser } = await visit(STRANGER, "public-note");
    await until(() => browser.blocked.length, "the refusal");
    assert.deepEqual(browser.blocked, [`frame /view inside ${STRANGER}`]);
    browser.close();
  });
  it("when a pass runs out, the page gets a new one and nobody notices", async () => {
    seconds = 8; // the viewer asks again halfway
    const { browser, frame } = await visit(PAGE, "board");
    await until(() => /Board/.test(frame()?.window.document.body.textContent), "the slides");
    const before = handedOut;
    seconds = 600;
    await new Promise((r) => setTimeout(r, 8200));
    await artifacts.call("artifact_edit", { artifact: "board", old_string: "Board<", new_string: "Board, later<" });
    await until(() => /Board, later/.test(frame()?.window.document.body.textContent), "the change");
    assert.equal(handedOut, before + 1);
    assert.doesNotMatch(browser.pages.find((p) => p.url.pathname === "/view").window.document.body.textContent, /Not connected/);
    browser.close();
  });
  it("words typed while the connection is down arrive once it is back, and only once", async () => {
    seconds = 600;
    const { browser, frame } = await visit(PAGE, "board");
    await until(() => /Board/.test(frame()?.window.document.body.textContent), "the slides");
    const viewer = browser.pages.find((p) => p.url.pathname === "/view");
    const { socket } = viewer;
    // The answer to this edit never arrives: the line drops right after it was sent.
    const receive = socket.onmessage;
    socket.onmessage = () => {};
    const el = frame().window.document.querySelector("[data-edit]"), { window } = frame();
    el.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
    el.textContent = "Typed at a bad moment";
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
    el.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(receive);
    socket.onclose({ code: 1006, reason: "" });
    await until(() => viewer.socket !== socket && /Typed at a bad moment/.test(frame()?.window.document.body.textContent), "it to come back");
    const changes = (await artifacts.changes("board")).filter((c) => c.tool === "typed");
    assert.equal(changes.length, 1);
    browser.close();
  });
});

describe("the chat component in the viewer", () => {
  const visit = async (limits = {}) => {
    const browser = new Browser();
    const page = await browser.open(`${server.base}/#pass=${await artifacts.passFor(mia, { share: "manage", ...limits })}`);
    const viewer = () => page.window.document, box = () => viewer().querySelector("chat-box"), inside = (q) => [...box()?.shadowRoot.querySelectorAll(q) ?? []];
    const button = (name) => [...viewer().querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
    await until(() => viewer()?.querySelector("#list h1"), "the list");
    return { browser, page, viewer, box, inside, button, press: (label) => inside("button").find((b) => b.getAttribute("aria-label") === label).click(),
      say(text) { const field = inside(".write textarea")[0]; field.value = text; field.dispatchEvent(new page.window.Event("input")); inside(".write")[0].dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true })); },
      log: () => inside(".log")[0]?.textContent ?? "", chips: () => inside(".chips")[0].textContent,
      text: () => browser.pages.findLast((p) => p.url.pathname.startsWith("/frame/") && Browser.shown(p))?.window.document.body.textContent ?? "" };
  };
  it("makes a document, which opens, and changes it in the same chat, which knows what is open", async () => {
    const v = await visit();
    assert.equal(v.page.window.location.hash, ""); // the pass is out of the address
    await until(async () => (await v.page.window.fetch("/chat/me")).status === 401, "the refusal"); // without one there is no chat
    await until(() => v.box(), "the chat");
    v.button("New").click();
    answers.push(turn([{ tool: "artifact_create", input: { artifact: "chat-list", type: "html", title: "Packing", content: "<article><h1>Packing</h1><p>Socks</p></article>" } }]), turn([{ text: "Here is your list." }]));
    const words = v.viewer().querySelector("#newwords");
    words.value = "A packing list";
    words.closest("form").dispatchEvent(new v.page.window.Event("submit", { bubbles: true, cancelable: true }));
    await until(() => /Socks/.test(v.text()) && /Here is your list\./.test(v.log()), "the new document and the answer");
    assert.equal(v.page.window.document.title, "Packing");
    await until(() => /Packing/.test(v.chips()), "the document's name beside the words");
    answers.push(turn([{ tool: "artifact_read", input: { artifact: "chat-list" } }]), turn([{ tool: "artifact_edit", input: { artifact: "chat-list", old_string: "Socks", new_string: "Socks and a torch" } }]), turn([{ text: "Added a torch." }]));
    v.say("Add a torch");
    await until(() => /Socks and a torch/.test(v.text()) && /Added a torch\./.test(v.log()), "the change");
    assert.match(JSON.stringify(questions.at(-1).messages), /A packing list[\s\S]*Here is your list[\s\S]*artifact\\+":\\+"chat-list[\s\S]*Add a torch/);
    const [made, changed] = await artifacts.changes("chat-list");
    assert.deepEqual([made.kind, made.for, changed.for], ["agent", "Mia", "Mia"]);
    assert.deepEqual([v.browser.blocked, v.browser.errors], [[], []]);
    v.browser.close();
  });
  it("Stop reaches the model, and what was said is there on the next visit", async () => {
    const v = await visit();
    await until(() => v.box(), "the chat");
    v.inside(".launcher")[0].click();
    await until(() => /Added a torch\./.test(v.log()), "what was said before");
    const before = questions.length;
    v.say("Think for a long time");
    await until(() => questions.length > before, "the question");
    v.press("Stop");
    await until(() => questions.at(-1).hungUp, "the model to be left alone");
    await until(() => /Stopped/.test(v.log()), "the word");
    v.browser.close();
  });
  it("isn't there for somebody who may only look, and one with a pass for one document finds nothing said about others", async () => {
    const guest = await visit({ max: "view" }), one = await visit({ document: "chat-list" });
    await until(() => one.box(), "the chat");
    one.inside(".launcher")[0].click();
    await until(() => /What should happen/.test(one.log()), "an empty chat");
    assert.equal(guest.box(), null);
    assert.deepEqual([one.browser.errors, guest.browser.errors], [[], []]);
    guest.browser.close(); one.browser.close();
  });
  it("without a pass it says so", async () => {
    const browser = new Browser();
    await browser.open(`${server.base}/`);
    await until(() => /needs a pass/.test(browser.pages[0].window.document.body.textContent), "the words");
    browser.close();
  });
});
