// What jsdom lacks and Palette uses: popovers, dialogs, sheets for shadow roots and sizes. Nothing is drawn here, so each is
// only as much as lets the parts of the page work. Whether they look right is for a real browser.
export function complete(window, width = 1280) {
  const { Element, HTMLElement, Document, ShadowRoot, CSSStyleSheet, Event } = window;
  window.ResizeObserver = class { constructor(fn) { this.fn = fn; } observe() { setTimeout(() => { if (!this.over && window.document) this.fn([{ contentRect: { width, height: 800 } }]); }); } disconnect() { this.over = true; } };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.localName === "ui-shell" ? window.innerWidth : 0; } });
  // Only how wide the page is. Colors and motion are as a browser has them that says nothing of them.
  window.matchMedia = (query) => Object.defineProperty(new window.EventTarget(), "matches", { get() { const max = /max-width: ([\d.]+)px/.exec(query); return !!max && window.innerWidth <= +max[1]; } });
  window.innerWidth = width;
  CSSStyleSheet.prototype.replaceSync ??= () => {};
  if (!("contentEditable" in HTMLElement.prototype)) Object.defineProperty(HTMLElement.prototype, "contentEditable", { configurable: true, get() { return this.getAttribute("contenteditable") ?? "inherit"; }, set(value) { this.setAttribute("contenteditable", value); } });
  if (!("adoptedStyleSheets" in ShadowRoot.prototype)) Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", { get: () => [], set() {} });

  const shown = new WeakSet(), { matches } = Element.prototype, { querySelectorAll } = Document.prototype;
  const toggles = (el, on) => { for (const type of ["beforetoggle", "toggle"]) { if (type === "toggle") { if (on) shown.add(el); else shown.delete(el); el.style.display = on ? "block" : ""; } /* jsdom hides every popover */ el.dispatchEvent(Object.assign(new Event(type), { newState: on ? "open" : "closed" })); } };
  HTMLElement.prototype.showPopover ??= function () { toggles(this, true); };
  HTMLElement.prototype.hidePopover ??= function () { toggles(this, false); };
  Element.prototype.matches = function (selector) { return selector === ":popover-open" ? shown.has(this) : matches.call(this, selector); };
  Document.prototype.querySelectorAll = function (selector) { return querySelectorAll.call(this, selector === "dialog:modal" ? "dialog[open]" : selector); };
  Object.assign(window.HTMLDialogElement.prototype, { showModal() { this.setAttribute("open", ""); }, close() { if (!this.open) return; this.removeAttribute("open"); this.dispatchEvent(new Event("close")); } });
}
/** The buttons of the page, those that Palette's own parts bring too. */
export const buttonsOf = (root) => [...root.querySelectorAll("*")].flatMap((el) => [...(el.localName === "button" ? [el] : []), ...(el.shadowRoot ? buttonsOf(el.shadowRoot) : [])]);
/** What a button is called: its words, or its label when it has only a drawing. */
export const nameOf = (button) => button.textContent || button.getAttribute("aria-label");
/** Writes into a field and sends it, as Enter does. */
export function tellIn(field, text) {
  const write = field.closest("ui-composer");
  if (write) { write.value = text; write.send(); return; }
  field.value = text;
  field.closest("form").dispatchEvent(new field.ownerDocument.defaultView.Event("submit", { bubbles: true, cancelable: true }));
}
/** Types into the list that everything is found in, and takes the row that begins so. */
export async function pickIn(document, words, name) {
  const field = document.querySelector("dialog.ui-find input"), rows = () => [...document.querySelectorAll("dialog.ui-find [role=option]")].find((o) => o.textContent.startsWith(name));
  field.value = words;
  field.dispatchEvent(new document.defaultView.Event("input", { bubbles: true }));
  for (let i = 0; i < 100 && !rows(); i++) await new Promise((r) => setTimeout(r, 20));
  rows().click();
}
/**
 * A keyboard for what is only editable, which jsdom has none for. It moves the keyboard and the cursor, and does what a browser does
 * with a key that nobody took: a letter goes in at the cursor, and Enter puts in a block of the browser's own.
 */
export function keyboard(window) {
  const { document, HTMLElement } = window;
  const { focus } = HTMLElement.prototype, editing = () => document.activeElement?.closest("[contenteditable]") ?? null;
  const fire = (el, type, more = {}, Kind = window.Event) => { const e = new Kind(type, { bubbles: true, cancelable: true, ...more }); el.dispatchEvent(e); return !e.defaultPrevented; };
  const before = (el, inputType, data = null) => fire(el, "beforeinput", { inputType, data }, window.InputEvent);
  HTMLElement.prototype.focus = function () { if (this.hasAttribute("contenteditable")) this.tabIndex = -1; focus.call(this); };
  window.Element.prototype.scrollIntoView = () => {};
  const keys = {
    get at() { return editing(); },
    /** A click into a text, behind so many letters of it. Left out: at its end. */
    click(el, offset = el.textContent.length) {
      el.focus();
      const walk = document.createTreeWalker(el, 4);
      let node = walk.nextNode();
      while (node && offset > node.data.length) { offset -= node.data.length; node = walk.nextNode(); }
      window.getSelection().collapse(node ?? el, node ? offset : 0);
    },
    press(key) {
      const on = editing();
      if (!on) throw new Error(`nobody has the keyboard for "${key}"`);
      if (!fire(on, "keydown", { key }, window.KeyboardEvent) || editing() !== on) return;
      const spot = window.getSelection().getRangeAt(0);
      if (key === "Enter") { if (before(on, "insertParagraph")) { const block = document.createElement("div"); spot.insertNode(block); window.getSelection().collapse(block, 0); fire(on, "input"); } } else if (key === "Backspace") {
        const { startContainer: node, startOffset: n } = spot;
        if (node.nodeType === 3 && n && before(on, "deleteContentBackward")) { node.deleteData(n - 1, 1); window.getSelection().collapse(node, n - 1); fire(on, "input"); }
      } else if (key.length === 1 && before(on, "insertText", key)) {
        if (spot.startContainer.nodeType !== 3) { const text = document.createTextNode(""); spot.insertNode(text); window.getSelection().collapse(text, 0); }
        const { anchorNode: node, anchorOffset: n } = window.getSelection();
        node.insertData(n, key);
        window.getSelection().collapse(node, n + 1);
        fire(on, "input");
      }
    },
    type(text) { for (const key of text) keys.press(key === "\n" ? "Enter" : key); },
  };
  return keys;
}

const turn = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** Lets so much time pass, and then what was due meanwhile: on a busy machine that comes late, and some of it only leads to the next. */
export const tick = async (ms = 0) => { await turn(ms); if (ms) for (let i = 0; i < 5; i++) await turn(1); };
/** Waits until this holds, for what has no moment of its own, such as a message that comes up. */
export const soon = async (holds) => { for (const end = Date.now() + 5000; ;) { try { return holds(); } catch (e) { if (Date.now() > end) throw e; await turn(5); } } };
