// Runs inside the sandboxed frame. It shows what the viewer hands it and passes on what the reader does.
// It holds no secrets and has no powers: a hostile document could replace it and gain nothing.
{
  const scripts = document.documentElement.dataset.scripts === "true";
  const tell = (message) => parent.postMessage(message, "*");
  let reported = false;
  const report = (text) => { reported = true; tell({ artifact: "problem", text: String(text).slice(0, 300) }); };
  addEventListener("error", (e) => report(`${e.message}${e.lineno ? ` (line ${e.lineno})` : ""}`));
  addEventListener("unhandledrejection", (e) => report(e.reason?.message ?? e.reason));
  addEventListener("securitypolicyviolation", (e) => report(`Blocked: this document may not use ${e.blockedURI || e.violatedDirective} (${e.effectiveDirective}).`));
  const themed = ({ theme }) => { document.documentElement.style.colorScheme = theme ?? ""; };
  /** The letters come as bytes from the viewer, because this page may fetch nothing. Until then the system's own stand in. */
  const letters = (fonts) => {
    if (typeof FontFace !== "function") return;
    // A type can bring letters of its own. Under the same name, those are the ones it wants.
    const own = new Set([...document.fonts].map((face) => face.family.replace(/["']/g, "")));
    for (const [name, weight, bytes] of fonts) if (!own.has(name)) { const face = new FontFace(name, bytes, { weight }); document.fonts.add(face); face.load().catch(() => {}); }
  };
  /** What the viewer lays over the foot of this page is left free at its end. And where its bar has the title, a type needn't say it again. */
  const roomy = ({ room, titled }) => {
    const { style } = document.documentElement;
    document.documentElement.toggleAttribute("data-titled", titled === true);
    if (!Number.isFinite(room) || document.documentElement.classList.contains("presenting")) return;
    style.setProperty("--room", `${room}px`);
    // The body has it as its padding. Where a type has set that to something else, it comes under the body.
    const left = room - (Number.parseFloat(getComputedStyle(document.body).paddingBottom) || 0);
    style.paddingBottom = left > 0 ? `${left}px` : "";
  };
  /** Tells how far it is scrolled, as far as the bars around it have to know. */
  const scrolls = () => {
    let was = "", last = 0, down = false;
    const look = () => {
      const y = scrollY, end = y + innerHeight > document.documentElement.scrollHeight - 60, title = document.querySelector("h1");
      if (Math.abs(y - last) > 6 || end) { down = y > last && y > 60 && !end; last = y; }
      const now = { moved: y > 2, titled: !!title?.offsetHeight && title.getBoundingClientRect().bottom > 8, down }, key = JSON.stringify(now);
      if (key !== was) { was = key; tell({ artifact: "scrolled", ...now }); }
    };
    addEventListener("scroll", look, { passive: true });
    return look;
  };
  /** The address of a stored picture, for one that is named in the data as image:... */
  let pictures = { base: "", key: "" };
  const image = (ref) => { const id = /^image:([0-9a-f]{20})$/.exec(ref ?? "")?.[1]; return id ? `${pictures.base}${id}?k=${pictures.key}` : ""; };
  /** How tall the document is, for a page that wants a frame without its own scroll bar. */
  const measure = () => {
    let last = 0;
    new ResizeObserver(() => { const height = Math.ceil(document.body.getBoundingClientRect().height); if (Math.abs(height - last) > 1) tell({ artifact: "size", height: last = height }); }).observe(document.body);
  };

  // ---- For documents with their own scripts ----
  if (scripts) {
    const listeners = [];
    let running = false;
    const waiting = new Map();
    let n = 0;
    const call = (fn) => { try { fn(artifact.data); } catch (e) { report(e.message); console.error(e); } };
    const run = (command, input = {}) => new Promise((resolve) => { waiting.set(++n, resolve); tell({ artifact: "command", n, command, input }); });
    const artifact = {
      data: {},
      user: "",
      /** Calls fn with the data now and after every change, whoever made it. Not before all scripts have run, so it may use what a later one defines. */
      onChange(fn) { listeners.push(fn); if (running) call(fn); },
      image,
      /** Runs one of the type's commands, if the type allows that from in here. Resolves with { ok, text }. */
      run,
      put: (collection, fields, id) => artifact.change({ put: [{ collection, fields, ...(id && { id }) }] }),
      add: (id, field, by = 1) => artifact.change({ add: [{ id, field, by }] }),
      remove: (id) => artifact.change({ remove: [id] }),
      /** The command of an app. The three above are short for it. */
      change: (change) => run("data", change),
    };
    window.artifact = artifact;
    /** Puts the document in and runs its scripts, in order, as if it had arrived this way. */
    const begin = (m) => {
      Object.assign(artifact, { data: m.data, user: m.user });
      pictures = m.pictures;
      themed(m); roomy(m);
      document.body.innerHTML = m.view;
      for (const old of document.body.querySelectorAll("script")) { // the ones that innerHTML makes never run
        const script = document.createElement("script");
        for (const { name, value } of old.attributes) script.setAttribute(name, value);
        script.textContent = old.textContent;
        old.replaceWith(script);
      }
      running = true;
      document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
      dispatchEvent(new Event("load"));
      listeners.forEach(call);
      measure();
      scrolls()();
    };
    addEventListener("message", ({ data: m, source }) => {
      if (source !== parent || !m) return;
      if (m.artifact === "show" && !running) begin(m);
      if (m.artifact === "theme") themed(m);
      if (m.artifact === "fonts") letters(m.fonts);
      if (m.artifact === "data" && m.pictures) pictures = m.pictures;
      if (m.artifact === "data") { artifact.data = m.data; listeners.forEach(call); }
      if (m.artifact === "done") { waiting.get(m.n)?.({ ok: m.ok, text: m.text }); waiting.delete(m.n); }
    });
  } else {
    // ---- For documents the server renders ----
    let editing = null; // { el, base, sent, shown, standIn }. base: the text as last saved. standIn: words that are there until somebody types their own
    let latest = null;
    let timer = 0;
    let editable = false;
    let enter = {}; // what Enter begins, by the kind of element one types in
    let picking = null; // { el, ways, got }: the button, what it still needs to know, and what it has been told

    const rich = (el) => !("plain" in el.dataset);
    const KEEP = new Set(["STRONG", "EM", "B", "I", "U", "S", "CODE", "SPAN", "SUB", "SUP", "SMALL", "MARK", "A"]);
    const quote = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00a0/g, " ");
    /** What the element says, in the document's own markup, without what browsers add while typing. */
    const markup = (node) => [...node.childNodes].map((c) => {
      if (c.nodeType === Node.TEXT_NODE) return quote(c.data);
      if (c.nodeType !== Node.ELEMENT_NODE) return "";
      if (c.tagName === "BR") return c === node.lastChild ? "" : "<br>";
      const inner = markup(c);
      if (!KEEP.has(c.tagName)) return inner;
      const tag = c.tagName.toLowerCase();
      const attrs = ["class", "href", "title"].filter((a) => c.hasAttribute(a)).map((a) => ` ${a}="${quote(c.getAttribute(a)).replace(/"/g, "&quot;")}"`).join("");
      return `<${tag}${attrs}>${inner}</${tag}>`;
    }).join("");
    const valueOf = (el) => (rich(el) ? markup(el) : el.textContent);

    /** On its way to the server, by element. Only when it is there does it count as saved, and what was typed since goes after it. */
    const saving = new Map();
    const save = (id, value, base, by) => {
      const going = saving.get(id);
      if (going) { going.next = value; return; }
      if (value === base) return;
      saving.set(id, { base, value, by });
      tell({ artifact: "edit", id, value, base });
    };
    const saved = ({ id, ok }) => {
      const it = saving.get(id);
      if (!it) return;
      if (starting.has(id) && !ok) return rejoin(id);
      starting.delete(id);
      saving.delete(id);
      const base = ok ? it.value : it.base; // refused: the next try has these words in it as well
      if (editing && editing === it.by) editing.base = base;
      if (it.next !== undefined) save(id, it.next, base, it.by);
    };
    const send = () => {
      clearTimeout(timer);
      if (!editing) return;
      const value = valueOf(editing.el) || (editing.standIn ?? "");
      if (value !== editing.base) editing.sent = true;
      save(editing.el.dataset.edit, value, editing.base, editing);
    };
    /** Nobody is there any more. Where nothing was typed, the words that stand in come back. Where something was, they are over. */
    const settle = ({ el, shown, standIn }) => { if (!el.textContent) el.innerHTML = shown; else if (el.textContent !== standIn) delete el.dataset.standIn; };
    const stop = () => {
      const was = editing, { el, shown, sent, standIn } = was;
      editing = null;
      if (standIn !== null) settle(was); else if (!sent && shown !== null) el.innerHTML = shown;
      if (latest !== null) show(latest);
    };

    /**
     * Parts that Enter has begun and the server doesn't have yet, by ID: { el, from, base }. Nobody waits for it to type on. Until
     * it has them they are in no view, so they are kept in the page, see morph.
     */
    const starting = new Map();
    const LETTERS = "abcdefghjkmnpqrstuvwxyz234567892"; // as the server makes them
    /** Puts the keyboard there, at its start or its end. */
    const goTo = (el, end) => { el.focus(); getSelection().collapse(el, end ? el.childNodes.length : 0); el.scrollIntoView({ block: "nearest" }); };
    /** Ends typing here without saving, because what was typed goes another way. Says what the server has, or will have when it has read its post. */
    const leave = () => {
      clearTimeout(timer);
      const { el, base } = editing, going = saving.get(el.dataset.edit);
      if (going) delete going.next;
      editing = latest = null; // the next view has all of it
      return going ? going.value : base;
    };
    /** Enter in a text: what is behind the cursor becomes the next part, and that is where one types on. */
    const split = (el) => {
      const was = editing, kind = enter[el.localName], chosen = getSelection(), cursor = document.createRange();
      cursor.selectNodeContents(el);
      const front = cursor.cloneRange();
      if (chosen.rangeCount && el.contains(chosen.getRangeAt(0).commonAncestorContainer)) { const { startContainer, startOffset, endContainer, endOffset } = chosen.getRangeAt(0); cursor.setStart(startContainer, startOffset); cursor.setEnd(endContainer, endOffset); } else cursor.collapse(false);
      front.setEnd(cursor.startContainer, cursor.startOffset);
      if (kind !== el.localName && cursor.collapsed && el.textContent.trim() && !front.toString().trim()) return; // it would take the words out of a heading
      const base = leave(), id = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => LETTERS[b % 32]).join(""), next = document.createElement(kind);
      cursor.deleteContents();
      cursor.setEnd(el, el.childNodes.length);
      next.append(cursor.extractContents());
      for (const half of [el, next]) { half.normalize(); for (const x of [...half.querySelectorAll("*")].reverse()) if (KEEP.has(x.tagName) && !x.hasChildNodes()) x.remove(); }
      if (was.standIn !== null) settle(was);
      Object.assign(next.dataset, { id, edit: id });
      next.contentEditable = "true";
      el.after(next);
      const value = valueOf(el), rest = valueOf(next), going = saving.get(el.dataset.edit), it = { base: rest, value: rest, by: null };
      if (going) going.value = value;
      saving.set(id, it);
      starting.set(id, { el: next, from: el, base });
      tell({ artifact: "split", id: el.dataset.edit, value, rest, next: id, base });
      goTo(next);
      it.by = editing;
      redraw();
    };
    /** The server didn't take it. What is in it goes back to where it came from, and from there on its way again. */
    const rejoin = (id) => {
      const { el, from, base } = starting.get(id), it = saving.get(id), here = editing?.el === el;
      if (here) leave();
      starting.delete(id); saving.delete(id);
      for (const other of starting.values()) if (other.from === el) other.from = from;
      if (from.textContent && !it.base) from.append(" "); // the cursor was behind the last word
      from.append(...el.childNodes);
      el.remove();
      if (!from.isConnected) return;
      if (editing?.el === from) send(); else save(from.dataset.edit, valueOf(from), base, null);
      if (here) goTo(from, true);
    };
    /** Backspace in an empty part that Enter can begin: it goes, and one types on at the end of the one before. */
    const drop = (el) => {
      const before = el.previousElementSibling;
      if (el.textContent || !Object.values(enter).includes(el.localName) || !before?.matches("[data-edit]") || !rich(before)) return false;
      const base = leave(), id = el.dataset.edit;
      starting.delete(id);
      tell({ artifact: "drop", id, base });
      el.remove();
      goTo(before, true);
      redraw();
      return true;
    };

    /** In a table that is filled in: the same column, one row further down. */
    const below = (el) => {
      const cell = el.closest("td, th"), row = cell?.parentElement, rows = [...cell?.closest("table[data-grid]")?.rows ?? []];
      const next = rows[rows.indexOf(row) + 1]?.cells[cell.cellIndex];
      return next?.matches("[data-edit]") ? next : next?.querySelector("[data-edit]");
    };
    /** Puts the keyboard there. What it says is selected, so that typing takes its place. */
    const typeIn = (el) => { el.focus(); getSelection().selectAllChildren(el); };

    document.addEventListener("focusin", ({ target }) => {
      finish();
      const el = target.closest?.("[data-edit]");
      if (!el || editing || own.running) return;
      if (!el.isContentEditable && el.contentEditable !== "true" && el.contentEditable !== "plaintext-only") return;
      editing = { el, shown: null, sent: false, base: "", standIn: null };
      tell({ artifact: "at", id: el.dataset.edit });
      if ("source" in el.dataset && el.dataset.source !== el.textContent) { editing.shown = el.innerHTML; el.textContent = el.dataset.source; }
      if (el.dataset.standIn && el.textContent === el.dataset.standIn) { editing.standIn = el.textContent; editing.shown = el.innerHTML; el.textContent = ""; }
      editing.base = editing.standIn ?? valueOf(el);
    });
    document.addEventListener("focusout", () => { if (editing) { send(); stop(); } });
    document.addEventListener("input", () => { clearTimeout(timer); if (editing && rich(editing.el)) timer = setTimeout(send, 700); });
    document.addEventListener("keydown", (e) => {
      if (!editing) return;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && Object.hasOwn(enter, editing.el.localName)) { e.preventDefault(); return split(editing.el); }
      if (e.key === "Backspace" && !e.isComposing && drop(editing.el)) return e.preventDefault();
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); const next = below(editing.el); editing.el.blur(); if (next?.isConnected) typeIn(next); }
      if (e.key === "Escape") { const { el, base, shown, standIn } = editing; if (shown === null || (standIn !== null && base !== standIn)) { if (rich(el)) el.innerHTML = base; else el.textContent = base; } else el.innerHTML = shown; editing.base = valueOf(el); el.blur(); }
    });
    // Keyboards on a screen don't always say which key it was, only what it does.
    document.addEventListener("beforeinput", (e) => { if (editing && e.inputType === "insertParagraph" && Object.hasOwn(enter, editing.el.localName)) { e.preventDefault(); split(editing.el); } });
    document.addEventListener("paste", (e) => { if (!editing) return; e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text/plain").replace(/\s+/g, " ")); });

    /** Changes the page into the new one, keeping every element that is the same thing as before. */
    const morph = (from, to) => {
      if (editing && from === editing.el) return;
      for (const { name } of [...from.attributes]) if (!to.hasAttribute(name) && !["contenteditable", "data-changed", "data-number", "style"].includes(name)) from.removeAttribute(name);
      for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
      const old = [...from.childNodes];
      // What wasn't there yet stays the same element when it comes, so whoever is typing in it goes on.
      const keyOf = (c) => c?.dataset?.id ?? c?.dataset?.next;
      const byId = new Map(old.filter(keyOf).map((c) => [keyOf(c) + c.nodeName, c]));
      const used = new Set();
      const next = [...to.childNodes].map((c, i) => {
        const same = keyOf(c) ? byId.get(keyOf(c) + c.nodeName) : old[i]?.nodeName === c.nodeName && !keyOf(old[i]) ? old[i] : null;
        if (!same || used.has(same)) return c;
        used.add(same);
        if (same.nodeType === Node.ELEMENT_NODE) morph(same, c);
        else if (same.data !== c.data) same.data = c.data;
        return same;
      });
      for (const { el } of starting.values()) if (el.parentNode === from && !used.has(el)) next.splice(next.indexOf(el.previousElementSibling) + 1, 0, el);
      const stay = new Set(next), on = document.activeElement, still = next.findIndex((c) => c.contains(on));
      for (const c of old) if (!stay.has(c)) c.remove();
      // What holds the keyboard is never moved, not even to its own place, because a browser takes the keyboard away from what it moves.
      const put = (list, before) => { for (const c of list.reverse()) { if (c.parentNode !== from || c.nextSibling !== before) from.insertBefore(c, before); before = c; } };
      put(next.slice(still + 1), null);
      if (still >= 0) put(next.slice(0, still), next[still]);
    };
    const prepare = () => {
      document.documentElement.toggleAttribute("data-editable", editable);
      if (picking) pickOn(editable && [...document.querySelectorAll("[data-command-pick]")].find((el) => el.dataset.commandPick === picking.ways.join(" ")));
      for (const el of document.querySelectorAll("[data-command]")) el.disabled = !editable;
      if (editable) for (const el of document.querySelectorAll("[data-edit]:not([contenteditable])")) el.contentEditable = rich(el) ? "true" : "plaintext-only";
      else for (const el of document.querySelectorAll("[contenteditable]")) el.removeAttribute("contenteditable");
      // A column of numbers is easier to compare from the right.
      for (const table of document.querySelectorAll("[data-read] table")) {
        const rows = [...table.querySelectorAll("tr")], body = rows.filter((tr) => tr.querySelector("td"));
        const number = (i) => body.length > 1 && body.every((tr) => /^[−-]?[$€£]?\s?\d[\d.,\s]*%?( ?[a-z]+)?$/i.test(tr.children[i]?.textContent.trim() ?? ""));
        const which = [...rows[0]?.children ?? []].map((_, i) => number(i));
        for (const tr of rows) [...tr.children].forEach((cell, i) => cell.toggleAttribute("data-number", !!which[i]));
      }
      requestAnimationFrame(crowded);
    };
    /** Agents can't see the page. If a slide holds more than fits, this is how they hear of it. */
    let told = "";
    const crowded = () => {
      if (playing) return; // it looks again when that is over
      if (lit?.two) return; // what was there before takes room that the document itself doesn't
      const full = [...document.querySelectorAll("[data-fit]")].filter((el) => el.scrollHeight > el.clientHeight + 2).map((el) => el.dataset.id);
      const text = full.length ? `There is more on ${full.length === 1 ? "slide" : "slides"} ${full.slice(0, 10).join(", ")} than fits.` : "";
      if (text !== told) tell({ artifact: "crowded", text: told = text });
    };
    const show = (view) => {
      if (editing) { latest = view; }
      else latest = null;
      const page = new DOMParser().parseFromString(`<body>${view}</body>`, "text/html");
      morph(document.body, page.body);
      prepare();
    };
    const mark = (ids, color) => {
      const set = new Set(ids);
      for (const el of document.querySelectorAll("[data-id]")) {
        if (!set.has(el.dataset.id) || el === editing?.el || el.querySelector("[data-id]")) continue;
        delete el.dataset.changed;
        void el.offsetWidth; // so that the animation starts again
        el.style.setProperty("--who", color);
        el.dataset.changed = "";
        setTimeout(() => delete el.dataset.changed, 2600);
      }
    };

    // ---- What is drawn around the document, beside it and over it. It is no part of it, so it lies after the body. ----
    const make = (tag, props = {}, ...children) => { const el = document.createElement(tag); for (const [k, v] of Object.entries(props)) if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v); el.append(...children); return el; };
    const layer = make("div", { id: "around" }), sides = make("div"), outline = make("nav", { class: "outline", "aria-label": "In this document", hidden: "" });
    layer.append(sides, outline);
    document.documentElement.append(layer);
    const place = (el) => { const { top, height } = el.getBoundingClientRect(); return { top: top + scrollY, end: top + scrollY + height }; };
    /** The text that is read from top to bottom, if the type says that there is one. Only beside that is there room for any of this. */
    const text = () => document.querySelector("[data-read]");
    let around = { marks: [], asks: false, keys: "", points: null }, lit = null;
    /** Parts where somebody here has said what should change. What comes of it is said there, outside of this page, so no name lies over them as well. */
    let held = new Set();
    const isHeld = (id) => held.size > 0 && (held.has(id) || partsOf(id).some((el) => { for (let x = el; x; x = x.parentElement) if (held.has(x.dataset.id)) return true; return false; }));
    const hold = (ids) => { held = new Set(Array.isArray(ids) ? ids : []); };
    /** Beside each part, who changed it last, in their color. Changes that lie under each other share a line. */
    const drawSides = () => {
      const read = text(), by = new Map(read && at === null ? around.marks.flatMap((m) => m.ids.map((id) => [id, m])) : []), lines = [];
      let line = null;
      if (by.size) for (const el of read.querySelectorAll("[data-id]")) {
        const mark = by.get(el.dataset.id);
        if (!mark) { if (!el.querySelector("[data-id]") && !el.parentElement.closest("[data-id] [data-id]")) line = null; continue; }
        const { top, end } = place(el);
        if (line?.mark === mark) line.end = Math.max(line.end, end); else lines.push(line = { mark, top, end });
      }
      const left = read ? read.getBoundingClientRect().left - 20 : 0;
      sides.replaceChildren(...lines.filter(({ top, end }) => end - top > 4).map(({ mark, top, end }) => {
        const b = make("button", { type: "button", class: "by", "aria-label": `${mark.about}: ${mark.what}. Show this change`, ...(!mark.ids.some(isHeld) && { "data-about": mark.about }), onclick: () => tell({ artifact: "look", at: mark.at }) });
        for (const [k, v] of Object.entries({ top: `${top + 3}px`, height: `${Math.max(end - top - 6, 6)}px`, left: `${Math.max(left, 2)}px`, "--who": mark.color, "--fade": mark.fade })) b.style.setProperty(k, v);
        return b;
      }));
    };
    /** Where one is in a long text: a stroke for each heading, which open up into their words. */
    let heads = [];
    const drawOutline = () => {
      const read = text(), now = read && at === null ? [...read.querySelectorAll("h2")].filter((el) => el.textContent.trim() && !el.closest("[data-gone]")) : [];
      const fits = now.length > 2 && innerWidth >= 840 && document.documentElement.scrollHeight > innerHeight * 1.15;
      outline.hidden = !fits;
      if (!fits) { heads = []; outline.replaceChildren(); return; }
      if (heads.length !== now.length || heads.some(([el, b], i) => el !== now[i] || b.textContent !== el.textContent.trim())) {
        heads = now.map((el) => [el, make("button", { type: "button", "aria-label": el.textContent.trim(), onclick: () => scrollTo({ top: place(el).top - 28, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }) }, make("i"), make("span", {}, el.textContent.trim()))]);
        outline.replaceChildren(make("ol", {}, ...heads.map(([, b]) => make("li", {}, b))));
      }
      follow();
    };
    const follow = () => {
      if (!heads.length) return;
      const end = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
      let on = 0;
      heads.forEach(([el], i) => { if (el.getBoundingClientRect().top < 120) on = i; });
      if (end) on = heads.length - 1;
      heads.forEach(([, b], i) => { if (i === on) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current"); });
    };
    let redrawing = 0;
    /** What is wider than the page gets smaller, as far as it can still be read. */
    const shrink = () => { for (const el of document.querySelectorAll("[data-shrink]")) { el.style.zoom = ""; const room = el.parentElement.clientWidth, { offsetWidth } = el; if (offsetWidth > room) el.style.zoom = Math.max(0.5, room / offsetWidth); } };
    const redraw = () => { cancelAnimationFrame(redrawing); redrawing = requestAnimationFrame(() => { shrink(); drawSides(); drawOutline(); look(); moved(); }); };
    const look = scrolls();
    addEventListener("scroll", follow, { passive: true });
    addEventListener("resize", redraw);

    // ---- What is different from before, marked in the page. Only ever text and elements that a view has made, never markup from a text. ----
    /** What to take out of one text and put into the other, as [where in the new one, until where, what was there], or null when it is too much to go through. */
    const between = (before, now) => {
      const split = (t) => t.split(/(\s+)/).filter(Boolean), a = split(before), b = split(now);
      let start = 0, end = 0;
      while (start < a.length && start < b.length && a[start] === b[start]) start++;
      while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
      const A = a.slice(start, a.length - end), B = b.slice(start, b.length - end), n = A.length, m = B.length;
      if (n * m > 1e6) return null;
      const long = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) long[i][j] = A[i] === B[j] ? long[i + 1][j + 1] + 1 : Math.max(long[i + 1][j], long[i][j + 1]);
      const steps = [];
      let at = b.slice(0, start).join("").length, step = null, kept = "";
      for (let i = 0, j = 0; i < n || j < m;) {
        if (i < n && j < m && A[i] === B[j]) { kept += A[i]; at += A[i].length; i++; j++; continue; }
        // A space that stayed between two changes belongs to both, so that they read as one.
        if (step && /^\s*$/.test(kept)) step.was += kept; else steps.push(step = { from: at, to: at, was: "" });
        kept = "";
        if (j < m && (i === n || long[i][j + 1] >= long[i + 1][j])) at += B[j++].length; else step.was += A[i++];
        step.to = at;
      }
      return steps;
    };
    /** Marks the words that came, and puts in those that went. False when it isn't the words that are different. */
    const words = (el, before) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = [];
      for (let at = 0; walk.nextNode(); at += walk.currentNode.length) nodes.push({ node: walk.currentNode, at, end: at + walk.currentNode.length });
      const now = nodes.map(({ node }) => node.data).join(""), steps = now === before ? null : between(before, now);
      if (!steps) return false;
      for (const { from, to, was } of steps.reverse()) { // from the end, so that the places before stay right
        let first = null;
        const last = from + now.slice(from, to).trimEnd().length;
        for (const { node, at, end } of [...nodes].reverse()) {
          const [a, b] = [Math.max(from, at) - at, Math.min(last, end) - at];
          if (a >= b || !node.data.slice(a, b).trim()) continue;
          if (b < node.length) node.splitText(b);
          const piece = a ? node.splitText(a) : node;
          first = make("ins", { "data-new": "" });
          piece.replaceWith(first); first.append(piece);
        }
        if (!was.trim()) continue;
        // The space around it is nobody's change, so it isn't struck out.
        const gone = [/^\s/.test(was) && " ", make("del", { "data-old": "" }, was.trim()), !first && /\s$/.test(was) && " "].filter(Boolean);
        const here = first ? null : nodes.find(({ at, end }) => from >= at && from < end) ?? nodes.at(-1);
        if (first) first.before(...gone); else if (!here) el.append(...gone); else if (from === here.at) here.node.before(...gone); else if (from >= here.end) here.node.after(...gone); else here.node.splitText(from - here.at).before(...gone);
      }
      return true;
    };

    // ---- An agent's change, written out when it arrives. The document has it already: this only shows it once more, by the word. ----
    // While it plays, copies stand in the place of what is in the element, and nothing may ever be read from them. So the real ones
    // come back, untouched, before anybody can do anything with them: at any key, press, selection or message with a new document.
    let playing = null;
    const LONGEST = 1600, FADES = 1100, MOST = 4;
    const finish = () => {
      if (!playing) return;
      const { parts, pen, frame, timer } = playing;
      playing = null;
      cancelAnimationFrame(frame); clearTimeout(timer); pen.remove();
      for (const { el, real, height } of parts) { el.replaceChildren(...real); el.style.minHeight = height; delete el.dataset.written; }
      crowded(); redraw();
    };
    for (const what of ["pointerdown", "keydown", "beforeinput", "dragstart"]) addEventListener(what, finish, true);
    addEventListener("visibilitychange", finish, true);
    document.addEventListener("selectionchange", () => { if (playing && !getSelection().isCollapsed) finish(); });
    /** Where somebody is in the middle of something, or wants nothing to move, a change is just there. */
    const quiet = () => editing || own.running || at !== null || document.visibilityState === "hidden" || !getSelection().isCollapsed || matchMedia("(prefers-reduced-motion: reduce)").matches;
    /** The element of a part that holds written text, if there is nothing in it to press, because a press on a copy would be lost. */
    const written = (id) => {
      const el = partsOf(id).find((x) => !x.querySelector("[data-id]")), text = el?.matches("[data-edit]") ? el : el?.querySelector("[data-edit]");
      return text && rich(text) && !text.querySelector("a, button, input, select, textarea, [data-command]") ? text : null;
    };
    const textsOf = (ids) => new Map(ids.map((id) => [id, written(id)?.textContent ?? (partsOf(id).length ? null : "")]));
    /** Plays what has become of these texts, and says which parts that were. by: the agent's name, only ever text. */
    const play = (before, by, color) => {
      const seen = [...before].flatMap(([id, was]) => {
        const el = was === null ? null : written(id), box = el?.getBoundingClientRect();
        return el && el.textContent !== was && box.bottom > 0 && box.top < innerHeight && !placed(el) ? [{ id, el, was, tall: box.height }] : [];
      });
      if (!seen.length || seen.length > MOST) return [];
      const parts = [], pieces = [];
      for (const { id, el, was, tall } of seen) {
        const real = [...el.childNodes], height = el.style.minHeight;
        el.replaceChildren(...real.map((node) => node.cloneNode(true)));
        if (!words(el, was)) { el.replaceChildren(...real); continue; }
        el.style.minHeight = `${tall}px`; // so that what is under it stays where it is
        el.style.setProperty("--who", color);
        parts.push({ id, el, real, height });
        for (const piece of el.querySelectorAll("del[data-old], ins[data-new]")) pieces.push({ piece, comes: piece.tagName === "INS", all: piece.textContent.split(/(?<=\s)/) });
      }
      if (!parts.length) return [];
      const pen = make("span", { "data-pen": by, "aria-hidden": "true" }), total = pieces.reduce((n, { all }) => n + all.length, 0), time = Math.min(LONGEST, 300 + total * 50);
      /** How it looks after so many words: what goes has lost them from its end, what comes has them from its start. */
      const draw = (done) => {
        let left = done, here = null;
        for (const { piece, comes, all } of pieces) {
          const n = Math.max(0, Math.min(all.length, left)), text = (comes ? all.slice(0, n) : all.slice(0, all.length - n)).join("");
          if (piece.textContent !== text) piece.textContent = text;
          if (left >= 0) here = piece;
          left -= all.length;
        }
        if (here.nextSibling !== pen) here.after(pen);
        pen.toggleAttribute("data-late", pen.getBoundingClientRect().right > innerWidth - 90);
      };
      const start = performance.now(), mine = playing = { parts, pen, frame: 0, timer: 0 };
      const step = () => {
        if (playing !== mine) return;
        const part = Math.min(1, (performance.now() - start) / time);
        draw(Math.floor(total * part));
        if (part < 1) { mine.frame = requestAnimationFrame(step); return; }
        pen.remove();
        for (const { el } of parts) el.dataset.written = ""; // the new words fade
      };
      draw(0);
      step();
      mine.timer = setTimeout(finish, time + FADES); // also where no frames are drawn
      return parts.map(({ id }) => id);
    };
    const partsOf = (id, root = document) => [...root.querySelectorAll(`[data-id="${CSS.escape(id)}"]`)];
    const placed = (el) => ["absolute", "fixed"].includes(getComputedStyle(el).position);
    /** Puts back what is no longer there, struck out, after what it came after. It is only a picture of it: nobody can press, pick or type in it. */
    const ghosts = (old) => {
      const here = new Map();
      const now = (el) => here.get(el) ?? (el.dataset?.id ? partsOf(el.dataset.id).find((x) => x.nodeName === el.nodeName) : undefined);
      const beside = (el, way) => { for (let x = el[way]; x; x = x[way]) { const found = now(x); if (found) return found; } return null; };
      const columns = new Set(); // those that have gone, by their head
      const gone = [...old.querySelectorAll("[data-id]")].filter((el) => !partsOf(el.dataset.id).length);
      for (const el of gone.filter((el) => !gone.includes(el.parentElement.closest("[data-id]"))).slice(0, 300)) {
        const copy = document.importNode(el, true), before = beside(el, "previousElementSibling"), after = before ? null : beside(el, "nextElementSibling"), parent = el.parentElement.closest("[data-id]");
        for (const x of copy.querySelectorAll("[data-id]")) if (partsOf(x.dataset.id).length) x.remove(); // that has only moved
        for (const x of [copy, ...copy.querySelectorAll("*")]) { for (const { name } of [...x.attributes]) if (/^(id|contenteditable|tabindex|data-(id|edit|plain|source|slide|fit|read|command.*))$/.test(name)) x.removeAttribute(name); if ("disabled" in x) x.disabled = true; }
        copy.dataset.gone = "";
        if (before) before.after(copy); else if (after) after.before(copy); else if (parent && now(parent)) now(parent).append(copy); else continue;
        // Where everything has a place of its own, the old one can be anywhere by now.
        if (placed(copy)) { copy.remove(); continue; }
        here.set(el, copy);
        const row = copy.closest("table")?.querySelector("tr");
        if (row && copy.nodeName === "TR") [...copy.children].forEach((cell, i) => cell.toggleAttribute("data-number", !!row.children[i]?.hasAttribute("data-number")));
        if (row && copy.parentElement === row) columns.add(copy);
      }
      // A row that is new never had that column, and without a place for it the rest would stand under the wrong heads.
      for (const head of columns) {
        const row = head.parentElement, at = [...row.children].indexOf(head);
        for (const other of head.closest("table").querySelectorAll("tr")) if (other.children.length < row.children.length && !("gone" in (other.children[at]?.dataset ?? {}))) other.insertBefore(make("td", { "data-gone": "" }), other.children[at] ?? null);
      }
    };

    /**
     * What an earlier version's own change was, or what a draft would change. It stays marked for as long as that is on show.
     * With was, the view before that: down to the words. Without, the parts.
     */
    const light = (now, was) => {
      const before = lit?.key;
      lit = now ? { ...now, two: was !== undefined } : null;
      for (const el of document.querySelectorAll("[data-lit]")) delete el.dataset.lit;
      if (!lit) return;
      const old = was === undefined ? null : new DOMParser().parseFromString(`<body>${was}</body>`, "text/html").body;
      const all = lit.ids.flatMap((id) => partsOf(id)).filter((el) => !el.querySelector("[data-id]"));
      for (const el of all) {
        el.style.setProperty("--who", lit.colors?.[el.dataset.id] ?? lit.color);
        const then = old && partsOf(el.dataset.id, old).find((x) => !x.querySelector("[data-id]"));
        // Something with a place and a size of its own has no room for what was there.
        if (!old || placed(el) || !words(el, then?.textContent ?? "")) el.dataset.lit = "";
      }
      if (old) ghosts(old);
      const first = document.querySelector("[data-lit],[data-new],[data-old],[data-gone]");
      if (!first || before === lit.key) return;
      const { top, bottom } = first.getBoundingClientRect();
      if (lit.key !== "draft" || bottom < 0 || top > innerHeight) first.scrollIntoView({ block: "center" });
    };
    /** Whose change it is that has just come in, over the first part of it, while that lights up. */
    let flag = null;
    const sign = (ids, by, color) => {
      flag?.remove();
      const el = [...document.querySelectorAll("[data-changed]")].find((el) => ids.includes(el.dataset.id));
      if (!el || !by) return;
      const { left, top } = el.getBoundingClientRect();
      flag = make("span", { class: "flag", "aria-hidden": "true" }, by);
      for (const [k, v] of Object.entries({ left: `${left + scrollX - 2}px`, top: `${top + scrollY}px`, "--who": color })) flag.style.setProperty(k, v);
      layer.append(flag);
      const mine = flag;
      setTimeout(() => mine.remove(), 2600);
    };

    /** Over what is selected: a way to ask for something about it. What is selected the viewer knows already. */
    const over = make("button", { type: "button", class: "over", hidden: "", onpointerdown: (e) => e.preventDefault(), onclick: () => { over.hidden = true; tell({ artifact: "ask" }); } }, "Ask for a change");
    layer.append(over);
    let offering = 0;
    const offer = () => {
      clearTimeout(offering);
      offering = setTimeout(() => {
        const s = getSelection(), some = around.asks && at === null && s.rangeCount && !s.isCollapsed && s.toString().trim() && document.body.contains(s.anchorNode);
        over.hidden = !some;
        if (!some) return;
        const r = s.getRangeAt(0).getBoundingClientRect(), { width, height } = over.getBoundingClientRect(), below = r.top < 64 || matchMedia("(pointer: coarse)").matches;
        over.style.left = `${Math.max(12, Math.min(innerWidth - width - 12, r.left + r.width / 2 - width / 2)) + scrollX}px`;
        over.style.top = `${(below ? r.bottom + 10 : r.top - height - 8) + scrollY}px`;
      }, 180);
    };
    addEventListener("pointerup", offer);
    addEventListener("keyup", (e) => { if (e.shiftKey || e.key === "Shift") offer(); });
    document.addEventListener("selectionchange", () => { if (getSelection().isCollapsed) over.hidden = true; });

    // ---- Where the parts are, for whoever points at one to have it changed. All of that is drawn outside of here, see parts/in-place.js. ----
    const MOST_PARTS = 2000;
    const meet = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
    const some = (a) => a.right > a.left && a.bottom > a.top;
    /** Those on show and as much again on each side, so that the keyboard gets on and a long document stays quick. */
    const places = (beyond = 1) => {
      const found = new Map(), all = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, near = { left: -beyond * innerWidth, top: -beyond * innerHeight, right: (1 + beyond) * innerWidth, bottom: (1 + beyond) * innerHeight };
      const walk = (el, clip) => {
        for (const child of el.children) {
          const box = child.getBoundingClientRect(), id = child.dataset?.id ?? ("edit" in (child.dataset ?? {}) ? child.dataset.next : undefined);
          if (some(box) && !some(meet(box, near))) continue; // and so is everything in it
          // What has scrolled out of its own box can lie where something else is on show.
          const seen = clip ? meet(box, clip) : box, place = some(seen) ? seen : some(meet(box, all)) ? null : box;
          if (id !== undefined && some(box) && place) found.set(id, [id, place.left, place.top, place.right - place.left, place.bottom - place.top]);
          if (child.children.length) walk(child, (child.scrollWidth > child.clientWidth + 1 || child.scrollHeight > child.clientHeight + 1) && getComputedStyle(child).overflow !== "visible" ? meet(box, clip ?? box) : clip);
        }
      };
      if (at === null) walk(document.body, null);
      return found.size > MOST_PARTS && beyond ? places(0) : [...found.values()].slice(0, MOST_PARTS);
    };
    const pointable = () => around.points === "parts" && at === null;
    let moving = 0, passing = 0, inside = false;
    const moved = () => { if (!pointable()) return; cancelAnimationFrame(moving); moving = requestAnimationFrame(() => tell({ artifact: "moved" })); };
    /** The mouse in here is over the viewer's page too, which can't see it. Not while it picks two parts for an arrow. */
    addEventListener("pointermove", ({ clientX: x, clientY: y, buttons, pointerType }) => {
      if (!pointable() || picking || pointerType === "touch") return;
      cancelAnimationFrame(passing);
      passing = requestAnimationFrame(() => { inside = true; tell({ artifact: "mouse", x, y, buttons }); });
    }, { passive: true });
    const gone = () => { cancelAnimationFrame(passing); if (inside) { inside = false; tell({ artifact: "mouse" }); } };
    document.documentElement.addEventListener("pointerleave", gone);
    addEventListener("keydown", gone, true); // whoever writes isn't looking for it
    for (const what of ["scroll", "resize"]) addEventListener(what, moved, { passive: true, capture: true });
    /** Scrolls what is at this place, the innermost that can. */
    const scrollAt = ({ x, y, dx, dy }) => {
      if (![x, y, dx, dy].every(Number.isFinite)) return;
      for (let el = document.elementFromPoint(x, y) ?? document.documentElement; el; el = el.parentElement) {
        const { scrollLeft, scrollTop } = el;
        if (el !== document.documentElement && !/auto|scroll/.test(getComputedStyle(el).overflow)) continue;
        el.scrollBy(dx, dy);
        if (el.scrollLeft !== scrollLeft || el.scrollTop !== scrollTop) return;
      }
    };
    const bring = (id) => (partsOf(id).at(-1) ?? document.querySelector(`[data-next="${CSS.escape(id)}"]`))?.scrollIntoView({ block: "center", inline: "nearest" });

    /** The viewer's own keys, for whoever has the keyboard in here. Whoever types keeps theirs. */
    addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.altKey || e.isComposing || at !== null) return;
      const cmd = around.keys === "⌘" ? e.metaKey : e.ctrlKey, key = e.key.toLowerCase(), types = !!e.target.closest?.("input, textarea, select, [contenteditable]:focus");
      if (cmd ? e.shiftKey || !["j", "k", ...(around.points ? ["e"] : []), ...(types ? [] : ["z"])].includes(key) : types || e.metaKey || e.ctrlKey || !["[", "h", "p", "escape"].includes(key)) return;
      if (key !== "escape") e.preventDefault();
      const on = key === "e" && ((n) => (n?.nodeType === Node.ELEMENT_NODE ? n : n?.parentElement)?.closest("[data-id], [data-next]")?.dataset)(types ? e.target : getSelection().anchorNode);
      tell({ artifact: "key", key: e.key, cmd, ...(on && { id: on.id ?? on.next }) });
    });
    // ---- Commands that the type put into its view ----
    const doing = new Map(); // what to do when the answer comes, by number
    let count = 0;
    const command = (el, more = {}) => {
      if (!editable || own.running || !el.dataset.command) return;
      let input = {};
      try { input = JSON.parse(el.dataset.commandInput ?? "{}"); } catch { return report("A command in this document has an input that is not JSON."); }
      // What was typed is on its way, so the field is free for the next. It comes back if it was refused and nothing new is there.
      const typed = el.value;
      if ("commandValue" in el.dataset) el.value = "";
      const had = el.dataset.commandThen === "type" ? new Set([...document.querySelectorAll("[data-edit]")].map((x) => x.dataset.edit)) : null;
      doing.set(++count, (ok) => {
        if (!ok && "commandValue" in el.dataset && !el.value) el.value = typed;
        // The change is on show before the answer comes. Whoever has begun to type elsewhere isn't pulled away.
        const put = ok && had && !editing && [...document.querySelectorAll("[data-edit]")].find((x) => !had.has(x.dataset.edit));
        if (put) { typeIn(put); put.scrollIntoView({ block: "nearest", inline: "nearest" }); }
      });
      tell({ artifact: "command", n: count, command: el.dataset.command, input: { ...input, ...more } });
    };
    addEventListener("click", ({ target }) => { const el = target.closest?.("[data-command]"); if (el && at === null && !("commandValue" in el.dataset)) { if (el.dataset.commandPick) { if (!picking && editable) { picking = { ways: el.dataset.commandPick.split(" "), got: [] }; pickOn(el); } } else command(el); } });

    // ---- A command that needs to know which parts it is about: they are pressed one after the other ----
    /** Goes on with it, or ends it when there is no button for it any more. */
    const pickOn = (el) => {
      if (!el) { picking = null; for (const x of document.querySelectorAll("[data-picked]")) delete x.dataset.picked; }
      else picking.el = el;
      if (picking) document.documentElement.dataset.picking = String(picking.got.length); else delete document.documentElement.dataset.picking;
      for (const b of document.querySelectorAll("[data-command-pick]")) b.setAttribute("aria-pressed", String(b === el));
    };
    const pickThis = (target) => {
      const part = target.closest?.("[data-command-target]"), { el, ways, got } = picking, id = part?.dataset.id;
      if (!id || got.at(-1) === id) return;
      got.push(id);
      part.dataset.picked = "";
      if (got.length < ways.length) return pickOn(el);
      pickOn(null);
      const input = {};
      ways.forEach((way, i) => {
        const steps = way.split("."), last = steps.pop();
        let into = input;
        steps.forEach((step, n) => { into = into[step] ??= /^\d+$/.test(steps[n + 1] ?? last) ? [] : {}; });
        into[last] = got[i];
      });
      command(el, input);
    };
    // Ahead of everything else, so that a press on a text picks it and doesn't begin to edit it.
    addEventListener("pointerdown", (e) => { if (picking) e.preventDefault(); }, true);
    addEventListener("mousedown", (e) => { if (picking) e.preventDefault(); }, true);
    addEventListener("click", (e) => { if (!picking) return; e.preventDefault(); e.stopPropagation(); if (picking.el.contains(e.target)) pickOn(null); else pickThis(e.target); }, true);
    addEventListener("keydown", (e) => {
      if (!picking || !["Enter", "Escape"].includes(e.key) || (e.key === "Enter" && e.target.closest?.("button"))) return;
      e.preventDefault(); e.stopPropagation();
      if (e.key === "Escape") pickOn(null); else { const { target } = e; target.blur?.(); pickThis(target); }
    }, true);
    addEventListener("keydown", (e) => {
      const el = e.target;
      if (e.key !== "Enter" || e.isComposing || !el.dataset?.commandValue || !el.value?.trim()) return;
      e.preventDefault();
      command(el, { [el.dataset.commandValue]: el.value });
    });

    // ---- What the reader has selected, or where they are. It stays with the viewer until they send it to somebody. ----
    let selecting = 0, was = "";
    const pick = (ids, text) => {
      const now = JSON.stringify([ids, text]);
      if (now !== was) { was = now; tell({ artifact: "selected", ids, text }); }
    };
    const selected = () => {
      if (own.selects) return;
      const s = getSelection();
      const near = (node) => (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest("[data-id]")?.dataset.id;
      const text = s && !s.isCollapsed ? s.toString().trim().slice(0, 2000) : "";
      const range = text ? s.getRangeAt(0) : null;
      const inside = range ? [...document.querySelectorAll("[data-id]")].filter((el) => !el.querySelector("[data-id]") && range.intersectsNode(el)).map((el) => el.dataset.id) : [];
      pick([...new Set(inside.length ? inside : [near(s?.anchorNode)])].filter(Boolean).slice(0, 50), text);
    };
    document.addEventListener("selectionchange", () => { clearTimeout(selecting); selecting = setTimeout(selected, 200); });

    // ---- Presenting: one part at a time, filling the frame ----
    let at = null; // the number of the slide, or null
    const slides = () => [...document.querySelectorAll("[data-slide]")];
    const turn = (to) => {
      const all = slides();
      at = Math.min(Math.max(to, 0), all.length - 1);
      all.forEach((el, i) => { if (i === at) el.dataset.now = ""; else delete el.dataset.now; });
    };
    const present = (on) => {
      if (on === (at !== null) || (on && !slides().length)) return;
      document.documentElement.classList.toggle("presenting", on);
      if (on) { document.activeElement?.blur(); turn(Math.max(0, slides().findIndex((el) => el.getBoundingClientRect().bottom > 60))); }
      else { const [now] = document.querySelectorAll("[data-now]"); at = null; delete now?.dataset.now; now?.scrollIntoView(); tell({ artifact: "present", on: false }); }
    };
    addEventListener("keydown", (e) => {
      if (at === null) return;
      const step = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, " ": 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1, Home: -1e6, End: 1e6 }[e.key];
      if (step) { e.preventDefault(); turn(at + step); }
      if (e.key === "Escape") present(false);
    });
    addEventListener("click", (e) => { if (at !== null && !e.target.closest?.("a")) turn(at + (e.clientX < innerWidth / 4 ? -1 : 1)); });

    // ---- The type's own viewer, if it has one. What it finds here is described in types/viewer.d.ts. ----
    const own = {
      wanted: "viewer" in document.documentElement.dataset,
      start: null, // what the type's script handed over
      running: null, // what that returned, for as long as it is on show
      at: null, // what it was last given: data, before, user
      selects: false, // it says itself what is selected
      system: "viewer" in document.documentElement.dataset ? matchMedia("(prefers-color-scheme: dark)") : null,
      theme: () => document.documentElement.style.colorScheme || (own.system.matches ? "dark" : "light"),
      failed(e) { report(e?.message ?? e); console.error(e); },
      end() { const { running } = own; own.running = null; own.selects = false; try { running?.end?.(); } catch (e) { own.failed(e); } },
      /** Hands it what there is now. It starts when it isn't running, or can't take a change. Whether it is on show then. */
      draw({ data, before, user }, changed = null) {
        // Each time a copy, so that nothing it does to one reaches the next.
        const now = () => ({ data: structuredClone(data), ...(before !== undefined && { before: structuredClone(before) }), user, editable, theme: own.theme(), changed });
        own.at = { data, before, user, theme: own.theme() };
        if (own.running?.update) try { own.running.update(now()); return true; } catch (e) { own.failed(e); }
        own.end();
        const element = document.createElement("div");
        element.id = "viewer";
        document.body.replaceChildren(element);
        try {
          const running = own.start(element, now());
          if (typeof running?.then === "function") throw new Error("The viewer of this type must not start with an async function.");
          own.running = running ?? {};
          return true;
        } catch (e) { own.failed(e); own.selects = false; document.body.replaceChildren(); return false; }
      },
      again() { if (own.running && own.at.theme !== own.theme()) own.draw(own.at); },
    };
    if (own.wanted) {
      own.system.addEventListener("change", own.again);
      window.artifact = Object.freeze({
        viewer(start) { if (typeof start !== "function" || own.start) throw new Error("artifact.viewer takes one function, once."); own.start = start; },
        run: (command, input = {}) => new Promise((resolve) => {
          if (!editable) return resolve({ ok: false, text: "This can't be changed here." });
          tell({ artifact: "command", n: ++count, command, input });
          doing.set(count, (ok, text) => resolve({ ok, text }));
        }),
        select(ids, text = "") { own.selects = true; pick([...ids], text); },
        image,
      });
    }

    let begun = false;
    addEventListener("message", ({ data: m, source }) => {
      if (source !== parent || !m) return;
      if (m.artifact === "theme") { themed(m); own.again(); }
      if (m.artifact === "fonts") letters(m.fonts);
      if (m.artifact === "present") { finish(); present(m.on === true); redraw(); }
      if (m.artifact === "saved") saved(m);
      if (m.artifact === "done") { doing.get(m.n)?.(m.ok === true, m.text); doing.delete(m.n); }
      if (m.artifact === "places") tell({ artifact: "places", n: m.n, places: places() });
      if (m.artifact === "wheel") scrollAt(m);
      if (m.artifact === "bring" && typeof m.id === "string") bring(m.id);
      if (m.artifact === "held") { hold(m.ids); flag?.remove(); drawSides(); }
      if (m.artifact !== "show") return;
      finish();
      editable = m.editable === true;
      enter = m.enter ?? {};
      themed(m);
      if (m.pictures) pictures = m.pictures;
      if (own.wanted && !own.start && !begun && !reported) report("The viewer of this type didn't start, so this is its plain view.");
      const before = m.pen === true && m.changed && typeof m.by === "string" && !quiet() ? textsOf(m.changed) : null;
      // Whoever is typing in the plain view is left alone.
      if (!own.start || editing || !own.draw(m, m.changed ? { ids: m.changed, by: m.by, color: m.color } : null)) show(m.view);
      if (at !== null) turn(at);
      roomy(m);
      hold(m.held);
      const by = m.changed?.some(isHeld) ? "" : m.by; // then it is said there already
      const played = before ? play(before, by, m.color) : [];
      if (m.changed) mark(m.changed.filter((id) => !played.includes(id)), m.color);
      around = { marks: Array.isArray(m.marks) ? m.marks : [], asks: m.asks === true, keys: m.keys ?? "", points: m.points ?? null };
      if (!pointable()) gone();
      if (!editing) light(m.lit, m.was);
      if (m.changed && !own.running && !played.length) sign(m.changed, by, m.color);
      redraw();
      if (!begun) { begun = true; measure(); new ResizeObserver(redraw).observe(document.body); }
    });
  }
  addEventListener("DOMContentLoaded", () => tell({ artifact: "ready" }), { once: true });
}
