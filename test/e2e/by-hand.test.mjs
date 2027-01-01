// A new document of each kind, begun by a person in the viewer, without an agent: the real server, the real page, and frames with
// what it really sends. There is no layout here, so how it looks is for a real browser.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Artifacts } from "../../dist/client.js";
import { secret } from "../../scripts/dev.mjs";
import { Browser, until } from "./browser.mjs";
import { buttonsOf, nameOf } from "../page.mjs";
import { start } from "./server.mjs";

let server, artifacts;
before(async () => {
  server = await start(fileURLToPath(new URL("../../", import.meta.url)), 8796, "/view", ["--var", "ARTIFACTS_CHAT:off"]);
  artifacts = new Artifacts({ url: server.base, secret });
});
after(() => server?.stop());

/** Opens a new document as somebody, and gives short names to what they do in it. */
async function begun(name, type) {
  await artifacts.create({ name, type, title: "Untitled", access: { members: { "user:mia": "edit" } } });
  const browser = new Browser(), pass = await artifacts.passFor({ id: "mia", name: "Mia" });
  const page = await browser.open(`${server.base}/#pass=${pass}&doc=${name}`);
  const { document } = page.window;
  await until(() => document.querySelector(".title h1 button"), "the bar");
  /** The page inside the frame, as it is now: an app gets a new one when its code changes. */
  const frame = () => [...page.frames].find(([el, child]) => el.isConnected && child?.window.document.body.childElementCount)?.[1].window;
  const $ = (selector) => frame()?.document.querySelector(selector);
  const fire = (el, type) => el.dispatchEvent(new (el.ownerDocument.defaultView.FocusEvent)(type, { bubbles: true }));
  return {
    browser, document, frame, $,
    content: () => artifacts.content(name),
    button: (label) => buttonsOf(document).find((b) => nameOf(b) === label),
    async type(selector, text) { const el = await until(() => $(selector), selector); fire(el, "focusin"); el.textContent = text; fire(el, "focusout"); },
  };
}
const fine = ({ browser }) => { assert.deepEqual(browser.errors, []); browser.close(); };

describe("without an agent", () => {
  it("a spreadsheet is typed into, with a formula, and named", async () => {
    const p = await begun("sheet-by-hand", "sheet");
    await p.type("[data-edit=A]", "Item");
    await until(() => p.$("th[data-id=A]"));
    await p.type("[data-edit=B1]", "4");
    await p.type("[data-edit=B2]", "5");
    await p.type("[data-edit=B3]", "=SUM(B1:B2)");
    await until(() => p.$("td[data-id=B3]")?.textContent === "9", "the sum");
    assert.ok(p.$("[data-edit=C4]").isContentEditable || p.$("[data-edit=C4]").contentEditable === "plaintext-only");
    p.document.querySelector(".title h1 button").click();
    const field = p.document.querySelector(".title input");
    field.value = "Saturday";
    field.dispatchEvent(new p.document.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await until(() => p.document.querySelector(".title h1").textContent === "Saturday");
    await until(() => /Saturday/.test(p.document.querySelector("#list").textContent), "the list");
    assert.equal((await p.content()).title, "Saturday");
    fine(p);
  });

  it("a diagram gets shapes, names and arrows", async () => {
    const p = await begun("diagram-by-hand", "diagram");
    const ids = () => [...p.frame()?.document.querySelectorAll(".shape") ?? []].map((el) => el.dataset.id);
    (await until(() => p.$(".begin button"))).click();
    await until(() => ids().length === 1, "the first shape");
    await p.type(".shape span", "Order");
    await until(() => p.$(".shape .next[aria-label*=Order]"));
    p.$(".shape .next").click();
    await until(() => ids().length === 2, "the second shape");
    await p.type(`.shape[data-id="${ids()[1]}"] span`, "Pay");
    await until(() => /Pay/.test(p.$(`.shape[data-id="${ids()[1]}"] .next`).getAttribute("aria-label")));
    [...p.frame().document.querySelectorAll(".tools button")].find((b) => b.textContent === "Add a shape").click();
    await until(() => ids().length === 3, "the third shape");
    const [, pay, third] = ids();
    p.$(".join").click();
    for (const id of [pay, third]) p.$(`.shape[data-id="${id}"] span`).click();
    await until(() => p.frame().document.querySelectorAll(".label").length === 2, "the second arrow");
    const { markup } = await p.content();
    assert.match(markup, new RegExp(`<arrow [^>]*from="${pay}" to="${third}"`));
    assert.match(markup, />Order<[\s\S]*>Pay</);
    fine(p);
  });

  it("an app begins with a list that works, in the frame that lets nothing out", async () => {
    const p = await begun("app-by-hand", "app");
    (await until(() => p.button("Start with a list"))).click();
    const field = await until(() => p.$("input[name=what]"), "the list's field");
    const add = (text) => { field.value = text; field.form.dispatchEvent(new (p.frame().Event)("submit", { bubbles: true, cancelable: true })); };
    assert.equal(p.$("#none").hidden, false);
    add(`<img src=x onerror="alert(1)">`);
    await until(() => p.$("li"), "the first thing");
    assert.equal(p.$("li img"), null);
    assert.equal(p.$("#none").hidden, true);
    add("  ");
    add("Bread");
    await until(() => p.frame().document.querySelectorAll("li").length === 2);
    const box = p.$("li:last-child input");
    box.checked = true; box.dispatchEvent(new (p.frame().Event)("change", { bubbles: true }));
    await until(() => p.$("li.done span")?.textContent === "Bread", "the tick");
    p.$("li button").click();
    await until(() => p.frame().document.querySelectorAll("li").length === 1);
    assert.deepEqual((await p.content()).data.things.map(({ what, done }) => [what, done]), [["Bread", true]]);
    fine(p);
  });
});
