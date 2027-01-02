// What was deleted and can be brought back: documents, and drafts of documents that are there. The server says what that is
// for whoever asks, and has the last word when something is brought back.
import { ask as dialog, h, icon } from "@phantamorphism/palette";
import { arrange } from "./arrange.js";

const DAY = 864e5;
const addressOf = (g) => (g.draft === null ? g.name : `${g.name}@${g.draft}`);
/** With so many a field to look through them is worth its place. */
const MANY = 8;

/** The list on show, if there is one: it hears when there is more or less to bring back. */
let now = null;
export const deletedNews = () => now?.load();

/**
 * Opens it. ask(words, after): a page of what there is, { items, more }, or null without an answer. bringBack(address): { ok, code, text }.
 * open(address) shows one. has(folder): whether that folder is in the list. about(item): { kind, icon } of its type.
 * shut: the button that closes it.
 */
export async function showDeleted({ ask, bringBack, open, has, about, spaced, ago, when, toast, shut }) {
  /** Address to the row, for everything on show. One that was brought back here stays, and then leads there. */
  const rows = new Map();
  let words = "", more = false, known = null, turn = 0, timer = 0;

  const place = (item) => (item.folder ? `in ${spaced(item.folder)}` : "");
  const left = (item) => { const days = Math.round((item.until - Date.now()) / DAY); return item.until - Date.now() < DAY ? "Less than a day left" : `${days} day${days === 1 ? "" : "s"} left`; };
  const list = h("ul", { class: "ui-list" }), says = h("p", { class: "none", role: "status" }), said = h("p", { class: "ui-unseen", role: "status" });
  const field = h("input", { class: "ui-input", type: "search", placeholder: "Search what was deleted", "aria-label": "Search what was deleted", autocomplete: "off", spellcheck: "false", hidden: true,
    oninput: () => { clearTimeout(timer); timer = setTimeout(() => { words = field.value.trim(); load(0); }, 120); } });
  const further = h("button", { type: "button", class: "ui-button ui-plain", hidden: true, onclick: () => load(rows.size + 1) }, "Show more");

  function row(item) {
    const address = addressOf(item), name = item.draft ?? (item.title || item.name), { kind, drawing } = about(item);
    const lost = item.draft === null && item.folder && !has(item.folder); // somebody moved or deleted all that was in it
    const where = h("span", {}, item.draft === null ? [kind, place(item)].filter(Boolean).join(" ") : `Draft of “${item.title || item.name}”`, lost && ", a folder that comes back with it");
    const time = h("span", { title: `${when(item.deleted)}. It can be brought back until ${when(item.until)}.` }, `Deleted${item.by ? ` by ${item.by}` : ""} ${ago(item.deleted, true)}. `, h("span", { class: item.until - Date.now() < 3 * DAY ? "soon" : null }, left(item)));
    const button = h("button", { type: "button", class: "ui-button", "aria-label": `Bring back “${name}”`, onclick: () => press() }, "Bring back");
    const mine = { item, state: "gone", el: h("li", { class: "one" }, icon(drawing), h("div", { class: "what" }, h("b", {}, name), where, time), button) };
    async function press() {
      if (mine.state === "busy") return;
      if (mine.state === "back") { box.close(); open(address); return; }
      mine.state = "busy";
      button.setAttribute("aria-busy", "true");
      const done = await bringBack(address);
      button.removeAttribute("aria-busy");
      // Somebody else can have been quicker. Then it is there as well.
      if (!done.ok && done.code !== "no_change") { mine.state = "gone"; toast(done.text, true); load(); return; }
      mine.state = "back";
      const there = item.draft !== null ? `Back, as a draft of “${item.title || item.name}”` : item.folder ? `Back in ${spaced(item.folder)}` : "Back in the list";
      where.textContent = there;
      time.remove();
      mine.el.classList.add("back");
      button.textContent = "Open";
      button.setAttribute("aria-label", `Open “${name}”`);
      said.textContent = `“${name}”: ${there}.`;
    }
    return mine;
  }

  /** Asks for as many as are on show, or for more. What is on show stays until the answer is there. */
  async function load(least = rows.size) {
    const mine = ++turn, items = [];
    let page = null, last;
    do {
      page = await ask(words, last);
      if (mine !== turn || !page) break;
      items.push(...page.items);
      last = page.items.length ? [page.items.at(-1).deleted, `${page.items.at(-1).name}@${page.items.at(-1).draft ?? ""}`] : undefined;
    } while (page.more && last && items.length < least);
    if (mine !== turn) return; // something else was asked meanwhile
    if (!page) { if (!rows.size) says.textContent = "Not connected. Try again in a moment."; return; }
    more = page.more;
    const fresh = new Map(items.map((item) => [addressOf(item), item]));
    for (const [address, { item, state }] of [...rows]) if (state === "gone" ? !fresh.has(address) : state === "back" && words !== known) rows.delete(address);
    for (const [address, item] of fresh) {
      const had = rows.get(address);
      // The same one keeps its row, and with it whoever has the keyboard there. Brought back and then deleted again, it is another.
      if (!had || (had.state !== "busy" && JSON.stringify(had.item) !== JSON.stringify(item))) rows.set(address, row(item));
    }
    known = words;
    draw();
  }
  function draw() {
    const all = [...rows.values()].sort((a, b) => b.item.deleted - a.item.deleted || (addressOf(a.item) < addressOf(b.item) ? -1 : 1));
    const at = list.parentNode.contains(document.activeElement) ? document.activeElement : null, next = list.childElementCount;
    arrange(list, all.map((r) => r.el));
    if (all.length > MANY || more) field.hidden = false;
    further.hidden = !more;
    // Whoever had the keyboard on something that is gone now isn't left without a place.
    if (at === further && further.hidden) list.children[next]?.querySelector("button").focus(); else if (at && !at.isConnected) shut.focus();
    says.textContent = all.length ? "" : words ? "Nothing matches." : "Nothing to bring back.";
  }

  says.textContent = "Loading…";
  shut.setAttribute("autofocus", ""); // not the first row: Enter, still held down, would bring that back
  const closed = dialog({ title: "Deleted", className: "deleted", yes: null, no: null,
    body: h("div", { class: "all" }, shut, h("p", {}, "Kept for 30 days: documents you manage and drafts you made."), field, h("div", { class: "rows" }, says, list, further), said) });
  const box = list.closest("dialog");
  shut.addEventListener("click", () => box.close());
  box.addEventListener("click", (e) => { if (e.target === box) box.close(); });
  box.addEventListener("submit", (e) => { e.preventDefault(); e.stopPropagation(); }, true); // Enter in the field
  now = { load: () => load() };
  load();
  await closed;
  clearTimeout(timer);
  turn++;
  now = null;
}
