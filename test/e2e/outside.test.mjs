// The example, from the outside: its real page, its real server, its three people, its agent, and an agent from
// elsewhere. Everything goes over HTTP and WebSockets, as it would for people.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Browser, until } from "./browser.mjs";
import { start } from "./server.mjs";

let server;
const browsers = [];
before(async () => { server = await start(fileURLToPath(new URL("../../example/", import.meta.url)), 8787, "/"); });
after(async () => { browsers.forEach((b) => b.close()); await server?.stop(); });

/** Somebody at their own computer, who has picked a name. */
async function as(id) {
  const browser = new Browser();
  browsers.push(browser);
  const page = await browser.open(`${server.base}/`);
  const $ = (selector) => page.window.document.querySelector(selector);
  const inner = (path) => browser.pages.filter((p) => p.parent && p.url.pathname.startsWith(path) && Browser.shown(p)).at(-1);
  $(`#${id}`).click();
  const person = {
    browser, page, $,
    viewer: () => inner("/artifacts/view")?.window.document,
    socket: () => inner("/artifacts/view").socket,
    doc: () => inner("/artifacts/frame/"),
    text: () => inner("/artifacts/frame/")?.window.document.body.textContent ?? "",
    titles: () => [...person.viewer().querySelectorAll("#list li b")].map((b) => b.textContent).sort(),
    /** Clicks a document in the list and waits until it is on show. */
    async open(title) {
      (await until(() => [...person.viewer().querySelectorAll("#list a")].find((a) => a.textContent.includes(title)), title)).click();
      await until(() => person.viewer().title.includes(title) && person.doc(), `${title} on show`);
    },
    pass: async () => (await browser.fetch(`${server.base}/pass`)).text(),
    /** The HTTP interface, with this person's own pass. */
    api: async (path, method = "GET", body) => { const r = await fetch(`${server.base}/artifacts/v1/${path}`, { method, headers: { authorization: `Bearer ${await person.pass()}` }, ...(body && { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json().catch(() => null) }; },
    agent: async (artifact, words) => (await browser.fetch(`${server.base}/agent`, { method: "POST", body: JSON.stringify({ artifact, words }) })).json(),
  };
  await until(() => person.viewer()?.querySelector("#list li"), "the list");
  return person;
}

describe("three people", () => {
  let mia, leo, kim;
  before(async () => { mia = await as("mia"); [leo, kim] = await Promise.all([as("leo"), as("kim")]); });

  it("each sees what they have access to", () => {
    assert.deepEqual([mia, leo, kim].map((p) => p.titles()), [["Surprise for Kim", "Weekend trip"], ["Surprise for Kim", "Weekend trip"], ["Weekend trip"]]);
  });

  it("a document shows up inside the page, through both frames and their policies", async () => {
    await mia.open("Weekend trip");
    await until(() => /We leave on Friday/.test(mia.text()), "its text");
    assert.deepEqual([mia.browser.blocked, mia.browser.errors], [[], []]);
    assert.equal(mia.doc().origin, "null"); // an origin of its own
    assert.ok(mia.browser.pages.every((p) => !p.window.location.href.includes("pass=")));
  });

  it("what one person types, the other sees, and the history names them", async () => {
    await leo.open("Weekend trip");
    const p = [...mia.doc().window.document.querySelectorAll("[data-edit]")].find((el) => el.textContent.startsWith("We leave"));
    const { window } = mia.doc();
    p.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
    p.textContent = "We leave on Friday at five.";
    p.dispatchEvent(new window.Event("input", { bubbles: true }));
    p.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    await until(() => /Friday at five/.test(leo.text()), "Leo to see it");
    [...leo.viewer().querySelectorAll("button")].find((b) => b.textContent === "History").click();
    assert.match(leo.viewer().querySelector("#panel").textContent, /MiaTyped in the text/);
  });

  it("an agent works for Leo: with his access, under his name, live on both screens", async () => {
    assert.equal((await leo.agent("trip", "Bring <warm> socks & a torch")).ok, true);
    await until(() => /Bring <warm> socks & a torch/.test(mia.text()), "Mia to see it");
    await until(() => /Helper \w{3} for Leo/.test(leo.viewer().querySelector("#panel").textContent), "the history");
  });

  it("Kim may read the trip and nothing more, and neither may her agent", async () => {
    await kim.open("Weekend trip");
    await until(() => /Friday/.test(kim.text()), "its text");
    assert.equal(kim.doc().window.document.querySelectorAll("[contenteditable]").length, 0);
    assert.deepEqual([...kim.viewer().querySelectorAll("button")].map((b) => b.textContent).filter((b) => /draft|Delete|picture|Merge/i.test(b)), []);
    assert.deepEqual([await kim.agent("trip", "x")].map((r) => [r.ok, r.code]), [[false, "not_allowed"]]);
    // Going around the page doesn't help: the socket refuses too.
    const before = (await mia.api("documents/trip")).body.document.seq;
    kim.socket().send(JSON.stringify({ t: "delete", command: "x" }));
    kim.socket().send(JSON.stringify({ t: "restore", at: 1, command: "y" }));
    assert.equal((await kim.api("documents/trip", "PATCH", { access: { members: { "user:kim": "manage" } } })).status, 403);
    assert.equal((await mia.api("documents/trip")).body.document.seq, before);
  });

  it("Kim must not see the surprise: not with her pass, not through her agent, not by its address", async () => {
    for (const path of ["documents/surprise", "documents/surprise/content", "documents/surprise/log"]) assert.equal((await kim.api(path)).status, 404, path);
    assert.equal((await kim.api("tools/artifact_read", "POST", { artifact: "surprise" })).status, 404);
    assert.equal((await kim.agent("surprise", "x")).code, "no_such_artifact");
    const view = await kim.browser.open(`${server.base}/artifacts/view#doc=surprise&pass=${await kim.pass()}`);
    await until(() => /no such document|no access/.test(view.window.document.body.textContent), "a refusal");
    assert.ok(kim.browser.pages.every((p) => !p.window.document.documentElement.outerHTML.includes("blue box")));
  });

  it("Mia shares it with Kim, who sees it, and takes it back, and it leaves Kim's screen", async () => {
    assert.equal((await mia.api("documents/surprise", "PATCH", { access: { members: { "user:kim": "view" } } })).status, 200);
    await kim.open("Surprise for Kim");
    await until(() => /blue box/.test(kim.text()), "its text");
    await mia.api("documents/surprise", "PATCH", { access: { members: { "user:kim": null } } });
    await until(() => /no longer have access/.test(kim.$("output").textContent), "the page around it to hear of it");
    assert.equal(kim.viewer().querySelector("iframe"), null);
    await until(() => !kim.titles().includes("Surprise for Kim"), "the list");
  });

  it("an agent from elsewhere connects over MCP with the pass that Leo got, and is Leo's agent", async () => {
    const { url, headers } = await (await leo.browser.fetch(`${server.base}/connect`)).json();
    const connect = async (token) => { const c = new Client({ name: "claude-code", version: "1" }); await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: token } })); return c; };
    const agent = await connect(headers);
    const call = async (name, args) => { const r = await agent.callTool({ name, arguments: args }); return { ok: !r.isError, text: r.content.map((c) => c.text).join("\n") }; };
    assert.match((await call("artifact_list", {})).text, /surprise[\s\S]*trip|trip[\s\S]*surprise/);
    await call("artifact_read", { artifact: "trip" });
    const added = await call("artifact_edit", { artifact: "trip", old_string: "</article>", new_string: "<p>Fill the tank.</p>\n</article>" });
    assert.equal(added.ok, true, added.text);
    await until(() => /Fill the tank/.test(leo.text()), "Leo to see it");
    assert.equal((await call("artifact_delete", { artifact: "trip" })).ok, false);
    await agent.close();
    await assert.rejects(connect({}), /pass|401|Unauthorized/i);
  });

  it("a picture that an agent sends from its shell is shown inside both frames", async () => {
    const { headers } = await (await leo.browser.fetch(`${server.base}/connect`)).json();
    const tool = async (name, args) => (await fetch(`${server.base}/artifacts/v1/tools/${name}`, { method: "POST", headers: { ...headers, "x-agent-session": "pics" }, body: JSON.stringify(args) })).json();
    const address = /"(http[^"]+)"/.exec((await tool("artifact_image", { artifact: "trip" })).text)[1];
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const ref = /image:\w+/.exec(await (await fetch(address, { method: "POST", body: png })).text())[0];
    await tool("artifact_read", { artifact: "trip" });
    const edit = await tool("artifact_edit", { artifact: "trip", old_string: "</article>", new_string: `<img src="${ref}" alt="The lake">\n</article>` });
    assert.equal(edit.ok, true, edit.text);
    await until(() => leo.doc().window.document.querySelector("img"), "the picture");
    assert.deepEqual(await leo.doc().pictures(), ["shown"]);
  });

  it("a new document of every type opens for whoever made it", async () => {
    for (const type of ["html", "slides", "sheet", "diagram", "app"]) {
      const { body } = await mia.api("documents", "POST", { name: `new-${type}`, title: `New ${type}`, type });
      assert.equal(body.document.role, "manage");
      await mia.open(`New ${type}`);
      await until(() => mia.doc()?.url.pathname.endsWith(`/${type}`), type);
    }
    assert.deepEqual([mia.browser.blocked, mia.browser.errors], [[], []]);
    assert.ok(!leo.titles().some((t) => t.startsWith("New")));
  });

  it("an app runs, and a click in it reaches everybody", async () => {
    const made = await mia.api("documents", "POST", { name: "poll", title: "Poll", type: "app", access: { members: { "user:leo": "edit" } }, content: `<app title="Poll"><collection name="o" fields="title:text votes:number"><record title="Soup" votes="0"/></collection><markup><p id="who"></p><button id="b"></button></markup><script>artifact.onChange((d) => { document.getElementById("who").textContent = artifact.user; const b = document.getElementById("b"); b.textContent = d.o[0].title + " " + d.o[0].votes; b.onclick = () => artifact.add(d.o[0].id, "votes", 1); });</script></app>` });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    for (const who of [mia, leo]) { await who.open("Poll"); await until(() => /Soup 0/.test(who.text()), "the poll"); }
    assert.match(leo.text(), /Leo/);
    leo.doc().window.document.getElementById("b").click();
    await until(() => /Soup 1/.test(mia.text()) && /Soup 1/.test(leo.text()), "the vote");
  });

  it("another website can't put the documents in a frame", async () => {
    const page = await mia.browser.open(`${server.base}/artifacts/view`, { page: { url: new URL("https://evil.example/"), origin: "https://evil.example", frames: new Map() }, adopted() {} });
    assert.equal(page, null);
    assert.deepEqual(mia.browser.blocked.splice(0), ["frame /artifacts/view inside https://evil.example"]);
  });

  it("without a name there is no pass", async () => {
    for (const path of ["pass", "connect"]) assert.equal((await fetch(`${server.base}/${path}`)).status, 401);
    assert.equal((await fetch(`${server.base}/i-am/constructor`, { method: "POST" })).status, 404);
  });
});
