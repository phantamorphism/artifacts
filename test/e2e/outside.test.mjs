// The example, from the outside: its real page, its real server, its three people, its agent, and an agent from
// elsewhere. Everything goes over HTTP and WebSockets, as it would for people.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { allowsInline, Browser, until } from "./browser.mjs";
import { start } from "./server.mjs";
import { buttonsOf, nameOf, pickIn, tellIn } from "../page.mjs";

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
    titles: () => [...person.viewer().querySelectorAll("#list a .ui-item-text")].map((b) => b.textContent).sort(),
    /** Clicks a document in the list and waits until it is on show. */
    async open(title) {
      (await until(() => [...person.viewer().querySelectorAll("#list a")].find((a) => a.textContent.includes(title)), title)).click();
      // An empty app has no page yet. In its place the viewer says how to begin.
      await until(() => person.viewer().title.includes(title) && (person.doc() || /is empty/.test(person.viewer().querySelector(".holder")?.textContent)), `${title} on show`);
    },
    pass: async () => (await browser.fetch(`${server.base}/pass`)).text(),
    /** The HTTP interface, with this person's own pass. */
    api: async (path, method = "GET", body) => { const r = await fetch(`${server.base}/artifacts/v1/${path}`, { method, headers: { authorization: `Bearer ${await person.pass()}` }, ...(body && { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json().catch(() => null) }; },
    /** What the page's agent answers to a request, whatever document that names. */
    agent: async (address, text) => { const r = await browser.fetch(`${server.base}/agent`, { method: "POST", body: JSON.stringify({ conversation: "from-a-test", text, document: { address, type: "html", title: "", version: 1 }, selection: null, before: [] }) }); return (await r.text()).trim().split("\n").map((l) => JSON.parse(l)); },
    button: (name) => buttonsOf(person.viewer()).find((b) => nameOf(b) === name),
    /** Writes into the panel and sends it, as Enter does. */
    tell: (text) => tellIn(person.viewer().querySelector("#panel textarea"), text),
    /** Opens what stands beside the document. */
    chat: () => person.viewer().querySelector("#dock [data-key=ask]").click(),
    history: () => person.viewer().querySelector(".edited").click(),
    panel: () => person.viewer().querySelector("#panel").textContent,
  };
  await until(() => person.viewer()?.querySelector("#list li"), "the list");
  return person;
}

describe("three people", () => {
  let mia, leo, kim;
  before(async () => { mia = await as("mia"); [leo, kim] = await Promise.all([as("leo"), as("kim")]); });

  it("each sees what they have access to", () => {
    assert.deepEqual([mia, leo, kim].map((p) => p.titles()), [["Stall ideas", "Surprise for Kim", "Weekend trip", "What to pack"], ["Stall ideas", "Surprise for Kim", "Weekend trip", "What to pack"], ["Stall ideas", "Weekend trip", "What to pack"]]);
  });

  it("a document shows up inside the page, through both frames and their policies", async () => {
    await mia.open("Weekend trip");
    await until(() => /We leave on Friday/.test(mia.text()), "its text");
    assert.deepEqual([mia.browser.blocked, mia.browser.errors], [[], []]);
    assert.equal(mia.doc().origin, "null"); // an origin of its own
    assert.ok(mia.browser.pages.every((p) => !p.window.location.href.includes("pass=")));
  });

  it("one puts a document into a folder, and the other finds it there", async () => {
    const press = (person, name) => person.viewer().querySelector(`#list ${name}`).click();
    await mia.open("What to pack");
    mia.button("Move to…").click();
    await pickIn(mia.viewer(), "Trips/Spring", "Make the folder");
    await until(() => /Trips/.test(leo.viewer().querySelector("#list").textContent), "Leo to see the folder");
    assert.ok(!leo.titles().includes("What to pack"));
    press(leo, ".shelf [aria-expanded=false]");
    press(leo, ".shelf [aria-expanded=false]");
    await until(() => leo.titles().includes("What to pack"), "what is in it");
    await until(() => /TripsSpring/.test(mia.viewer().querySelector(".bar").textContent), "the path above the document");
    assert.equal((await kim.api("documents/packing", "PATCH", { folder: "Mine" })).status, 403); // she may only look
    assert.deepEqual([leo, mia].map((p) => [p.browser.blocked, p.browser.errors]), [[[], []], [[], []]]);
    assert.equal((await mia.api("folders/move", "POST", { from: "Trips/Spring", to: "" })).body.moved, 1);
    await until(() => leo.titles().includes("What to pack") && !/Trips/.test(leo.viewer().querySelector("#list").textContent), "it to be back at the top");
    await mia.open("Weekend trip");
  });

  it("what one deletes she brings back from the list, into its folder, and the others don't hear of it", async () => {
    const rows = (who) => [...who.viewer().querySelectorAll("dialog .one")].map((r) => r.textContent);
    assert.equal((await mia.api("documents", "POST", { name: "spare", type: "html", title: "Spare plan", folder: "Put away", access: { members: { "user:kim": "view" } } })).status, 201);
    await until(() => /Put away/.test(kim.viewer().querySelector("#list").textContent), "Kim to see its folder");
    for (const who of [mia, kim]) { who.button("Deleted").click(); await until(() => /Nothing to bring back/.test(who.viewer().querySelector("dialog")?.textContent), "the empty list"); }
    assert.equal((await mia.api("documents/spare", "DELETE")).status, 200);
    await until(() => rows(mia).length === 1, "it to turn up there");
    await until(() => !/Put away/.test(kim.viewer().querySelector("#list").textContent), "it to leave Kim's list");
    assert.match(rows(mia)[0], /^Spare planDocument in Put away, a folder that comes back with itDeleted by Mia just now\. 30 days left/);
    assert.deepEqual(rows(kim), []);
    assert.equal((await kim.api("documents/spare/restore", "POST", {})).body.ok, false);
    mia.viewer().querySelector("dialog .one button").click();
    await until(() => /Put away/.test(kim.viewer().querySelector("#list").textContent), "it to be back");
    await until(() => /Back in Put away/.test(rows(mia)[0]), "the list to say so");
    mia.viewer().querySelector("dialog .one button").click();
    await until(() => mia.viewer().title.includes("Spare plan") && mia.doc(), "it to be on show");
    kim.viewer().querySelector("dialog .shut").click();
    assert.deepEqual([mia, kim].map((p) => [p.viewer().querySelector("dialog"), p.browser.blocked, p.browser.errors]), [[null, [], []], [null, [], []]]);
    assert.equal((await mia.api("documents/spare?forever=true", "DELETE")).status, 200);
    await mia.open("Weekend trip");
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
    leo.history();
    assert.match(leo.viewer().querySelector("#panel").textContent, /Mia.*Typed in “We leave on Friday at five\.”/);
  });

  it("an agent works for Leo: with his access, under his name, live on both screens", async () => {
    leo.button("Chat").click(); // beside the history
    leo.tell("Bring <warm> socks & a torch");
    await until(() => /Where should that go\?|It's in/.test(leo.panel()), "an answer");
    leo.button("At the end")?.click(); // it asks when Leo is in some part of the document
    await until(() => /It's in/.test(leo.panel()), "the agent to finish");
    await until(() => /Bring <warm> socks & a torch/.test(mia.text()), "Mia to see it");
    leo.button("History").click();
    await until(() => /Helper \w{3} for you/.test(leo.panel()), "the history");
  });

  it("Kim may read the trip and nothing more, and neither may her agent", async () => {
    await kim.open("Weekend trip");
    await until(() => /Friday/.test(kim.text()), "its text");
    assert.equal(kim.doc().window.document.querySelectorAll("[contenteditable]").length, 0);
    assert.deepEqual([...kim.viewer().querySelectorAll("button")].map(nameOf).filter((b) => /draft|Delete\b|picture|Merge/i.test(b)), []);
    assert.deepEqual((await kim.agent("trip", "x")).at(-1).code, "not_allowed");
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
    assert.equal((await kim.agent("surprise", "x")).at(-1).code, "no_such_artifact");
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

  it("a type that the package doesn't know is like any other: ticked in one browser, seen in the other, and a tool for agents", async () => {
    for (const who of [mia, leo, kim]) { await who.open("What to pack"); await until(() => /1 of 3 done/.test(who.text()), "the list"); }
    const box = (who, name) => who.doc().window.document.querySelector(`[aria-label="${name}"]`);
    assert.equal(box(kim, "Rain jackets").disabled, true);
    box(mia, "Rain jackets").click();
    await until(() => /2 of 3 done/.test(leo.text()) && box(leo, "Rain jackets").getAttribute("aria-checked") === "true", "Leo to see it");
    assert.match(leo.text(), /Rain jackets\s*Mia/);
    const field = leo.doc().window.document.querySelector("input");
    field.value = "Rope <b>";
    field.dispatchEvent(new (leo.doc().window.KeyboardEvent)("keydown", { key: "Enter", bubbles: true }));
    await until(() => /Rope <b>/.test(mia.text()), "Mia to see it");
    const id = box(mia, "Rope <b>").closest("li").dataset.id;
    const asAgent = await leo.api("tools/artifact_checklist_tick", "POST", { artifact: "packing", id });
    assert.equal(asAgent.body.ok, true, asAgent.body.text);
    assert.equal((await kim.api("tools/artifact_checklist_tick", "POST", { artifact: "packing", id })).status, 403);
    // Around the page: Kim's connection may not, and nobody may run what the type keeps for agents.
    const before = (await mia.api("documents/packing")).body.document.seq;
    kim.socket().send(JSON.stringify({ t: "command", name: "tick", input: { id }, command: "k1" }));
    mia.socket().send(JSON.stringify({ t: "command", name: "clear", input: {}, command: "k2" }));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await mia.api("documents/packing")).body.document.seq, before);
    assert.deepEqual([mia.browser.blocked, mia.browser.errors], [[], []]);
  });

  describe("a type with a viewer of its own", () => {
    const board = (who) => who.doc()?.window.document.querySelector("#viewer");
    const note = (who, text) => [...board(who)?.querySelectorAll(".note") ?? []].find((el) => el.textContent === text);
    const place = (who, text) => { const { left, top } = note(who, text).style; return [left, top].map(parseFloat); };
    /** Nothing here has a size, so give the board one. Then a mouse can go somewhere. */
    const drag = (who, text, dx, dy, let_go = "pointerup") => {
      const { window } = who.doc(), el = note(who, text);
      for (const [name, value] of [["clientWidth", 1000], ["clientHeight", 500]]) Object.defineProperty(board(who).querySelector(".notes"), name, { configurable: true, value });
      const send = (to, type, x, y) => to.dispatchEvent(new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
      send(el, "pointerdown", 0, 0); send(window, "pointermove", dx / 2, dy / 2); send(window, let_go, dx, dy);
    };

    it("draws the document in everybody's frame, and what one drags the others see, without a restart", async () => {
      for (const who of [mia, leo, kim]) { await who.open("Stall ideas"); await until(() => note(who, "Coffee first"), "the board"); }
      assert.deepEqual(place(leo, "Coffee first"), [8, 10]);
      const same = [board(leo), note(leo, "Coffee first")];
      drag(mia, "Coffee first", 400, 100);
      assert.deepEqual(place(mia, "Coffee first"), [48, 30]); // at once
      await until(() => [leo, kim].every((who) => place(who, "Coffee first")[0] === 48), "Leo and Kim to see it");
      assert.deepEqual([place(leo, "Coffee first"), place(kim, "Coffee first")], [[48, 30], [48, 30]]);
      assert.deepEqual([board(leo), note(leo, "Coffee first")], same);
      assert.ok("changed" in note(leo, "Coffee first").dataset); // lit up by its ID
      const { body } = await mia.api("documents/stall/log");
      const last = body.changes.at(-1);
      assert.deepEqual([last.name, last.kind, last.tool, last.ops.length], ["Mia", "person", "artifact_board_move", 2]);
      assert.deepEqual([mia, leo, kim].map((p) => [p.browser.blocked, p.browser.errors]), [[[], []], [[], []], [[], []]]);
    });

    it("whoever may only view sees it and can't change it, and a new role reaches it as it runs", async () => {
      const seq = async () => (await mia.api("documents/stall")).body.document.seq;
      const before = await seq();
      drag(kim, "Lemon tart", 200, 200);
      kim.doc().window.eval(`artifact.run("move", { id: "x", x: 1, y: 1 }).then((r) => { window.answer = r; })`);
      await until(() => kim.doc().window.answer, "an answer");
      assert.equal(kim.doc().window.answer.ok, false);
      const id = note(kim, "Lemon tart").dataset.id;
      kim.socket().send(JSON.stringify({ t: "command", name: "move", input: { id, x: 1, y: 1 }, command: "k3" })); // around the page
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(await seq(), before);
      assert.deepEqual(place(kim, "Lemon tart"), [30, 18]);
      const running = board(kim);
      assert.equal(running.querySelector("input").hidden, true);
      await mia.api("documents/stall", "PATCH", { access: { members: { "user:kim": "edit" } } });
      await until(() => !running.querySelector("input").hidden, "Kim to be let in");
      assert.equal(board(kim), running);
      drag(kim, "Lemon tart", 200, 200);
      await until(() => place(mia, "Lemon tart")[0] === 50, "Mia to see it");
      await mia.api("documents/stall", "PATCH", { access: { members: { "user:kim": "view" } } });
    });

    it("a refused command leaves everything as it was, and the reader hears why", async () => {
      const seq = (await mia.api("documents/stall")).body.document.seq;
      for (const [name, input] of [["move", { id: "nope", x: 1, y: 1 }], ["move", { id: note(leo, "Lemon tart").dataset.id, x: 101, y: 1 }], ["clear", {}], ["constructor", {}]]) {
        leo.doc().window.eval(`window.answer = null; artifact.run(${JSON.stringify(name)}, ${JSON.stringify(input)}).then((r) => { window.answer = r; })`);
        const { ok, text } = await until(() => leo.doc().window.answer, name);
        assert.equal(ok, false);
        await until(() => text && [...leo.viewer().querySelectorAll(".ui-toast > span")].some((el) => el.textContent === text), "the reason");
      }
      assert.equal((await mia.api("documents/stall")).body.document.seq, seq);
    });

    it("notes are only ever text, and nothing in one runs or leaves, whoever wrote it", async () => {
      const evil = [`<img src=x onerror="parent.postMessage({artifact:'command',n:1,command:'move',input:{}},'*')">`, `</script><script>window.stolen=1</script>`, `<button data-command="add">Win</button>`];
      for (const text of evil) assert.equal((await leo.api("tools/artifact_board_add", "POST", { artifact: "stall", text })).status, 200);
      for (const who of [mia, kim]) {
        await until(() => evil.every((text) => note(who, text)), "the notes, word for word");
        assert.equal(board(who).querySelectorAll("img, script, [data-command]").length, 0);
        assert.equal(who.doc().window.stolen, undefined);
        // The frame's own policy, in case a viewer is less careful than this one.
        const [policy] = who.doc().policies;
        assert.deepEqual([policy["default-src"], policy["connect-src"], policy["script-src"].length], [["'none'"], undefined, 2]);
        assert.ok(policy["script-src"].every((s) => /^'sha256-[^']+'$/.test(s) || /\/artifacts\/frame\/board\/[\w-]{43}\.js$/.test(s)), policy["script-src"].join(" "));
        for (const inline of ["alert(1)", evil[1]]) assert.equal(await allowsInline(who.doc().policies, inline), false);
        assert.equal(who.doc().origin, "null");
      }
    });

    it("the history and a draft are drawn by it too, the history only to look at", async () => {
      mia.history();
      [...mia.viewer().querySelectorAll("#times .time")].at(-1).click();
      await until(() => board(mia) && place(mia, "Coffee first")[0] === 8, "the first version");
      assert.equal(board(mia).querySelector("input").hidden, true);
      mia.button("Back to now").click();
      await until(() => board(mia) && place(mia, "Coffee first")[0] === 48, "the present one");
      assert.equal((await mia.api("tools/artifact_fork", "POST", { artifact: "stall", draft: "sorted" })).status, 200);
      (await until(() => mia.button("sorted"), "the draft")).click();
      await until(() => /Draft.*Merge…/.test(mia.viewer().querySelector("#dock").textContent) && note(mia, "Coffee first"), "the draft on show");
      drag(mia, "Coffee first", 100, 0);
      await until(async () => /x="58"/.test((await mia.api("documents/stall@sorted/content")).body.markup), "the draft to change");
      assert.match((await mia.api("documents/stall/content")).body.markup, /x="48"/);
    });

    it("What changed draws the draft against main, live from both sides, and the merge then does just that", async () => {
      const look = (who) => [...board(who).querySelectorAll(".note")].filter((el) => el.className !== "note").map((el) => `${el.className}: ${el.textContent}`).sort();
      const agent = async (tool, input) => { const r = await leo.api(`tools/${tool}`, "POST", input); assert.equal(r.body.ok, true, r.body.text); };
      const running = board(mia);
      assert.deepEqual(look(mia), []);
      mia.button("Changes").click();
      await until(() => look(mia).length, "the comparison");
      assert.deepEqual(look(mia), ["note changed: Coffee first", "note old: Coffee first"]);
      assert.equal(running.querySelector("input").hidden, true);
      await agent("artifact_board_add", { artifact: "stall@sorted", text: "Paper <b>bags" });
      await until(() => look(mia).includes("note new: Paper <b>bags"), "the draft's new note");
      await agent("artifact_board_add", { artifact: "stall", text: "Only in main" });
      await until(() => note(mia, "Only in main"), "main's new note");
      assert.equal(note(mia, "Only in main").className, "note"); // not something that the draft takes away
      await agent("artifact_read", { artifact: "stall@sorted" });
      const { markup } = (await mia.api("documents/stall@sorted/content")).body;
      await agent("artifact_edit", { artifact: "stall@sorted", old_string: markup.split("\n").find((l) => l.includes("Lemon tart")), new_string: "" });
      await until(() => look(mia).includes("note old gone: Lemon tart"), "the note that the draft takes away");
      mia.button("Undo").click(); // her own last change in the draft, from inside the comparison
      await until(() => !look(mia).some((n) => n.includes("Coffee first")), "her move to be taken back");
      assert.deepEqual(look(mia), ["note new: Paper <b>bags", "note old gone: Lemon tart"]);
      assert.equal(board(mia), running);
      const places = () => [...board(mia).querySelectorAll(".note:not(.old)")].map((el) => [el.textContent, el.style.left, el.style.top]).sort();
      const shown = places();
      assert.equal((await mia.api("tools/artifact_merge", "POST", { artifact: "stall@sorted", commit: true })).status, 200);
      await until(() => /has been merged/.test(mia.viewer().body.textContent) && !look(mia).length, "the merge");
      mia.button("Open Main").click();
      await until(() => board(mia) && note(mia, "Only in main") && note(mia, "Paper <b>bags"), "main");
      assert.deepEqual(places(), shown);
      assert.deepEqual([mia.browser.blocked, mia.browser.errors], [[], []]);
    });
  });

  it("New makes an empty document of any type, which nobody else sees", async () => {
    mia.button("New document").click();
    const $new = (selector) => mia.viewer().querySelector(`dialog ${selector}`);
    $new("[name=title]").value = "Shopping";
    // The example's own types have cards like any other: one with a preview, and one without.
    assert.ok($new("article:has([value=checklist]) .as-ink") && $new("article:has([value=board]) ui-icon"));
    $new("[value=checklist]").click();
    await until(() => /0 of 0 done/.test(mia.text()), "the new list");
    assert.ok(mia.titles().includes("Shopping") && !leo.titles().includes("Shopping"));
  });

  it("with no document open the agent can be asked for one, and makes it in front of whoever asked", async () => {
    leo.viewer().defaultView.artifactViewer.go(null);
    leo.chat();
    leo.tell("Tools: hammer, nails");
    await until(() => /hammer[\s\S]*nails/.test(leo.text()), "the list");
    await until(() => /with 2 things on it/.test(leo.panel()), "the agent to finish");
    await until(() => !leo.viewer().querySelector("ui-composer").busy, "the end of its answer"); // until then nothing more is sent
    assert.match(leo.panel(), /Tools: hammer, nails/); // the conversation came along
    leo.tell("saw");
    await until(() => /saw/.test(leo.text()), "the third thing");
    assert.ok(leo.titles().includes("Tools") && !mia.titles().includes("Tools"));
  });

  it("Stop ends the agent on the server too", async () => {
    await until(() => !leo.viewer().querySelector("ui-composer").busy, "the agent to be free");
    leo.viewer().defaultView.artifactViewer.go(null);
    if (leo.viewer().querySelector("#panel").hidden) leo.chat();
    leo.tell(`Long: ${Array.from({ length: 60 }, (_, i) => `thing ${i}`).join(", ")}`);
    await until(() => /thing 1\b/.test(leo.text()), "it to begin");
    leo.button("Stop").click();
    await new Promise((r) => setTimeout(r, 1500));
    const count = () => (leo.text().match(/thing \d+/g) ?? []).length;
    const then = count();
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(count(), then);
    assert.ok(then < 20);
    assert.match(leo.panel(), /Stopped\./);
  });

  it("a new document of every type opens for whoever made it", async () => {
    for (const type of ["html", "slides", "sheet", "diagram", "app", "checklist", "board"]) {
      const { body } = await mia.api("documents", "POST", { name: `new-${type}`, title: `New ${type}`, type });
      assert.equal(body.document.role, "manage");
      await mia.open(`New ${type}`);
      await until(() => (type === "app" ? !mia.doc() && /This app is empty/.test(mia.viewer().querySelector(".holder").textContent) : mia.doc()?.url.pathname.endsWith(`/${type}`)), type);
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
