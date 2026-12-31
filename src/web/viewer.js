// The viewer: a list of documents, and one of them in a sandboxed frame with its people, history and drafts.
// Everything it shows comes from documents or other users, so it only ever sets text, never markup.
// Its parts are those of Palette. scripts/web.mjs puts the two in one file.
import * as ui from "@phantamorphism/palette";

{
const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.data ?? {})) el.dataset[k] = v;
  if (props.label) el.setAttribute("aria-label", props.label);
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
};
/** The types this server has: name, label, about, icon, presents, compares, pictures. The viewer knows none by itself. */
const TYPES = JSON.parse(document.documentElement.dataset.types ?? "[]");
const typeOf = (name) => TYPES.find((t) => t.name === name);
ui.defineIcons({ picture: "M4 5.5h16v13H4zM4.5 16l4.5-4.5 4 4 2.5-2.5 4 4M15.5 9.5h.01", changed: "M12 4v10M7 9h10M7 19h10", ...Object.fromEntries(TYPES.filter((t) => t.icon).map((t) => [`type-${t.name}`, t.icon])) });
const icon = (type) => ui.icon(typeOf(type)?.icon ? `type-${type}` : "page");
/** A button of Palette. kind: "main", "plain", "danger" or "only", or several. */
const action = (text, kind = "", { icon: name, ...props } = {}) => {
  const el = h("button", { type: "button", className: ["ui-button", ...kind.split(" ").filter(Boolean).map((k) => `ui-${k}`)].join(" "), ...props }, name && ui.icon(name), text);
  if (props.label) el.title ||= props.label;
  return el;
};
/** A label, what it is for and a hint, tied together. */
const field = (label, control, hint, ...more) => h("ui-field", {}, h("label", { textContent: label }), control, hint && h("small", { textContent: hint }), more);
/** Puts these in it, in this order. What is there already isn't touched, so a menu stays open and the keyboard stays where it is. */
const arrange = (el, ...wanted) => { const all = wanted.flat().filter(Boolean); if (all.length !== el.childNodes.length || all.some((c, i) => c !== el.childNodes[i])) el.replaceChildren(...all); };
/** Somebody's color as a plain one: a frame has none of this page's tokens, and a type's viewer may draw on a canvas. */
const inkOf = (name) => { const probe = h("i", { style: `color: ${ui.colorOf(name)}` }); document.body.append(probe); const { color } = getComputedStyle(probe); probe.remove(); return color; };
const ago = (ts) => {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  return s < 50 ? "just now" : s < 3000 ? `${Math.round(s / 60)} min ago` : s < 72000 ? `${Math.round(s / 3600)} h ago` : new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};
const when = (ts) => new Date(ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const newId = () => crypto.randomUUID();
const atLeast = (role, needs) => ["view", "edit", "manage"].indexOf(role) >= ["view", "edit", "manage"].indexOf(needs);
/** Like core/patch.ts on the server. */
const applyLines = (before, patch) => { const lines = before.split("\n"); for (const [at, remove, add] of [...patch].reverse()) lines.splice(at, remove, ...add); return lines.join("\n"); };
const sum = (text) => { let hash = 0x811c9dc5; for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193); return hash >>> 0; };
/** The text after a change, or undefined when a change before it was missed. */
const patched = (had, change) => (!change ? had : "full" in change ? change.full : sum(had) === change.sum ? applyLines(had, change.patch) : undefined);

// ---- Where this page is, and what it was asked to show ----
const { base = "", embedders = "", chats: chatsAt } = document.documentElement.dataset;
const asked = new URLSearchParams(location.hash.slice(1));
const framed = parent !== window;
if (asked.get("bar") === "0") document.body.classList.add("bare");
let theme = asked.get("theme");
const paint = () => { document.documentElement.style.colorScheme = theme === "light" || theme === "dark" ? theme : ""; };
paint();

// ---- The page around this one, if there is one. It hands over the pass, and hears what is shown. ----
const embedder = {
  origin: null, // known once a message has come from it
  waiting: [],
  allowed: (origin) => origin === location.origin || embedders.split(" ").includes(origin),
  tell(message) { if (framed && this.origin) parent.postMessage(message, this.origin); },
  /** Asks for a pass. That request holds nothing, so it may go to anybody. The answer is only taken from a page we know. */
  ask() { return new Promise((resolve) => { this.waiting.push(resolve); parent.postMessage({ artifacts: "pass?" }, "*"); }); },
};
addEventListener("message", ({ source, origin, data: m }) => {
  if (!framed || source !== parent || !embedder.allowed(origin) || !m || typeof m !== "object") return;
  embedder.origin = origin;
  if (m.artifacts === "pass") embedder.waiting.splice(0).forEach((resolve) => resolve(typeof m.pass === "string" ? m.pass.trim() : null));
  if (m.artifacts === "open" && typeof m.document === "string") go(m.document);
  if (m.artifacts === "agent" && typeof m.run === "string") Talk.hear(m);
  if (m.artifacts === "theme") { theme = m.theme; paint(); chats.paint(); open?.post({ artifact: "theme", theme }); }
});

/** Puts what is asked for in the address bar, without a new step in the history. */
const showAddress = () => history.replaceState(null, "", `${location.pathname}${[...asked].length ? `#${asked}` : ""}`);

/** The pass comes with the address (after the #, which no server sees) or from the page around this one. */
const passes = {
  now: asked.get("pass"),
  read(pass) { try { return JSON.parse(atob(pass.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) ?? {}; } catch { return {}; } },
  runsOut(pass) { return this.read(pass).exp * 1000 || 0; },
  async get() {
    if (this.now && this.runsOut(this.now) > Date.now() + 5000) return this.now;
    // Without a page around it there is nobody to ask, so the one it has goes on until it runs out.
    if (framed) this.now = await embedder.ask(); else if (this.first && this.runsOut(this.first) > Date.now()) this.now = this.first; else this.now = null;
    return this.now;
  },
};
if (asked.has("pass")) { // out of the address bar and the history
  asked.delete("pass");
  showAddress();
  if (!framed) try { sessionStorage.setItem("pass", passes.now); } catch { /* then a reload needs a new link */ }
} else if (!framed) try { passes.now = sessionStorage.getItem("pass"); } catch { /* the same */ }

passes.first = passes.now;

/**
 * One document and no list beside it: the page around this one has asked for that document, the bar is to be left out,
 * or the pass is good for nothing else. Whoever opens a document's address themselves has the list too.
 */
const alone = !!asked.get("doc") && (framed || asked.get("bar") === "0" || !!passes.read(passes.now).doc);

/** The list, what is on show and the panel. It folds the list away, and remembers that. On a narrow screen the list and the panel come over the document. */
const shell = $("shell");
if (alone) $("list").remove();
/** Stands at the start of the bar, whatever is on show. */
const folds = action("", "plain only", { icon: "side", label: "Documents" });
folds.setAttribute("data-ui-fold", ""); folds.setAttribute("aria-controls", "list");

// ---- The connection. A recording can put its own in place of this one. ----
const live = {
  /** Keeps a socket open until closed: again when it drops, and with a new pass before the old one runs out. onEnd: it won't come back, and why. */
  connect(doc, onMessage, onState, onEnd) {
    let socket = null, closed = false, wait = 500, refused = 0, timer = 0;
    const finish = (why) => { closed = true; clearTimeout(timer); onEnd(why); };
    const start = async () => {
      const pass = await passes.get();
      if (closed) return;
      if (!pass) return finish("This page needs a pass. Open it again from where you came from.");
      const url = new URL(`${base}/live${doc ? `?doc=${encodeURIComponent(doc)}` : ""}`, location.href);
      url.protocol = url.protocol.replace("http", "ws");
      const next = new WebSocket(url, ["artifacts", pass]);
      let over = false;
      const ended = ({ code, reason }) => {
        if (over || closed) return;
        over = true;
        next.close();
        const opened = next === socket;
        if (!opened && socket) return; // the one before it is still there
        socket = null;
        if (code === 4403 || code === 4404) return finish(reason);
        if (code === 4401) { passes.now = null; start(); return; }
        onState?.(false);
        // A browser doesn't say why a connection was refused. A pass that no longer counts is one reason, so try a new one, but not forever.
        if (!opened && navigator.onLine !== false) { passes.now = null; if (++refused > 6) return finish("The connection was refused. Open the document again from where you came from."); }
        setTimeout(start, wait);
        wait = Math.min(wait * 2, 8000);
      };
      next.onopen = () => {
        const last = socket;
        socket = next;
        last?.close();
        wait = 500; refused = 0;
        onState?.(true);
      };
      next.onclose = ended;
      next.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === "bye") return ended(m);
        if (over || next !== socket) return;
        if (m.left) { clearTimeout(timer); timer = setTimeout(() => { passes.now = null; start(); }, Math.min(Math.max(m.left - 60_000, m.left / 2), 2 ** 31 - 1)); }
        onMessage(m);
      };
    };
    start();
    return { send: (m) => socket?.readyState === WebSocket.OPEN && (socket.send(JSON.stringify(m)), true), close: () => { closed = true; clearTimeout(timer); socket?.close(); } };
  },
  list(onMessage, onEnd) { return this.connect(null, onMessage, (up) => document.body.classList.toggle("offline", !up), onEnd); },
  open(address, onMessage, onState, onEnd) { return this.connect(address, onMessage, onState, onEnd); },
  frame: (type) => `${base}/frame/${type}`,
  async call(method, path, body) {
    const response = await fetch(`${base}/v1/${path}`, { method, body: JSON.stringify(body), headers: { authorization: `Bearer ${await passes.get()}`, "content-type": "application/json" } });
    return { ok: response.ok, ...await response.json() };
  },
  create(document) { return this.call("POST", "documents", document); },
  place(name, folder) { return this.call("PATCH", `documents/${name}`, { folder }); },
  moveFolder(from, to, after) { return this.call("POST", "folders/move", { from, to, after }); },
  async upload(name, file) {
    const response = await fetch(`${base}/v1/documents/${name}/images`, { method: "POST", body: file, headers: { authorization: `Bearer ${await passes.get()}` } });
    return response.json();
  },
  /** Who answers in the chat of this server: { name, problem }. No name: nobody. */
  async chat() {
    const response = await fetch(`${base}/v1/chat`, { headers: { authorization: `Bearer ${await passes.get()}` } });
    return response.ok ? response.json() : {};
  },
  /** Whether the chat component is there for whoever has this pass. */
  async mayChat(at) { return (await fetch(`${at}/me`, { headers: { authorization: `Bearer ${await passes.get()}` } })).ok; },
  /** Asks the server's chat, and goes through what it says, an event at a time. */
  async *ask(request, signal) {
    const response = await fetch(`${base}/v1/chat`, { method: "POST", body: JSON.stringify(request), headers: { authorization: `Bearer ${await passes.get()}`, "content-type": "application/json" }, signal });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).text ?? `The server answered ${response.status}.`);
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let rest = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        const lines = (rest + (done ? "" : decoder.decode(value, { stream: true }))).split("\n");
        rest = done ? "" : lines.pop();
        for (const line of lines) if (line) { const event = JSON.parse(line); if (event.error) throw new Error(event.error); yield event; }
        if (done) return;
      }
    } finally { reader.cancel().catch(() => {}); }
  },
};
const net = window.artifactRecording ?? live;

let me = "";
let mayCreate = false;
let open = null; // the document on the stage

// ---- The list: folders, and what is in those that are open ----
// The server says which folders there are and how much is in each. What is in one it only sends when somebody opens it,
// a page at a time, so it makes no difference how many documents there are.
const shelf = {
  line: null, // the connection, which also takes questions
  ready: false,
  /** Path to how many documents are right in it, for the folders that hold any. "" is the top level. */
  counts: new Map(),
  /** Path to { docs: name to document, more, asked }, for what has been asked for. */
  inside: new Map(),
  open: new Set(),
  /** The folder that a new document goes into unless somebody says otherwise. */
  at: "",
  words: "", found: null,

  ask(path, more = false) {
    const known = this.inside.get(path);
    if (known?.asked) return;
    const last = more && known ? known.last : null;
    this.inside.set(path, { docs: new Map(), more: false, ...known, asked: !!this.line?.send({ t: "folder", folder: path, ...(last && { after: last }) }) });
  },
  search(more = false) {
    clearTimeout(this.later);
    if (!this.words) { this.found = null; drawList(); return; }
    if (more && this.found.asked) return;
    const sent = this.line?.send({ t: "search", search: this.words, ...(more && { after: this.found.last }) });
    if (more) this.found.asked = !!sent;
  },
  /** Something changed while a search is on show. What matches is for the server to say, but not at every keystroke of others. */
  searchLater(ms) { clearTimeout(this.later); this.later = setTimeout(() => this.search(), ms); },
  toggle(path, on = !this.open.has(path)) {
    if (on) { this.open.add(path); if (!this.inside.has(path)) this.ask(path); } else this.open.delete(path);
    this.at = on ? path : parentOf(path);
  },
  /** Opens every folder on the way to a document. */
  reveal(path) { for (let p = path; p; p = parentOf(p)) this.toggle(p, true); this.at = path; },

  hear(m) {
    if (m.t === "list") {
      this.ready = true;
      this.counts = new Map(m.folders.map(({ path, documents }) => [path, documents]));
      this.take("", m, true);
      // After a lost connection: what is on show is asked for again, and stays until the answer is here.
      for (const [path, known] of [...this.inside]) if (path) { if (this.open.has(path)) { known.asked = false; this.ask(path); } else this.inside.delete(path); }
      if (this.words) this.search();
    } else if (m.t === "folder") this.take(m.folder, m, m.first);
    else if (m.t === "found") {
      if (m.search === this.words) this.found = { docs: new Map([...(m.first || !this.found ? [] : this.found.docs), ...m.docs.map((d) => [d.name, d])]), more: m.more, last: lastOf(m.docs) };
    } else if (m.t === "doc" || m.t === "gone") {
      const { doc, was = null } = m;
      if (was !== null) { this.count(was, -1); this.inside.get(was)?.docs.delete(doc?.name ?? m.name); }
      if (doc) { this.count(doc.folder, 1); this.inside.get(doc.folder)?.docs.set(doc.name, doc); }
      if (this.words) this.searchLater(600);
    }
  },
  take(path, { docs, more }, first) {
    const known = this.inside.get(path);
    this.inside.set(path, { docs: new Map([...(first || !known ? [] : known.docs), ...docs.map((d) => [d.name, d])]), more: !!more, last: lastOf(docs) ?? known?.last, asked: false });
  },
  count(path, by) { const n = (this.counts.get(path) ?? 0) + by; if (n > 0) this.counts.set(path, n); else this.counts.delete(path); },

  /** Each folder with the ones right in it and with how much there is in all of it. Those that hold only folders are there too. */
  tree() {
    const all = new Map([["", { folders: [], total: 0 }]]);
    const at = (path) => {
      if (!all.has(path)) { all.set(path, { folders: [], total: 0 }); at(parentOf(path)).folders.push(path); }
      return all.get(path);
    };
    for (const [path, n] of this.counts) for (let p = path; ; p = parentOf(p)) { at(p).total += n; if (!p) break; }
    for (const { folders } of all.values()) folders.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
    return all;
  },
};
const parentOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const leafOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const spaced = (path) => path.replaceAll("/", " / ");
const lastOf = (docs) => (docs.length ? [docs.at(-1).updated, docs.at(-1).name] : undefined);

/** The parts of the list that stay when what is in it is drawn again. Somebody may be typing in one of them. */
let pane = null;
function drawPane() {
  const make = action("New", "", { label: "New document", title: "", onclick: () => { if (panel === "new") closePanel(); else drawNew(); } });
  const search = h("input", { type: "search", className: "ui-input", label: "Search documents", placeholder: "Search", autocomplete: "off", oninput: () => { shelf.words = search.value.trim(); shelf.searchLater(200); } });
  pane = { title: h("header", {}, h("h1", { className: "ui-title", textContent: "Artifacts" })), make, find: h("div", { className: "find" }, search), body: h("div", { className: "shelf" }), foot: h("footer", { className: "ui-soft ui-small" }) };
  $("list").replaceChildren(pane.title, pane.find, pane.body, pane.foot);
}
/** Loads the next page when its button comes into view, where the browser can tell. */
const nearing = window.IntersectionObserver ? new IntersectionObserver((seen) => seen.forEach((e) => { if (e.isIntersecting) e.target.click(); }), { root: $("list"), rootMargin: "300px" }) : null;

function drawList() {
  if (alone) return;
  if (!pane) drawPane();
  nearing?.disconnect();
  const link = (address, ...inside) => h("a", { href: "#", className: "ui-item", ariaCurrent: String(open?.address === address), data: { key: `d:${address}` }, onclick: (e) => { e.preventDefault(); go(address); } }, inside);
  const row = (d, where) => h("li", {},
    link(d.name, icon(d.type), h("span", { className: "ui-item-text", title: d.title || d.name }, h("b", { textContent: d.title || d.name }), where && d.folder && h("small", { textContent: spaced(d.folder) }), h("small", { textContent: `${d.by}, ${ago(d.updated)}` }))),
    d.drafts.map((draft) => h("div", { className: "draft" }, link(`${d.name}@${draft}`, h("span", { className: "ui-item-text", textContent: `Draft: ${draft}` })))));
  const rows = ({ docs }, where) => [...docs.values()].sort((a, b) => b.updated - a.updated).map((d) => row(d, where));
  const next = (key, ask) => { const button = action("Show more", "", { data: { key }, onclick: ask }); nearing?.observe(button); return h("li", { className: "more" }, button); };
  const tree = shelf.words ? null : shelf.tree();
  const folder = (path) => {
    const on = shelf.open.has(path), here = shelf.inside.get(path);
    // What is open is kept in the shelf, so the browser doesn't open or close anything by itself.
    return h("li", { className: "folder" },
      mayCreate && action("", "plain only", { icon: "more", className: "ui-button ui-plain ui-only edit", label: `Move or rename ${spaced(path)}`, title: "Move or rename", data: { key: `e:${path}` }, onclick: () => drawMoveFolder(path) }),
      h("details", { className: "ui-group", open: on },
        h("summary", { className: "ui-item", data: { key: `f:${path}` }, onclick: (e) => { e.preventDefault(); shelf.toggle(path); drawList(); } }, ui.icon("folder"), h("b", { className: "ui-item-text", textContent: leafOf(path) }), h("small", { textContent: String(tree.get(path).total) })),
        on && h("ul", { className: "ui-list" }, level(path), !here?.docs.size && here?.asked && h("li", { className: "ui-soft", textContent: "Loading…" }))));
  };
  const level = (path) => { const here = shelf.inside.get(path); return [...tree.get(path).folders.map(folder), ...(here ? rows(here) : []), here?.more && next(`m:${path}`, () => { shelf.ask(path, true); })]; };

  const { found, words } = shelf;
  const some = !shelf.ready ? "Connecting…" : words ? (!found ? "Searching…" : found.docs.size ? null : "Nothing matches.") : shelf.counts.size ? null : mayCreate ? "No documents yet." : "No documents yet. Ask an agent to create one.";
  // Whoever goes through the list with the keyboard stays where they are.
  const key = pane.body.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  pane.body.replaceChildren(some ? h("p", { className: "ui-soft", textContent: some }) : h("ul", { className: "ui-list" }, words ? [...rows(found, true), found.more && next("m", () => shelf.search(true))] : level("")));
  if (key) [...pane.body.querySelectorAll("[data-key]")].find((el) => el.dataset.key === key)?.focus({ preventScroll: true });
  if (!mayCreate) pane.make.remove(); else if (!pane.make.isConnected) pane.title.append(pane.make);
  pane.make.ariaPressed = String(panel === "new");
  pane.find.hidden = !shelf.ready || (!shelf.counts.size && !words);
  pane.foot.hidden = !me;
  pane.foot.textContent = me && `You are ${me}`;
  $("list").hidden = false;
}
/** For news from the server, which can come a hundred at a time: at once, and then not again for a moment. */
let drawn = 0, drawTimer = 0;
function drawListSoon() {
  clearTimeout(drawTimer);
  const wait = drawn + 100 - Date.now();
  if (wait > 0) { drawTimer = setTimeout(drawListSoon, wait); return; }
  drawList();
  drawn = Date.now();
}

/** A field for a folder's path, which offers the ones there are. */
function folderField(id, value) {
  const paths = [...shelf.tree().keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
  return [h("input", { id, value, className: "ui-input", maxLength: 600, autocomplete: "off", placeholder: "Clients/Acme" }), h("datalist", { id: `${id}-all` }, paths.map((path) => h("option", { value: path })))];
}
/** The browser only offers the paths once the field knows the list, and that is an attribute. */
const offer = (field) => { field.setAttribute("list", `${field.id}-all`); return field; };

function drawMoveFolder(from) {
  open?.leavePanel();
  panel = "folder";
  const [path, all] = folderField("folderpath", from);
  const button = action("Move", "main", { type: "submit" });
  const form = h("form", { className: "ui-stack", onsubmit: async (e) => {
    e.preventDefault();
    button.disabled = true;
    const sum = { moved: 0, stayed: 0, why: null };
    let failed = null;
    for (let after = ""; after !== null && !failed;) {
      const part = await net.moveFolder(from, path.value, after).catch(() => ({ ok: false, text: "Not connected. Try again in a moment." }));
      if (!part.ok) { failed = part.text; break; }
      sum.moved += part.moved; sum.stayed += part.stayed; sum.why ??= part.why;
      after = part.next;
    }
    button.disabled = false;
    if (failed) return toast(failed, true);
    const count = (n) => (n === 1 ? "1 document" : `${n} documents`);
    toast(`Moved ${count(sum.moved)}.${sum.stayed ? ` ${sum.stayed === 1 ? "1 stayed" : `${sum.stayed} stayed`}: ${sum.why}` : ""}`, sum.stayed > 0);
    const to = path.value.split("/").map((part) => part.trim()).filter(Boolean).join("/");
    if (sum.moved) { shelf.open.delete(from); shelf.reveal(to); }
    if (panel === "folder") closePanel();
    drawList();
  } }, field("Its whole path", offer(path), null, all), h("div", {}, button));
  fillPanel(`Move or rename “${leafOf(from)}”`, h("p", { textContent: "Change the last part to rename it, or the parts before that to put it elsewhere. A folder that is there already takes in what is moved. Everybody finds it in the new place." }), form);
  path.focus();
  drawList();
}

// ---- One document ----
function go(address, again = false) {
  if (open?.address === address && !again) return;
  // The chat stays where it is, and goes on about the next document. Not where it would lie on top of that.
  const chatting = panel === "agent" && !window.matchMedia?.("(max-width: 1039px)").matches;
  open?.close();
  closePanel();
  open = address ? new OpenDocument(address) : null;
  if (open && chatting) open.chat(false);
  // So that a reload, or a copy of the address, has the document that is on show.
  if (!framed) { if (address) asked.set("doc", address); else asked.delete("doc"); showAddress(); }
  if (!open) { drawHome(); document.title = "Artifacts"; }
  chats.look();
  drawList();
}

let home = false; // whether the stage has nothing more to say than that there is a list
const say = (title, text) => { home = false; arrange($("stage"), !alone && h("header", { className: "ui-bar bar empty" }, folds), h("div", { className: "ui-empty" }, h("h2", { className: "ui-head", textContent: title }), text && h("p", { textContent: text }))); };
function drawHome() { say(mayCreate ? "Pick a document, or make a new one" : "Pick a document, or let an agent make one", "A new document shows up in the list as soon as it exists."); home = true; }

// ---- A new one ----
/** Names are permanent and one line of plain letters. Somebody else's document can have the same one without this reader knowing. */
const nameFor = (title, type, again) => {
  const plain = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return !plain || again ? `${plain || type}-${newId().slice(0, 6)}` : plain;
};
async function create(type, title, folder) {
  for (const again of [false, true]) {
    const made = await net.create({ name: nameFor(title, type, again), type, title, ...(folder && { folder }) }).catch(() => ({ ok: false, text: "The document could not be made. Try again in a moment." }));
    if (made.ok || made.code !== "exists" || again) return made;
  }
}
function drawNew() {
  open?.leavePanel();
  panel = "new";
  const title = h("input", { id: "newtitle", className: "ui-input", required: true, maxLength: 200, autocomplete: "off" });
  const picks = TYPES.map((t, i) => h("label", { className: "ui-check" }, h("input", { type: "radio", name: "newtype", value: t.name, checked: i === 0 }), h("span", {}, h("b", { textContent: t.label }), h("small", { textContent: t.about }))));
  const [folder, all] = folderField("newfolder", shelf.at);
  const button = action("Make an empty one", chat && !chat.problem ? "" : "main", { type: "submit" });
  const form = h("form", { className: "ui-stack", onsubmit: async (e) => {
    e.preventDefault();
    button.disabled = true;
    const made = await create(form.querySelector("[name=newtype]:checked").value, title.value.trim(), folder.value.trim());
    button.disabled = false;
    if (made.ok) go(made.document.name); else toast(made.text, true);
  } }, field("Title", title), field("Folder", offer(folder), null, all), h("fieldset", { className: "ui-group-of" }, h("legend", { textContent: "Type" }), picks), h("div", {}, button));
  if (chats.box) {
    const words = h("textarea", { id: "newwords", className: "ui-input", rows: 3, required: true, placeholder: "A plan for the launch in May" });
    button.classList.remove("ui-main");
    fillPanel("New document", h("form", { className: "ui-stack", onsubmit: (e) => { e.preventDefault(); closePanel(); chats.box.say(`Make a new document: ${words.value.trim()}`); } },
      field("Say what to make", words), h("div", {}, action("Make it", "main", { type: "submit" }))), h("h3", { className: "ui-title", textContent: "Or start with an empty one" }), form);
  } else if (!chat || chat.problem) fillPanel("New document", form);
  else {
    const words = h("textarea", { id: "newwords", className: "ui-input", rows: 3, required: true, placeholder: "A plan for the launch in May" });
    const ask = h("form", { className: "ui-stack", onsubmit: (e) => { e.preventDefault(); Talk.fresh = new Talk(); Talk.fresh.open(); Talk.fresh.send(words.value); } },
      field("Say what to make", words), h("div", {}, action("Make it", "main", { type: "submit" })));
    // A conversation that hasn't come to a document yet has no other place to be found again.
    const back = Talk.fresh && h("div", {}, action("Back to the chat", "", { icon: "chat", onclick: () => Talk.fresh.open() }));
    fillPanel("New document", back, ask, h("h3", { className: "ui-title", textContent: "Or start with an empty one" }), form);
  }
  $("panel").querySelector("textarea, input").focus();
  drawList();
}

/** What the frame may do. The server says the same in the frame's own policy, see frame.ts. */
const SANDBOX = { scripts: "allow-scripts allow-forms", plain: "allow-scripts allow-popups allow-popups-to-escape-sandbox" };

class OpenDocument {
  constructor(address) {
    this.address = address;
    [this.name, this.draft = "main"] = address.split("@");
    this.info = null; this.present = []; this.at = null; this.old = null; this.comparing = false; this.both = null; this.effect = null; this.asked = new Map(); this.loads = 0;
    this.bar = h("header", { className: "ui-bar bar" });
    this.parts = {};
    this.notice = h("div", { className: "ui-notice notice", hidden: true });
    this.holder = h("div", { className: "holder" });
    $("stage").replaceChildren(this.bar, this.notice, this.holder);
    this.drawBar();
    this.listen = (e) => this.fromFrame(e);
    addEventListener("message", this.listen);
    // A press in the document's frame, which this page doesn't hear of otherwise.
    this.away = () => this.parts.menu?.close();
    addEventListener("blur", this.away);
    this.socket = net.open(address, (m) => this.receive(m), (up) => { this.up = up; this.drawBar(); }, (why) => this.end(why));
  }
  /** The panel is about to show something that isn't about this document. */
  leavePanel() { panel = null; this.drawBar(); }
  close() { removeEventListener("message", this.listen); removeEventListener("blur", this.away); this.socket.close(); document.querySelector("dialog.leaving")?.close(); this.holder.replaceChildren(); this.frame = null; this.asked.clear(); }
  /** Nothing more will come: it was deleted, or access has ended. What was shown goes too. */
  end(why) {
    if (open !== this) return;
    this.close();
    open = null;
    closePanel();
    say(why || "This document can't be shown.");
    if (this.draft !== "main" && !alone) go(this.name);
    embedder.tell({ artifacts: "closed", reason: why });
  }
  /** The document brings scripts of its own. Then it only gets data, and may do less. */
  get scripted() { return this.info.data !== null && !this.info.viewer; }
  /** Whether there are two versions to show at once: a draft and main, or an earlier version and now. Only where the type's viewer can. */
  get canCompare() { return !!typeOf(this.info?.type)?.compares && (this.at === null ? this.draft !== "main" && !this.info.merged : !!this.old); }
  get canEdit() { return atLeast(this.info?.role, "edit") && !this.info.merged && this.at === null; }
  tellEmbedder() { const { title, type, role } = this.info; embedder.tell({ artifacts: "state", document: this.address, title, type, role }); }

  receive(m) {
    if (m.t === "hello") {
      const before = this.info;
      this.info = m;
      me = m.me ?? me;
      document.title = m.title || m.name;
      if (!before && !alone) { shelf.reveal(m.folder ?? ""); drawList(); }
      this.tellEmbedder();
      // The server knows nothing of what this one had asked for. Until it answers, what is on show stays.
      if (this.at === null) this.compare(this.comparing && this.canCompare);
      // After a lost connection what is running goes on, unless its code has changed: an app's, or that of the type's own viewer.
      if (this.at === null) { if (before && this.frame && (this.scripted ? before.view === m.view : before.viewer === m.viewer)) this.refresh(); else this.load(); }
      // What was sent before the connection was lost, and never answered. The server recognises what it has already done.
      if (before) for (const [command, { message }] of this.asked) this.socket.send({ ...message, command });
      this.drawBar(); this.drawPanel();
    } else if (m.t === "change") {
      const { info } = this;
      if (!info) return;
      const view = patched(info.view, m.view), data = info.data === null ? null : patched(info.data, m.data);
      if (view === undefined || data === undefined) { this.socket.send({ t: "sync", command: newId() }); return; }
      const renamed = info.title !== m.title;
      Object.assign(info, { view, data, title: m.title, seq: m.seq, pictures: { ...info.pictures, key: m.key } });
      info.history.push(m.entry);
      document.title = m.title;
      if (renamed) this.tellEmbedder();
      // While it is compared with main, what the change comes to is in the next message.
      if (this.at === null ? !this.both : this.comparing) { if (m.restart) this.load(); else this.refresh(m.entry.ids, m.entry.who, inkOf(m.entry.who)); }
      this.drawBar(); this.drawPanel();
    } else if (m.t === "compared") {
      if (!this.info || !this.comparing || this.at !== null) return;
      const had = m.first ? { before: this.info.data, data: this.info.data } : this.both;
      if (m.why) this.both = null;
      else {
        const before = had ? patched(had.before, m.before) : undefined, data = had ? patched(had.data, m.data) : undefined;
        if (before === undefined || data === undefined) { this.socket.send({ t: "sync", command: newId() }); return; }
        this.both = { before, data };
      }
      this.effect = m;
      this.refresh(m.entry?.ids, m.entry?.who, m.entry && inkOf(m.entry.who));
      this.drawBar();
    } else if (m.t === "version") {
      if (this.at !== m.at) return;
      this.old = m;
      this.load();
      this.drawBar();
    } else if (m.t === "history") {
      this.info.history.unshift(...m.history);
      this.info.more = m.more;
      this.drawPanel();
    } else if (m.t === "role") {
      this.info.role = m.role;
      this.tellEmbedder();
      this.refresh();
      this.drawBar(); this.drawPanel();
    } else if (m.t === "presence") {
      const skew = Date.now() - m.now;
      this.present = m.present.map((p) => ({ ...p, at: p.at + skew }));
      this.drawBar();
    } else if (m.t === "place") {
      if (!this.info) return;
      this.info.folder = m.folder;
      if (!alone) { shelf.reveal(m.folder); drawListSoon(); }
      this.drawBar();
    } else if (m.t === "drafts") {
      if (!this.info) return;
      this.info.drafts = m.drafts;
      const own = m.drafts.find((d) => d.name === this.draft);
      if (own && own.merged !== this.info.merged) { this.info.merged = own.merged; if (!this.canCompare && this.at === null) this.compare(false); this.refresh(); }
      this.drawBar(); this.drawPanel();
    } else if (m.t === "done") {
      this.asked.get(m.command)?.resolve(m);
      this.asked.delete(m.command);
    }
  }
  ask(message) {
    const command = newId();
    return new Promise((resolve) => {
      this.asked.set(command, { resolve, message });
      // What somebody typed or clicked is kept, and goes when the connection is back.
      if (!this.socket.send({ ...message, command }) && !["edit", "command"].includes(message.t)) { this.asked.delete(command); resolve({ ok: false, text: "Not connected. Try again in a moment." }); }
    });
  }

  // ---- The frame. The only way in or out is the methods below. ----
  /** Starts with an empty frame. It says when it is ready, and then gets the document. */
  load() {
    this.loads = 0;
    const frame = h("iframe", { title: this.info.title || this.name });
    frame.setAttribute("sandbox", this.scripted ? SANDBOX.scripts : SANDBOX.plain);
    frame.setAttribute("referrerpolicy", "no-referrer");
    // A document has no business going anywhere. The policy blocks other sites, this catches the rest.
    frame.addEventListener("load", () => { if (++this.loads > 1 && frame === this.frame) { this.holder.replaceChildren(h("p", { className: "ui-soft", textContent: "This document tried to open another page in its place, so it was closed." })); this.frame = null; } });
    this.frame = frame;
    if (net.fill) net.fill(frame, this.info.type); else frame.src = net.frame(this.info.type);
    this.holder.replaceChildren(frame);
  }
  /** What is on show: now, or an earlier version. With before, two at once: that and what came of it. */
  get shown() {
    if (this.at === null) return { ...this.info, ...this.both };
    return this.comparing && this.old ? { ...this.info, before: this.old.data } : { ...this.info, ...this.old };
  }
  /** Hands the frame the whole document. It works out what is different. An app only gets its data, because its page is already running. */
  refresh(changed, by, color) {
    if (!this.frame || !this.info) return;
    const { data, before, view, pictures } = this.shown;
    // Two versions at once are only to look at: what is on show then is neither the draft nor main.
    if (!this.scripted) this.post({ artifact: "show", view, editable: this.canEdit && before === undefined, theme, changed, color, ...(this.info.viewer && { data: JSON.parse(data), ...(before !== undefined && { before: JSON.parse(before) }), pictures, user: me, by }) });
    else this.post({ artifact: "data", data: JSON.parse(data), pictures });
  }
  post(message) { this.frame?.contentWindow?.postMessage(message, "*"); }
  async fromFrame({ source, data: m }) {
    if (!this.frame || source !== this.frame.contentWindow || !m || typeof m !== "object") return;
    if (m.artifact === "ready") {
      const { data, view, pictures } = this.shown;
      if (!this.scripted) this.refresh(); else this.post({ artifact: "show", view, data: JSON.parse(data), pictures, user: me, theme });
      if (this.at === null && this.scripted) this.socket.send({ t: "problem", text: "", command: newId() });
    } else if (m.artifact === "problem" && typeof m.text === "string") {
      toast(`The document reported a problem: ${m.text.slice(0, 200)}`, true);
      if (this.at === null) this.socket.send({ t: "problem", text: m.text.slice(0, 300), command: newId() });
    } else if (m.artifact === "crowded" && typeof m.text === "string") {
      if (this.canEdit) this.socket.send({ t: "problem", text: m.text.slice(0, 300), command: newId() });
    } else if (m.artifact === "edit" && this.at === null && !this.scripted && typeof m.id === "string" && typeof m.value === "string") {
      const done = await this.ask({ t: "edit", id: m.id, value: m.value, base: typeof m.base === "string" ? m.base : undefined });
      this.post({ artifact: "saved", id: m.id, ok: done.ok });
      if (!done.ok) { toast(done.text, true); this.refresh(); } else if (/Yours were kept/.test(done.text)) toast(done.text.split("\n").at(-1));
    } else if (m.artifact === "command" && Number.isInteger(m.n) && typeof m.command === "string") {
      const done = this.at !== null ? { ok: false, text: "This is an earlier version." } : await this.ask({ t: "command", name: m.command, input: m.input });
      if (!done.ok) toast(done.text, true);
      this.post({ artifact: "done", n: m.n, ok: done.ok, text: done.text });
    } else if (m.artifact === "selected" && Array.isArray(m.ids) && typeof m.text === "string") {
      const ids = m.ids.filter((id) => typeof id === "string" && id.length <= 100).slice(0, 50);
      this.selection = ids.length || m.text ? { ids, text: m.text.slice(0, 2000) } : null;
      this.talk?.drawAbout(); chats.look();
    } else if (m.artifact === "at" && typeof m.id === "string") {
      this.cursor = m.id;
    } else if (m.artifact === "present" && m.on === false) {
      this.presentation(false);
    } else if (m.artifact === "size" && asked.get("fit") === "1" && Number.isFinite(m.height)) {
      embedder.tell({ artifacts: "size", height: Math.ceil(m.height) + this.bar.offsetHeight + this.notice.offsetHeight });
    }
  }

  /** Shows what a draft would change in main, or what has changed since an earlier version, or no longer. Of a version everything is here already. */
  compare(on) {
    if (this.at === null && (on || this.comparing)) this.socket.send({ t: "compare", on, command: newId() });
    this.comparing = on;
    if (!on) this.both = this.effect = null;
  }
  /** An earlier version, by the number of its last change, or null for now. */
  show(at) {
    if (at === null || this.at === null) this.compare(false);
    this.at = at; this.old = null;
    if (at === null) this.load(); else this.socket.send({ t: "version", at, command: newId() });
    this.drawBar(); this.drawPanel();
  }
  /** Takes back the reader's own last change, or one of theirs by its number. The server knows which are theirs. */
  async undo(at) {
    const done = await this.ask({ t: "undo", at });
    const said = done.text.split("\n").at(-1);
    toast(done.ok && !said.startsWith("Taken back, except") ? "Taken back." : said, !done.ok);
  }
  /** Slides, one at a time, on the whole screen where the browser and the page around this one allow it. */
  presentation(on) {
    document.body.classList.toggle("presenting", on);
    if (on) {
      this.holder.requestFullscreen?.().catch(() => {});
      this.holder.onfullscreenchange = () => { if (!document.fullscreenElement) this.presentation(false); };
      this.frame?.focus();
    } else { this.holder.onfullscreenchange = null; if (document.fullscreenElement) document.exitFullscreen(); }
    this.post({ artifact: "present", on });
  }
  async addPicture(file) {
    const stored = await net.upload(this.name, file).catch(() => ({ ok: false, text: "The picture could not be sent." }));
    const image = /image:[0-9a-f]{20}/.exec(stored.text)?.[0];
    const done = stored.ok && image ? await this.ask({ t: "picture", image, id: this.cursor, text: file.name.replace(/\.\w+$/, "") }) : stored;
    if (!done.ok) toast(done.text, true);
  }

  // ---- Around the frame ----
  drawBar() {
    const i = this.info;
    chats.look();
    const isDraft = this.draft !== "main";
    const drafts = (i?.drafts ?? []).filter((d) => d.merged === null || d.name === this.draft);
    const people = [...new Map(this.present.filter((p) => p.draft === this.draft && (p.kind === "person" || Date.now() - p.at < 60000)).map((p) => [p.name, p])).values()];
    const edits = atLeast(i?.role, "edit"), { parts } = this;
    // A button that is only a drawing. Its name shows under it for the mouse and the keyboard, and is read out. All are made once.
    const tool = (name, icon, onclick, { pressed, about = name, className = "" } = {}) => {
      const el = parts[name] ??= h("button", { type: "button", className: `ui-button ui-plain ui-only ${className}`, label: name, data: { about }, onclick }, ui.icon(icon));
      if (pressed !== undefined) el.ariaPressed = String(pressed);
      return el;
    };
    // The keyboard goes to the menu's button first, so that it comes back there and not to an item that is gone from sight.
    const item = (text, icon, onclick, className = "") => parts[`${text} in the menu`] ??= h("button", { type: "button", className, onclick: () => { parts.more.focus(); onclick(); } }, ui.icon(icon), text);
    if (!parts.title) {
      for (const name of ["title", "people", "acts"]) parts[name] = h("div", { className: name });
      parts.file = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/avif", hidden: true, onchange: () => { if (parts.file.files[0]) this.addPicture(parts.file.files[0]); parts.file.value = ""; } });
      parts.more = tool("More", "more");
      // By its id, because a menu that is moved in the page forgets a button that was handed to it.
      parts.more.id = "more";
      parts.menu = h("ui-menu", { className: "menu", align: "end", for: "more" });
      // On a phone what has no room as a drawing is in here. The menu goes by "hidden" alone when it looks for the next item.
      parts.menu.addEventListener("beforetoggle", () => { const roomy = !!parts.acts.querySelector(".wide")?.checkVisibility?.(); for (const el of parts.menu.querySelectorAll(".narrow")) el.hidden = roomy; });
    }

    // Where one is: the document, and which version of it.
    arrange(parts.title, ...[!alone && i?.folder && h("small", { className: "ui-soft ui-small", textContent: spaced(i.folder) }), h("h2", { className: "ui-title", textContent: i ? i.title || this.name : this.name, title: i?.title || this.name })]);
    const versions = drafts.map((d) => d.name).join(" ");
    if (parts.versions !== versions) { // not at every drawing, because somebody may have it open
      parts.versions = versions;
      parts.pick = drafts.length ? h("select", { className: "ui-input version", label: "Version", onchange: () => go(parts.pick.value === "main" ? this.name : `${this.name}@${parts.pick.value}`) },
        h("option", { value: "main", textContent: "Main document" }), drafts.map((d) => h("option", { value: d.name, textContent: `Draft: ${d.name}` }))) : null;
      if (parts.pick) parts.pick.value = this.draft;
    }
    // The one thing that finishes a draft keeps its word.
    const merge = i && isDraft && !i.merged && edits && (parts.merge ??= action("Merge…", "main", { className: "ui-button ui-main merge", onclick: () => togglePanel("merge") }));
    if (merge) merge.ariaPressed = String(panel === "merge");

    // Who else is here.
    const face = (p) => {
      const doing = p.kind === "person" ? "looking" : p.tool === "artifact_wait" ? "waiting" : ["artifact_read", "artifact_grep"].includes(p.tool) ? "reading" : "working";
      const about = `${p.name}${p.for ? ` for ${p.for}` : ""}, ${doing}`;
      const el = h("span", { className: `face ${p.kind} ${doing}`, role: "img", tabIndex: 0, label: about, data: { about } }, h("ui-avatar", { name: p.name, kind: p.kind === "person" ? "person" : "agent" }));
      el.style.setProperty("--who", ui.colorOf(p.name));
      return el;
    };
    const others = people.filter((p) => p.kind !== "person" || p.name !== me).sort((a, b) => (a.kind === "person") - (b.kind === "person")), most = others.length > 4 ? 3 : 4;
    const here = JSON.stringify(others.map((p) => [p.name, p.for, p.kind, p.tool]));
    if (parts.here !== here) {
      parts.here = here;
      const rest = others.slice(most).map((p) => p.name).join(", ");
      parts.people.replaceChildren(...others.slice(0, most).map(face), ...(rest ? [h("span", { className: "face rest", role: "img", tabIndex: 0, label: `Also here: ${rest}`, data: { about: rest }, textContent: `+${others.length - most}` })] : []));
    }

    // What one does all the time is a drawing, and what one does now and then is in the menu, with its name. On a phone more goes there.
    const compares = () => { this.compare(!this.comparing); this.refresh(); this.drawBar(); };
    const undoes = this.canEdit && tool("Undo", "undo", () => this.undo(), { about: "Undo your last change" });
    const roomy = [typeOf(i?.type)?.presents && ["Present", "play", () => this.presentation(true)],
      this.canCompare && ["What changed", "changed", compares, { pressed: this.comparing }],
      i && ["History", "history", () => togglePanel("history"), { pressed: panel === "history" }]].filter(Boolean);
    const rest = [this.canEdit && typeOf(i.type)?.pictures && item("Add picture", "picture", () => parts.file.click()),
      i && !isDraft && edits && item("New draft", "edit", () => togglePanel("draft")),
      i && !isDraft && !alone && edits && item("Move…", "folder", () => togglePanel("place"))].filter(Boolean);
    const removes = i && !i.merged && (atLeast(i.role, "manage") || (isDraft && edits)) && item("Delete…", "trash", () => this.delete(), "ui-danger");
    arrange(parts.menu, roomy.map(([name, icon, onclick]) => item(name, icon, onclick, "narrow")), rest, removes && rest.length > 0 && (parts.line ??= h("hr")), removes);
    parts.more.classList.toggle("narrow", !rest.length && !removes); // then there is only something in it on a phone
    const wide = roomy.map(([name, icon, onclick, more]) => tool(name, icon, onclick, { ...more, className: "wide" }));
    arrange(parts.acts, wide.slice(0, -1), undoes, wide.at(-1),
      i && chat && tool("Chat", "chat", () => { if (this.talking) { closePanel(); this.drawBar(); } else this.chat(); }, { pressed: this.talking, className: "talk-to" }),
      parts.menu.childElementCount > 0 && [parts.more, parts.menu]);
    arrange(this.bar, !alone && folds, parts.title, parts.pick, merge, parts.people, parts.acts, parts.file);
    const say = [];
    let mine = false; // the change that made the version on show. By name, so the server has the last word
    if (this.up === false) say.push("Not connected. Trying again. What you change now is sent when the connection is back.");
    if (this.at !== null) { const e = i.history.find((x) => x.seq === this.at); say.push(this.comparing ? `What has changed since ${e.who}'s change on ${when(e.ts)}.` : `An earlier version: after ${e.who}'s change on ${when(e.ts)}.`);
      mine = (e.chat ? e.for === me : e.who === me && !e.for) && e.tool !== "artifact_create" && e.undone === undefined && !i.history.some((x) => x.undone === e.seq); }
    else if (this.effect) say.push(...this.sayEffect());
    else if (isDraft && i) say.push(i.merged ? "This draft has been merged. It can't be changed any more." : "This is a draft. Nothing here is in the main document until you merge it.");
    this.notice.hidden = !say.length;
    this.notice.classList.toggle("ui-is-wait", this.up === false);
    const back = async () => {
      const { at } = this;
      this.show(null);
      const done = await this.ask({ t: "restore", at });
      toast(done.ok ? "Restored. The version before it is still in the history." : done.text, !done.ok);
    };
    this.notice.replaceChildren(ui.icon(this.up === false ? "refresh" : "info"), h("span", { className: "ui-grow", textContent: say.join(" ") }), ...(this.at === null ? [] : [action("Back to now", "", { onclick: () => this.show(null) }), ...(edits && !i.merged ? [mine && action("Undo this change", "", { onclick: async () => { const { at } = this; this.show(null); await this.undo(at); } }), action("Restore this version", "", { onclick: back })].filter(Boolean) : [])]));
  }

  /** What the comparison with main can't show by itself. */
  sayEffect() {
    const { why, conflicts, problem, changes } = this.effect;
    if (why) return [`This draft can't be compared with the main document at the moment: ${why}`];
    return [Object.values(changes).some(Boolean) || conflicts ? "What merging this draft would change in the main document as it is now." : "Merging this draft would change nothing in the main document.",
      conflicts && `${conflicts === 1 ? "One thing was" : `${conflicts} things were`} changed on both sides and ${conflicts === 1 ? "is" : "are"} shown as in main, until somebody decides in Merge.`,
      problem && `It can't be merged as it is: ${problem}`].filter(Boolean);
  }

  /** The conversation about this document. It goes on while the panel is closed, and starts anew when the page does. */
  get talk() { return Talk.about.get(this.address); }
  get talking() { return !!this.talk?.showing; }
  chat(focus = true) {
    if (!this.talk) Talk.about.set(this.address, new Talk());
    this.talk.open(focus);
    this.drawBar();
  }

  drawPanel() {
    if (!panel || !this.info) return;
    if (panel === "history") this.drawHistory();
    else if (panel === "draft") this.drawNewDraft();
    else if (panel === "place") this.drawPlace();
    else if (panel === "merge" && this.info.merged) closePanel();
  }

  drawHistory() {
    const last = this.info.history.at(-1)?.seq;
    const rows = [...this.info.history].reverse().map((e) => {
      const what = e.tool === "artifact_create" ? "Created it" : e.tool === "artifact_merge" ? `Merged the draft "${e.draft}"${e.what && `: ${e.what}`}` : e.undone !== undefined ? `Took back an earlier change: ${e.what}` : e.tool === "artifact_upgrade" ? `Brought it up to version ${e.version} of its type` : e.tool === "artifact_restore" ? `Went back to an earlier version: ${e.what}` : e.tool === "picture" ? "Added a picture" : e.tool === "typed" ? "Typed in the text" : e.kind === "app" ? `Used the app: ${e.what}` : e.what || "Changed it";
      const current = this.at === null ? e.seq === last : e.seq === this.at;
      return h("li", {}, h("button", { type: "button", className: "ui-item", ariaCurrent: String(current), onclick: () => this.show(e.seq === last ? null : e.seq) }, h("ui-avatar", { name: e.who, kind: e.kind === "agent" ? "agent" : "person" }),
        h("span", { className: "ui-item-text" }, h("b", { textContent: e.for ? `${e.who} for ${e.for}` : e.who }), h("span", { textContent: what }), h("small", { textContent: when(e.ts) }))));
    });
    fillPanel("History", h("p", { className: "ui-soft", textContent: "Pick a change to see the document as it was right after it." }), h("ol", { className: "ui-list history" }, rows),
      this.info.more && h("div", {}, action("Show earlier changes", "", { onclick: () => this.socket.send({ t: "history", at: this.info.history[0].seq, command: newId() }) })));
  }

  /** Asks first. If somebody else deletes it meanwhile, the question goes too, see close(). */
  delete() {
    const main = this.draft === "main";
    return ui.ask({ title: main ? `Delete “${this.info.title || this.name}”?` : `Delete the draft “${this.draft}”?`, text: `It disappears for everybody. For 30 days, ${main ? "somebody who manages it" : "you"} can ask an agent to bring it back.`, yes: "Delete", danger: true, className: "leaving",
      run: async () => { const done = await this.ask({ t: "delete" }); if (!done.ok) throw new Error(done.text); } });
  }

  drawPlace() {
    if ($("place")) return; // somebody is typing in it
    const [path, all] = folderField("place", this.info.folder ?? "");
    const form = h("form", { className: "ui-stack", onsubmit: async (e) => {
      e.preventDefault();
      const done = await net.place(this.name, path.value).catch(() => ({ ok: false, text: "Not connected. Try again in a moment." }));
      if (!done.ok) return toast(done.text, true);
      if (open === this && panel === "place") { closePanel(); this.drawBar(); }
    } }, field("Folder", offer(path), null, all), h("div", {}, action("Move", "main", { type: "submit" })));
    fillPanel("Move to a folder", h("p", { textContent: "Write its path, with / between a folder and one inside it. A folder that isn't there yet is made. Leave it empty for the top level. Everybody finds the document there, and links to it go on working." }), form);
    path.focus();
  }

  drawNewDraft() {
    if ($("draftname")) return;
    const name = h("input", { id: "draftname", className: "ui-input", autocomplete: "off", placeholder: "shorter-intro", pattern: "[a-z0-9][a-z0-9-]*", required: true, maxLength: 40 });
    const form = h("form", { className: "ui-stack", onsubmit: async (e) => {
      e.preventDefault();
      const done = await this.ask({ t: "fork", draft: name.value });
      if (done.ok) go(`${this.name}@${name.value}`); else toast(done.text, true);
    } }, field("Name", name, "In lower case, with hyphens."), h("div", {}, action("Make the draft", "main", { type: "submit" })));
    fillPanel("New draft", h("p", { textContent: "A draft is a copy to work on without touching this document. Agents reach it under its own name. Merge it when it is ready, or leave it." }), form);
    name.focus();
  }

  async drawMerge(answers = {}) {
    fillPanel("Merge into the main document", h("p", { className: "ui-working", textContent: "Comparing" }));
    const done = await this.ask({ t: "merge", commit: false });
    if (panel !== "merge") return;
    if (!done.merge) return fillPanel("Merge into the main document", h("p", { textContent: done.text }));
    const { changes, blended, conflicts, problem, recheck } = done.merge;
    const parts = [["edited", changes.set], ["added", changes.insert], ["moved", changes.move], ["deleted", changes.delete]].filter(([, n]) => n).map(([w, n]) => `${n} ${w}`);
    const button = action("Merge", "main", { onclick: async () => {
      button.disabled = true;
      const merged = await this.ask({ t: "merge", commit: true, answers });
      if (merged.ok) { toast("Merged."); go(this.name); } else { toast("Something changed in the meantime. Look again.", true); this.drawMerge(); }
    } });
    const ready = () => { button.disabled = !!problem || conflicts.some((c) => !answers[c.key]); };
    const plain = (text) => { const t = h("template"); t.innerHTML = text ?? ""; return t.content.textContent.trim().replace(/\s*\n\s*/g, " · ") || text; };
    const choice = (c, side, label) => {
      const id = `${side}-${c.key}`;
      const input = h("input", { type: "radio", name: c.key, id, checked: answers[c.key] === side, onchange: () => { answers[c.key] = side; ready(); } });
      return h("label", { className: "ui-check", htmlFor: id }, input, h("span", {}, h("b", { textContent: label }), h("span", { textContent: c[side] === null ? "Deleted" : plain(c[side]) })));
    };
    ready();
    fillPanel("Merge into the main document",
      h("p", { textContent: parts.length ? `Fits without a problem: ${parts.join(", ")}.` : conflicts.length ? "Nothing merges by itself." : "The draft changes nothing." }),
      blended.length > 0 && h("section", { className: "ui-stack" }, h("h3", { className: "ui-title", textContent: "Both changed, in different words. Read these:" }), blended.map((b) => h("blockquote", { className: "quote", textContent: plain(b.text) }))),
      conflicts.length > 0 && h("section", { className: "ui-stack" }, h("h3", { className: "ui-title", textContent: conflicts.length === 1 ? "One thing to decide" : `${conflicts.length} things to decide` }),
        conflicts.map((c) => h("fieldset", { className: "ui-group-of" }, h("legend", { textContent: c.property === "place" ? "Moved to two places" : c.property === "deleted" ? "Deleted on one side, changed on the other" : c.property === "#text" ? "Both rewrote this" : `Both changed "${c.property}"${/^[A-Z]+\d+$/.test(c.node) ? ` of ${c.node}` : ""}` }),
          c.base !== null && h("p", { className: "ui-soft", textContent: `Before: ${plain(c.base)}` }), choice(c, "main", "Keep main"), choice(c, "draft", "Take the draft")))),
      recheck.map((r) => h("p", { textContent: r })),
      problem && h("p", { className: "ui-bad", textContent: `It can't be merged as it is: ${problem}` }),
      h("div", {}, button));
  }
}

// ---- The chat ----
// There is no agent in here. This is only where people talk to one: what somebody writes goes out, with the document and
// what they have selected, and what comes back is shown. It goes to the page around this one if that has brought an agent,
// and otherwise to the server, if that has one. An agent changes documents with its own tools and its own pass, so whatever
// it does arrives like any other change. Nothing that is said here changes anything. With nobody to talk to, none of this shows.
/** { name, problem, ask(run, request, before), stop(run) } */
let chat = null;
const around = framed ? (asked.get("agent") ?? "").trim().slice(0, 60) : "";
if (around) chat = {
  name: around,
  ask(run, request) { embedder.tell({ artifacts: "agent", run, request }); },
  stop(run) { embedder.tell({ artifacts: "agent-stop", run }); },
}; else if (asked.get("chat") !== "0" && !chatsAt) Promise.resolve(net.chat?.()).then((found) => {
  if (typeof found?.name !== "string") return;
  const runs = new Map();
  chat = {
    name: found.name.slice(0, 60), problem: found.problem, own: true,
    async ask(run, request, before) {
      const stop = new AbortController();
      runs.set(run, stop);
      try {
        for await (const event of net.ask({ ...request, before }, stop.signal)) Talk.hear({ run, event });
        Talk.hear({ run, end: true });
      } catch (e) { Talk.hear({ run, end: true, error: String(e?.message ?? e) }); } finally { runs.delete(run); }
    },
    stop(run) { runs.get(run)?.abort(); },
  };
  open?.drawBar();
}, () => { /* then there is none */ });

class Talk {
  /** By the address of the document. One that is to make a document gets its place here when the document is there. */
  static about = new Map();
  /** The last one that asks for a new document, until that is there. */
  static fresh = null;
  static runs = new Map();
  static hear({ run, event, end, error }) {
    const talk = Talk.runs.get(run);
    if (!talk) return; // stopped, or never asked
    if (end) talk.end(run, typeof error === "string" ? error : null); else if (event && typeof event === "object") talk.take(event);
  }

  constructor() {
    this.id = newId();
    this.run = null;
    /** What was said, for a server that keeps nothing. */
    this.before = [];
    this.answer = "";
    this.log = h("ui-log", { className: "talk" });
    this.log.label = "Chat";
    this.about = h("div", { className: "about", slot: "about", hidden: true });
    this.words = h("textarea", { label: `Message to ${chat.name}`, placeholder: "What should change?" });
    // Enter, Shift and Enter, Send and Stop are the composer's.
    this.write = h("ui-composer", { slot: "footer" }, this.about, this.words);
    this.write.addEventListener("ui-send", (e) => this.send(e.detail.text));
    this.write.addEventListener("ui-stop", () => this.stop());
  }
  /** The document this is about, when it is the one on show. */
  get here() { return open?.talk === this && open.info ? open : null; }
  open(focus = true) {
    panel = "agent";
    const { name, problem, own } = chat;
    if (!this.log.childElementCount) this.log.append(this.hint = problem ? h("p", { className: "ui-bad", textContent: problem })
      : h("p", { className: "ui-soft", textContent: own ? `${name} answers here. What you ask for is changed in the document right away, and Undo takes it back.` : `${name} answers here.` }));
    if (!focus) $("panel").open = true; // without the keyboard, which show() would take along
    fillPanel("Chat", this.log, !problem && this.write);
    $("panel").flush = true; // the log scrolls by itself, and follows its end until somebody goes up to read
    drawList();
    this.drawAbout();
    if (focus) this.words.focus();
  }
  get showing() { return panel === "agent" && this.log.isConnected; }
  /** Adds something that was said or done, and returns the paragraph with its words. */
  line(kind, text) {
    const words = h("p", { className: { doing: "ui-working", note: "ui-soft", failed: "ui-bad" }[kind] ?? "", textContent: text });
    this.log.append(["mine", "theirs"].includes(kind) ? h("article", { className: `ui-message${kind === "mine" ? " ui-mine" : ""}` }, words) : words);
    return words;
  }

  /** People see what goes along with their words, and can leave it out. */
  drawAbout() {
    const selection = this.here?.selection;
    this.about.hidden = !selection;
    if (!selection) return this.about.replaceChildren();
    const { ids, text } = selection;
    this.about.replaceChildren(h("span", { className: "ui-grow", textContent: text ? `About “${text.length > 80 ? `${text.slice(0, 80)}…` : text}”` : `About ${ids.length === 1 ? `the part you are in (${ids[0]})` : `${ids.length} parts`}` }),
      action("Leave out", "plain", { onclick: () => { this.here.selection = null; this.drawAbout(); } }));
  }

  send(words) {
    const text = words.trim();
    if (!text || this.run) return;
    const { here } = this;
    this.options?.remove();
    this.hint?.remove(); this.hint = null;
    this.line("mine", text);
    this.log.toEnd();
    this.run = newId();
    this.said = null; this.quiet = true;
    Talk.runs.set(this.run, this);
    const info = here?.info;
    const before = this.before.slice(-40);
    this.before.push({ from: "person", text });
    this.busy(true);
    chat.ask(this.run, { conversation: this.id, text,
      document: info ? { address: here.address, type: info.type, title: info.title, version: here.at ?? info.seq } : null,
      selection: here?.selection ?? null }, before);
  }
  /** While an answer comes in word by word, a screen reader waits for all of it. */
  busy(on) { this.write.busy = on; if (!on) this.log.querySelectorAll("[aria-busy]").forEach((el) => el.removeAttribute("aria-busy")); }
  stop() {
    const { run } = this;
    if (!run) return;
    chat.stop(run);
    this.end(run, null, "Stopped.");
  }
  end(run, error, note) {
    Talk.runs.delete(run);
    if (this.run !== run) return;
    this.run = null;
    if (this.answer.trim()) this.before.push({ from: "agent", text: this.answer.trim() });
    this.answer = "";
    this.doing?.remove(); this.doing = null;
    if (error) this.line("failed", `It didn't work: ${error.slice(0, 500)}`); else if (note || this.quiet) this.line("note", note ?? "Done.");
    this.busy(false);
  }
  /** Something from the agent. Only ever shown as text. */
  take({ type, text, options, document: address }) {
    if (type === "text" && typeof text === "string") {
      this.quiet = false;
      this.answer += text;
      if (!this.said) {
        text = text.trimStart(); // a paragraph of its own already keeps its distance
        if (!text) return;
        this.said = this.line("theirs", "");
        this.said.parentNode.setAttribute("aria-busy", "true");
      }
      this.said.append(text);
      if (this.doing) this.log.append(this.doing);
    } else if (type === "activity" && typeof text === "string") {
      this.doing?.remove();
      this.doing = this.line("doing", text.slice(0, 200));
      this.said = null;
    } else if (type === "question" && typeof text === "string") {
      this.quiet = false;
      this.said = null;
      this.answer += `\n\n${text}`;
      this.line("theirs", text);
      const picks = (Array.isArray(options) ? options : []).filter((o) => typeof o === "string" && o).slice(0, 6);
      if (picks.length) this.log.append(this.options = h("div", { className: "ui-row" }, picks.map((o) => action(o, "", { onclick: () => this.send(o) }))));
      if (!this.showing) toast(`${chat.name} asks: ${text.slice(0, 200)}`);
    } else if (type === "open" && typeof address === "string" && /^[a-z0-9-]+(@[a-z0-9-]+)?$/.test(address)) {
      const { showing } = this;
      if (Talk.fresh === this) Talk.fresh = null;
      if (!Talk.about.has(address)) Talk.about.set(address, this);
      // Whoever has gone on to something else isn't pulled away from it.
      if (showing) { go(address); open.chat(); } else toast(`${chat.name} has made something: ${address}`);
    }
  }
}

// ---- The chat component, on a server that has it ----
// It is an element of its own, which floats over the viewer or stands beside it as a sidebar. This is all that the two know
// of each other: the viewer says who is there and what is open, and hears when a new document is there to show. What an
// agent changes arrives like any other change.
const chats = {
  box: null, label: undefined,
  /** Not for somebody who may only look, nor where the page around the viewer brings an agent of its own or says no. */
  async start() {
    if (!chatsAt || !net.mayChat || around || asked.get("chat") === "0" || !(await net.mayChat(chatsAt))) return;
    const script = h("script", { type: "module", src: `${chatsAt}/chat.js` });
    document.head.append(script);
    await customElements.whenDefined("chat-box");
    const box = document.createElement("chat-box");
    box.setAttribute("src", chatsAt);
    box.pass = async () => { const pass = await passes.get(); if (!pass) this.end(); return pass ?? ""; };
    box.context = () => this.open();
    box.addEventListener("chat-host", ({ detail: { chat, name, detail } }) => { if (name === "open") this.show(chat, detail?.document); });
    this.box = box;
    this.paint();
    document.body.append(box);
  },
  end() { this.box?.remove(); this.box = null; },
  paint() { if (theme === "light" || theme === "dark") this.box?.setAttribute("theme", theme); else this.box?.removeAttribute("theme"); },
  /** What goes along with a message: which document is open, and what is selected in it. People see the label, and can leave it out. */
  open() {
    if (!open?.info) return null;
    const { address, name, info, at, selection } = open, title = info.title || name;
    const about = !selection ? "" : selection.text ? `: “${selection.text.length > 60 ? `${selection.text.slice(0, 60)}…` : selection.text}”` : ", the part you are in";
    return { label: title + about, text: JSON.stringify({ artifact: address, type: info.type, title, version: at ?? info.seq, ...(selection && { selected: selection }) }) };
  },
  /** Something else may be open or selected. */
  look() { const label = this.open()?.label; if (label !== this.label) { this.label = label; this.box?.refresh(); } },
  /** A document that an agent has just made. Whoever has gone on to something else isn't pulled away from it. */
  show(chat, address) {
    if (typeof address !== "string" || !/^[a-z0-9-]+$/.test(address)) return;
    if (this.box.open && this.box.chat === chat && document.visibilityState === "visible") go(address); else toast(`A new document is there: ${address}`);
  },
};
chats.start().catch(() => { /* then there is none */ });

// ---- The side panel and messages ----
let panel = null;
function togglePanel(name) {
  if (panel === name) { closePanel(); open?.drawBar(); return; }
  panel = name;
  $("panel").replaceChildren();
  if (name === "merge") open.drawMerge(); else open.drawPanel();
  open.drawBar();
}
/** What is in it can come again while it is open. Then it stays where it was scrolled to, and the keyboard is left alone. */
function fillPanel(title, ...content) {
  const box = $("panel");
  document.body.classList.add("paneled");
  Object.assign(box, { heading: title, flush: false });
  const all = content.flat().filter(Boolean);
  // Whatever is in the chat's panel takes all the room there is, and the rest stands in one column.
  if (all[0]?.localName === "ui-log") box.replaceChildren(...all); else box.replaceChildren(h("div", { className: "ui-stack" }, all));
  // On a narrow screen the list lies over everything, also over this.
  if (shell.narrow && shell.dataset.side === "open") shell.toggle();
  if (!box.open) box.show();
}
/** The keyboard goes back to where it was before the panel opened. */
function closePanel() { const was = panel; panel = null; $("panel").close(); $("panel").replaceChildren(); document.body.classList.remove("paneled"); if (was === "new" || was === "folder") drawList(); }
$("panel").addEventListener("ui-close", () => { if (panel) { closePanel(); open?.drawBar(); } }); // its own button, or Escape

const toast = (text, bad = false) => { ui.toast(text, { tone: bad ? "bad" : undefined }); };

setInterval(() => { drawList(); open?.drawBar(); }, 20_000);
if (alone) go(asked.get("doc"));
else {
  if (!asked.get("doc")) shell.folded = false; // then there is only the list to look at
  if (asked.get("doc")) go(asked.get("doc")); else drawHome();
  shelf.line = net.list((m) => {
    if (m.t === "list") { me = m.me ?? me; if (mayCreate !== (m.create === true)) { mayCreate = m.create === true; if (home && !open) drawHome(); } }
    shelf.hear(m);
    if (m.t === "doc" || m.t === "gone") drawListSoon(); else drawList();
  }, (why) => { Object.assign(shelf, { line: null, ready: true, counts: new Map(), inside: new Map(), words: "", found: null }); drawList(); if (!open) say(why); });
  drawList();
  if (!open && shell.narrow) shell.toggle();
}
window.artifactViewer = { go, get open() { return open; } };
}
