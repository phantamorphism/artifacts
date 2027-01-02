// A new document of each kind, begun by a person in the viewer, without an agent: the real server, the real page, and frames with
// what it really sends. There is no layout here, so how it looks is for a real browser.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Artifacts } from "../../dist/client.js";
import { secret } from "../../scripts/dev.mjs";
import { Browser, until } from "./browser.mjs";
import { buttonsOf, keyboard, nameOf } from "../page.mjs";
import { start } from "./server.mjs";

let server, artifacts;
before(async () => {
  server = await start(fileURLToPath(new URL("../../", import.meta.url)), 8785, "/view", ["--var", "ARTIFACTS_CHAT:off"]);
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
    async type(selector, text) { const el = await until(() => $(selector), selector); frame().document.activeElement.blur(); fire(el, "focusin"); el.textContent = text; fire(el, "focusout"); },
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

  it("a column is filled in with the keyboard alone, past the last row that was there", async () => {
    const p = await begun("column-by-hand", "sheet");
    await until(() => p.$("[data-edit=A1]"));
    const keys = keyboard(p.frame());
    keys.click(p.$("[data-edit=A1]"));
    for (let n = 1; n <= 14; n++) {
      keys.type(`${n}\n`);
      await until(() => p.$(`td[data-id=A${n}]`), `A${n}`);
      assert.equal(keys.at.dataset.edit, `A${n + 1}`);
    }
    keys.type("=SUM(A1:A14)"); keys.at.blur();
    await until(() => p.$("td[data-id=A15]")?.textContent === "105", "the sum");
    fine(p);
  });

  it("slides begin with a title to type, with nothing to delete", async () => {
    const p = await begun("slides-by-hand", "slides");
    const keys = keyboard((await until(() => p.$("h1"), "the first slide")).ownerDocument.defaultView);
    keys.click(p.$("h1"), 3); keys.type("Spring menu"); keys.at.blur();
    await until(async () => /<h1 id="\w+">Spring menu<\/h1>/.test((await p.content()).markup), "the title");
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

  it("a page is written with the keyboard alone, one paragraph after the other, while an agent writes in it too", async () => {
    const p = await begun("page-by-hand", "html"), texts = async () => [...(await p.content()).markup.matchAll(/<(h1|p|li) id="\w+">(.*?)<\/\1>/g)].map(([, kind, text]) => `${kind}: ${text}`);
    await until(() => p.$("h1"), "the heading");
    assert.equal(p.$("h1").textContent, "Untitled"); // nobody has to delete that first
    const keys = keyboard(p.frame());
    keys.click(p.$("h1"));
    keys.type("Saturday\nWe open at eight.\nBread first, then tarts.");
    await until(async () => (await texts()).length === 3 && /tarts/.test((await texts())[2]), "what was typed");
    assert.deepEqual(await texts(), ["h1: Saturday", "p: We open at eight.", "p: Bread first, then tarts."]);
    assert.equal((await p.content()).title, "Saturday");

    // In the middle of a paragraph that an agent changes while somebody is in it.
    const claude = artifacts.as({ agent: "claude", for: { id: "mia", name: "Mia" } }, { max: "edit" });
    await claude.call("artifact_read", { artifact: "page-by-hand" });
    const last = [...p.frame().document.querySelectorAll("p")].at(-1);
    keys.click(last, last.textContent.indexOf("then"));
    keys.type("and ");
    assert.equal((await claude.call("artifact_edit", { artifact: "page-by-hand", edits: [{ old_string: "Bread first", new_string: "Rye bread first" }] })).ok, true);
    keys.type("\nAfter that, ");
    await until(async () => (await texts()).at(-1) === "p: After that, then tarts.", "the second half");
    assert.deepEqual(await texts(), ["h1: Saturday", "p: We open at eight.", "p: Rye bread first, and", "p: After that, then tarts."]);
    await until(() => [...p.frame().document.querySelectorAll("article > *")].map((el) => el.textContent).join("|") === "Saturday|We open at eight.|Rye bread first, and|After that, then tarts.", "the page to say the same");
    assert.equal(keys.at.textContent, "After that, then tarts."); // and the keyboard is still there

    // An Enter too many goes with Backspace, and Escape ends typing.
    keys.click(keys.at); keys.press("Enter"); keys.press("Backspace"); keys.type(" Done.");
    keys.press("Enter"); keys.press("Backspace"); keys.press("Escape");
    assert.equal(keys.at, null);
    await until(async () => (await texts()).length === 4 && /Done/.test((await texts())[3]), "no empty one left");
    fine(p);
  });
});
