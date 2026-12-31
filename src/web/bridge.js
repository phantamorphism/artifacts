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
      themed(m);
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
    };
    addEventListener("message", ({ data: m, source }) => {
      if (source !== parent || !m) return;
      if (m.artifact === "show" && !running) begin(m);
      if (m.artifact === "theme") themed(m);
      if (m.artifact === "data" && m.pictures) pictures = m.pictures;
      if (m.artifact === "data") { artifact.data = m.data; listeners.forEach(call); }
      if (m.artifact === "done") { waiting.get(m.n)?.({ ok: m.ok, text: m.text }); waiting.delete(m.n); }
    });
  } else {
    // ---- For documents the server renders ----
    let editing = null; // { el, base, sent, shown }. base: the text as last saved
    let latest = null;
    let timer = 0;
    let editable = false;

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
      saving.delete(id);
      const base = ok ? it.value : it.base; // refused: the next try has these words in it as well
      if (editing && editing === it.by) editing.base = base;
      if (it.next !== undefined) save(id, it.next, base, it.by);
    };
    const send = () => {
      clearTimeout(timer);
      if (!editing) return;
      const value = valueOf(editing.el);
      if (value !== editing.base) editing.sent = true;
      save(editing.el.dataset.edit, value, editing.base, editing);
    };
    const stop = () => {
      const { el, shown, sent } = editing;
      editing = null;
      if (!sent && shown !== null) el.innerHTML = shown;
      if (latest !== null) show(latest);
    };

    document.addEventListener("focusin", ({ target }) => {
      const el = target.closest?.("[data-edit]");
      if (!el || editing || own.running) return;
      if (!el.isContentEditable && el.contentEditable !== "true" && el.contentEditable !== "plaintext-only") return;
      editing = { el, shown: null, sent: false, base: "" };
      tell({ artifact: "at", id: el.dataset.edit });
      if ("source" in el.dataset && el.dataset.source !== el.textContent) { editing.shown = el.innerHTML; el.textContent = el.dataset.source; }
      editing.base = valueOf(el);
    });
    document.addEventListener("focusout", () => { if (editing) { send(); stop(); } });
    document.addEventListener("input", () => { clearTimeout(timer); if (editing && rich(editing.el)) timer = setTimeout(send, 700); });
    document.addEventListener("keydown", (e) => {
      if (!editing) return;
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); editing.el.blur(); }
      if (e.key === "Escape") { const { el, base, shown } = editing; if (shown === null) { if (rich(el)) el.innerHTML = base; else el.textContent = base; } else el.innerHTML = shown; editing.base = valueOf(el); el.blur(); }
    });
    document.addEventListener("paste", (e) => { if (!editing) return; e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text/plain").replace(/\s+/g, " ")); });

    /** Changes the page into the new one, keeping every element that is the same thing as before. */
    const morph = (from, to) => {
      if (editing && from === editing.el) return;
      for (const { name } of [...from.attributes]) if (!to.hasAttribute(name) && !["contenteditable", "data-changed", "style"].includes(name)) from.removeAttribute(name);
      for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
      const old = [...from.childNodes];
      const byId = new Map(old.filter((c) => c.dataset?.id).map((c) => [c.dataset.id + c.nodeName, c]));
      const used = new Set();
      const next = [...to.childNodes].map((c, i) => {
        const same = c.dataset?.id ? byId.get(c.dataset.id + c.nodeName) : old[i]?.nodeName === c.nodeName && !old[i].dataset?.id ? old[i] : null;
        if (!same || used.has(same)) return c;
        used.add(same);
        if (same.nodeType === Node.ELEMENT_NODE) morph(same, c);
        else if (same.data !== c.data) same.data = c.data;
        return same;
      });
      if (next.length !== old.length || next.some((c, i) => c !== old[i])) from.replaceChildren(...next);
    };
    const prepare = () => {
      for (const el of document.querySelectorAll("[data-command]")) el.disabled = !editable;
      if (editable) for (const el of document.querySelectorAll("[data-edit]:not([contenteditable])")) el.contentEditable = rich(el) ? "true" : "plaintext-only";
      else for (const el of document.querySelectorAll("[contenteditable]")) el.removeAttribute("contenteditable");
      requestAnimationFrame(crowded);
    };
    /** Agents can't see the page. If a slide holds more than fits, this is how they hear of it. */
    let told = "";
    const crowded = () => {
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
      doing.set(++count, (ok) => { if (!ok && "commandValue" in el.dataset && !el.value) el.value = typed; });
      tell({ artifact: "command", n: count, command: el.dataset.command, input: { ...input, ...more } });
    };
    addEventListener("click", ({ target }) => { const el = target.closest?.("[data-command]"); if (el && at === null && !("commandValue" in el.dataset)) command(el); });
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
      if (m.artifact === "present") present(m.on === true);
      if (m.artifact === "saved") saved(m);
      if (m.artifact === "done") { doing.get(m.n)?.(m.ok === true, m.text); doing.delete(m.n); }
      if (m.artifact !== "show") return;
      editable = m.editable === true;
      themed(m);
      if (m.pictures) pictures = m.pictures;
      if (own.wanted && !own.start && !begun && !reported) report("The viewer of this type didn't start, so this is its plain view.");
      // Whoever is typing in the plain view is left alone.
      if (!own.start || editing || !own.draw(m, m.changed ? { ids: m.changed, by: m.by, color: m.color } : null)) show(m.view);
      if (at !== null) turn(at);
      if (m.changed) mark(m.changed, m.color);
      if (!begun) { begun = true; measure(); }
    });
  }
  addEventListener("DOMContentLoaded", () => tell({ artifact: "ready" }), { once: true });
}
