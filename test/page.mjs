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
