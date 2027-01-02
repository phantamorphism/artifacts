// The viewer: a list of documents, and one of them in a sandboxed frame with its people, history and drafts.
// Everything it shows comes from documents or other users, so it only ever sets text, never markup.
//
// The document is the one sheet of paper. The list, the chat and the history lie on the ground around it. Color means that
// somebody is there: you are blue, an agent is orange, and everybody else has their own. What it is made of is Palette's:
// the shell, menus, dialogs, tabs, tips and toasts. scripts/web.mjs puts all of it into one file.
import { ask as dialog, find, h, icon, defineIcons, toast as toasted } from "@phantamorphism/palette";
import { agent } from "./parts/agent.js";
import { arrange } from "./parts/arrange.js";
import { showConnections } from "./parts/connections.js";
import { deletedNews, showDeleted } from "./parts/deleted.js";
import { FONTS, useFonts } from "./parts/fonts.js";
import { Parts, placesIn, unmarked } from "./parts/in-place.js";
import { kindCards } from "./parts/kinds.js";
import { Sharing } from "./parts/sharing.js";
import "./parts/icons.js";
import { fetchPass, signOut, signsIn } from "./parts/sign-in.js";

const $ = (id) => document.getElementById(id);
/** The types this server has: name, label, about, icon, preview, presents, compares, pictures, starter, enter. The viewer knows none by itself. */
const TYPES = JSON.parse(document.documentElement.dataset.types ?? "[]");
const typeOf = (name) => TYPES.find((t) => t.name === name);
defineIcons(Object.fromEntries(TYPES.filter((t) => t.icon).map((t) => [`type-${t.name}`, t.icon])));
const typeIcon = (name) => (typeOf(name)?.icon ? `type-${name}` : "page");
const shell = $("shell");
/** As narrow as where the shell shows one part at a time. */
const phone = matchMedia("(max-width: 719.98px)");
const MAC = /Mac|iP(hone|ad)/.test(navigator.platform), CMD = MAC ? "⌘" : "Ctrl ";
useFonts();

let me = "";
/** What the server calls the reader in this document, beside everything that is theirs: see isMe. */
let mine;
let mayCreate = false;
let mayDelete = false; // whether there can be anything that the reader may bring back
/** Whether the reader may see which agents are connected in their name. Not with a pass that is limited, such as a guest's. */
let hasAgents = false;
let open = null; // the document on the stage

/** A button that is only a drawing. Its name shows under it for the mouse and the keyboard, and is read out. */
const tool = (drawing, name, onclick, { keys, pressed, tip = name, cls = "", ...rest } = {}) => h("button", { type: "button", class: `ui-button ui-plain ui-only ${cls}`, "aria-label": name, "data-ui-tip": tip, "data-ui-keys": keys, "aria-pressed": pressed, onclick, ...rest }, icon(drawing));
const caret = () => h("i", { class: "caret" });
/** Draws something again only when what it says is different. Whoever has the keyboard on a part with a data-key keeps it. */
function redraw(el, says, make) {
  const key = JSON.stringify(says);
  if (el.drawn === key) return;
  el.drawn = key;
  const at = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  el.replaceChildren(...[make()].flat(Infinity).filter(Boolean));
  if (at) [...el.querySelectorAll("[data-key]")].find((b) => b.dataset.key === at)?.focus({ preventScroll: true });
}

// ---- Who somebody is, and when ----
const WHO = [1, 4, 5, 7, 8, 6]; // Palette has eight. Two of them are close to "you" and "an agent"
/** Whether this is the reader, or something that they did themselves. Not by the name: another may have the same, and theirs may have changed. */
const isMe = (p) => p.by !== undefined && p.by === mine && !p.for;
const hueOf = (p) => (p.kind === "agent" || p.chat ? "var(--ui-agent)" : isMe(p) ? "var(--ui-focus)" : `var(--ui-who-${WHO[[...p.name ?? p.who].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7) % WHO.length]})`);
/** The same for the frame of a document, which has none of this page's styles. */
const inFrame = (hue) => getComputedStyle(document.documentElement).getPropertyValue(hue.slice(4, -1)).trim();
const named = (p) => (isMe(p) ? "You" : p.name ?? p.who);
const whom = (e) => (e.for ? (e.by === mine ? "you" : e.for) : null);
/** Round for a person. An agent has its own drawing. */
function face(p, { big = false, working = false, ...rest } = {}) {
  return h("span", { class: `face ${p.kind === "agent" || p.chat ? "is-agent" : "is-person"}${big ? " big" : ""}`, style: { "--who": hueOf(p) }, ...rest },
    p.kind === "agent" || p.chat ? agent({ working }) : h("span", { "aria-hidden": true }, [...named(p).trim()][0]?.toUpperCase() ?? "?"));
}
const date = (ts) => new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const clock = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const day = (ts) => { const days = Math.round((new Date(new Date().toDateString()) - new Date(new Date(ts).toDateString())) / 864e5); return days === 0 ? "Today" : days === 1 ? "Yesterday" : new Date(ts).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }); };
const when = (ts) => `${day(ts)}, ${clock(ts)}`;
const ago = (ts, long = false) => {
  const m = Math.round(Math.max(0, Date.now() - ts) / 60000), [n, short, word] = m < 60 ? [m, "m", "minute"] : m < 1440 ? [Math.round(m / 60), "h", "hour"] : [Math.round(m / 1440), "d", "day"];
  return m < 1 ? (long ? "just now" : "now") : m > 7 * 1440 ? (long ? `on ${date(ts)}` : date(ts)) : long ? `${n} ${word}${n === 1 ? "" : "s"} ago` : `${n}${short}`;
};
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
const bare = asked.get("bar") === "0";
document.body.classList.toggle("bare", bare);
/** What the page around this one says, and otherwise what somebody chose here. Neither: as the device has it. */
let given = asked.get("theme"), chosen = null;
try { chosen = localStorage.getItem("theme"); } catch { /* then it is as the device has it */ }
const isTheme = (t) => t === "light" || t === "dark";
const themeNow = () => (isTheme(given) ? given : isTheme(chosen) ? chosen : null);
const paint = () => { const now = themeNow(); if (now) document.documentElement.dataset.theme = now; else delete document.documentElement.dataset.theme; };
paint();
function repaint() { paint(); chats.paint(); open?.post({ artifact: "theme", theme: themeNow() }); }
function choose(theme) { chosen = theme; try { if (theme) localStorage.setItem("theme", theme); else localStorage.removeItem("theme"); } catch { /* then only for now */ } repaint(); }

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
  if (m.artifacts === "theme") { given = m.theme; repaint(); drawList(); }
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
    if (framed) this.now = await embedder.ask(); else if (this.first && this.runsOut(this.first) > Date.now()) this.now = this.first; else this.now = signsIn ? await fetchPass() : null;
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

// ---- The connection. A recording can put its own in place of this one. ----
const live = {
  /** Keeps a socket open until closed: again when it drops, and with a new pass before the old one runs out. onEnd: it won't come back, and why. */
  connect(doc, onMessage, onState, onEnd) {
    let socket = null, closed = false, wait = 500, refused = 0, timer = 0;
    const finish = (why) => { closed = true; clearTimeout(timer); onEnd(why); };
    const start = async () => {
      const pass = await passes.get();
      if (closed) return;
      if (pass === undefined) { onState?.(false); timer = setTimeout(start, wait); wait = Math.min(wait * 2, 8000); return; }
      if (!pass) return finish(signsIn && !framed ? "You aren't signed in." : "This page needs a pass. Open it again from where you came from.");
      const url = new URL(`${base}/live${doc ? `?doc=${encodeURIComponent(doc)}` : ""}`, location.href);
      url.protocol = url.protocol.replace("http", "ws");
      const next = new WebSocket(url, ["artifacts", pass]);
      let over = false;
      const ended = ({ code, reason, wait: seconds }) => {
        if (over || closed) return;
        over = true;
        next.close();
        const opened = next === socket;
        if (!opened && socket) return; // the one before it is still there
        socket = null;
        if (code === 4403 || code === 4404) return finish(reason);
        if (code === 4401) { passes.now = null; start(); return; }
        onState?.(false);
        if (code === 4429) { // the pass is good, only the next moment isn't
          toast(`That was too much in a short time. This connects again by itself in ${seconds ?? 10} seconds.`, true);
          timer = setTimeout(start, (seconds ?? 10) * 1000);
          return;
        }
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
  connections() { return this.call("GET", "connections"); },
  endConnection(id) { return this.call("DELETE", `connections/${id}`); },
  place(name, folder) { return this.call("PATCH", `documents/${name}`, { folder }); },
  /** Who a document is shared with, with the log of that. Only for those who manage it. */
  sharing(name, before) { return this.call("GET", `documents/${name}/sharing${before ? `?before=${before}` : ""}`); },
  share(name, access) { return this.call("PATCH", `documents/${name}`, { access }); },
  /** Who has signed in here with exactly this name. */
  called(name, text) { return this.call("GET", `documents/${name}/people?called=${encodeURIComponent(text)}`); },
  /** A document or, with name@draft, a draft that was deleted in the last 30 days. */
  bringBack(address) { return this.call("POST", `documents/${address}/restore`, {}); },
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
  /** Whoever waits for an answer: what was asked to the one who takes it. */
  asking: new Map(),

  ask(path, more = false) {
    const known = this.inside.get(path);
    if (known?.asked) return;
    const last = more && known ? known.last : null;
    this.inside.set(path, { docs: new Map(), more: false, ...known, asked: !!this.line?.send({ t: "folder", folder: path, ...(last && { after: last }) }) });
  },
  /** Resolves with the answer, or null when there is none. Of two questions of a kind only the later one gets one. */
  question(m) {
    this.asking.get(m.t)?.done(null);
    return new Promise((resolve) => {
      const mine = { words: m.search, first: !m.after, done: (found) => { clearTimeout(timer); if (this.asking.get(m.t) === mine) this.asking.delete(m.t); resolve(found); } };
      const timer = setTimeout(() => mine.done(null), 8000);
      this.asking.set(m.t, mine);
      if (!this.line?.send(m)) mine.done(null);
    });
  },
  answer(to, m) { const asked = this.asking.get(to); if (asked?.words === m.search && asked.first === m.first) asked.done(m); },
  /** Looks in all documents, not only in those that are in the list already: { docs, more }. */
  search(words) { return this.question({ t: "search", search: words }); },
  /** What the reader may bring back, the last deleted first: { items, more }. */
  deleted(words, after) { return this.question({ t: "deleted", search: words, ...(after && { after }) }); },
  toggle(path, on = !this.open.has(path)) {
    if (on) { this.open.add(path); if (!this.inside.has(path)) this.ask(path); } else this.open.delete(path);
    this.at = on ? path : parentOf(path);
  },
  /** Opens every folder on the way to a document. */
  reveal(path) { for (let p = path; p; p = parentOf(p)) this.toggle(p, true); this.at = path; },

  hear(m) {
    if (m.t === "list") {
      const first = !this.ready;
      this.ready = true;
      this.counts = new Map(m.folders.map(({ path, documents }) => [path, documents]));
      this.take("", m, true);
      // After a lost connection: what is on show is asked for again, and stays until the answer is here.
      for (const [path, known] of [...this.inside]) if (path) { if (this.open.has(path)) { known.asked = false; this.ask(path); } else this.inside.delete(path); }
      // The first time, a few folders stand open. With many of them that would be a long way to the last one.
      const tree = this.tree(), tops = first ? tree.get("").folders : [], { at } = this;
      if (tops.length <= 6) for (const path of tree.size <= 9 && first ? [...tree.keys()].filter(Boolean) : tops) this.toggle(path, true);
      this.at = at;
    } else if (m.t === "folder") this.take(m.folder, m, m.first);
    else if (m.t === "found") this.answer("search", m);
    else if (m.t === "deleted") this.answer("deleted", m);
    else if (m.t === "deletions") deletedNews();
    else if (m.t === "doc" || m.t === "gone") {
      const { doc, was = null } = m;
      if (was !== null) { this.count(was, -1); this.inside.get(was)?.docs.delete(doc?.name ?? m.name); }
      if (doc) { this.count(doc.folder, 1); this.inside.get(doc.folder)?.docs.set(doc.name, doc); }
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

/** The parts of the list that stay when what is in it is drawn again. */
let pane = null;
function drawPane() {
  const themes = [["light", "Light", "sun"], ["dark", "Dark", "moon"], [null, "Like this device", "device"]];
  const you = h("button", { type: "button", class: "ui-item", id: "you" }, h("span", { class: "ui-item-text" }, "You"), h("ui-icon", { name: "more" }));
  const agents = h("button", { type: "button", onclick: () => openAgents() }, icon("agents"), "Connected agents"), leave = !framed && signOut();
  const menu = h("ui-menu", { for: "you" }), colors = h("div", { role: "group", "aria-label": "Colors" }, themes.map(([theme, name, drawing]) => h("button", { type: "button", "aria-checked": theme === (isTheme(chosen) ? chosen : null), onclick: (e) => {
    choose(theme);
    for (const b of colors.querySelectorAll("button")) b.setAttribute("aria-checked", String(b === e.currentTarget));
  } }, icon(drawing), name)));
  // The colors aren't there when the page around this one has decided on them. With nothing else there either, it is only a name.
  const offer = () => { arrange(menu, hasAgents && agents, !isTheme(given) && colors, leave); you.disabled = !menu.childElementCount; };
  const bin = h("button", { type: "button", class: "ui-item", id: "deleted", onclick: () => bringBackFrom() }, icon("trash"), h("span", { class: "ui-item-text" }, "Deleted"));
  pane = { bin, offer, make: tool("create", "New document", () => makeNew()), body: h("div", { class: "shelf" }), you, menu, foot: h("footer", {}, bin, you, menu),
    head: h("header", {}, h("h1", {}, "Artifacts"), tool("search", "Search", () => search(), { keys: `${CMD}K` })), fold: tool("side", "Hide the list", null, { keys: "[", cls: "wide", "data-ui-fold": "" }) };
  pane.head.append(pane.fold);
  $("list").replaceChildren(pane.head, pane.body, pane.foot);
  // On a phone the shell puts the list away when something in it is pressed. Only a document leads away from it.
  $("list").onclick = (e) => { if (e.target.closest("button.ui-item")) e.stopPropagation(); };
}
const openAgents = () => showConnections({ list: () => net.connections(), end: (id) => net.endConnection(id), ago });
/** Loads the next page when its button comes into view, where the browser can tell. */
const nearing = window.IntersectionObserver ? new IntersectionObserver((seen) => seen.forEach((e) => { if (e.isIntersecting) e.target.click(); }), { rootMargin: "300px" }) : null;

function drawList() {
  if (alone) return;
  if (!pane) drawPane();
  nearing?.disconnect();
  const link = (address, ...inside) => h("a", { class: "ui-item", href: `#doc=${address}`, "aria-current": open?.address === address ? "page" : null, "data-key": `d:${address}`, onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); go(address); } }, inside);
  const row = (d) => h("li", {}, link(d.name, icon(typeIcon(d.type)), h("span", { class: "ui-item-text" }, d.title || d.name), h("small", { title: `${d.by}, ${ago(d.updated, true)}` }, ago(d.updated))),
    // The drafts of the one that is open. Of the others, a row each would only be in the way.
    open?.name === d.name && d.drafts.length > 0 && h("ul", { class: "ui-list inside" }, d.drafts.map((draft) => h("li", {}, link(`${d.name}@${draft}`, icon("branch"), h("span", { class: "ui-item-text" }, draft), h("span", { class: "ui-unseen" }, "draft"))))));
  const tree = shelf.tree(), { total } = tree.get("");
  const rows = (path) => {
    const here = shelf.inside.get(path);
    if (!here) return [];
    const more = here.more && h("button", { type: "button", class: "ui-item more", "data-key": `m:${path}`, onclick: () => { shelf.ask(path, true); } }, "Show more");
    if (more) nearing?.observe(more);
    return [...[...here.docs.values()].sort((a, b) => b.updated - a.updated).map(row), more && h("li", {}, more)];
  };
  const fold = (path, cls, ...inside) => h("button", { type: "button", class: cls, "aria-expanded": shelf.open.has(path), "data-key": `f:${path}`, onclick: () => { shelf.toggle(path); drawList(); } }, inside, caret(), !shelf.open.has(path) && h("small", {}, String(tree.get(path).total)));
  const tools = (path) => mayCreate && [tool("more", `Move or rename ${spaced(path)}`, () => moveFolder(path), { tip: "Move or rename", "data-key": `e:${path}` }), tool("plus", `New document in ${spaced(path)}`, () => makeNew(path), { tip: "New document here", "data-key": `n:${path}` })];
  const waits = (path) => { const here = shelf.inside.get(path); return !here?.docs.size && here?.asked && h("li", { class: "ui-label" }, "Loading…"); };
  const under = (path) => [...rows(path), waits(path), ...tree.get(path).folders.map((sub) => h("li", {}, h("div", { class: "sub" }, fold(sub, "ui-item", icon("folder"), h("span", { class: "ui-item-text" }, leafOf(sub))), tools(sub)), shelf.open.has(sub) && h("ul", { class: "ui-list inside" }, under(sub))))];
  const some = !shelf.ready ? "Connecting…" : total ? null : mayCreate ? "No documents yet." : "No documents yet. Ask an agent to create one.";
  const loose = rows("");

  // Whoever goes through the list with the keyboard stays where they are, and so does what one sees of it.
  const key = pane.body.contains(document.activeElement) ? document.activeElement.dataset.key : null, top = pane.body.scrollTop;
  pane.body.replaceChildren(...(some ? [h("p", { class: "ui-label" }, some)] : [
    ...tree.get("").folders.map((path) => h("section", { class: "group" }, h("div", { class: "ui-label" }, fold(path, "fold", h("span", { class: "ui-item-text" }, path)), tools(path)), shelf.open.has(path) && h("ul", { class: "ui-list" }, under(path)))),
    ...(loose.length ? [h("section", { class: "group" }, h("ul", { class: "ui-list" }, loose))] : [])]));
  pane.body.scrollTop = top;
  if (key) [...pane.body.querySelectorAll("[data-key]")].find((el) => el.dataset.key === key)?.focus({ preventScroll: true });
  if (!mayCreate) pane.make.remove(); else if (!pane.make.isConnected) pane.fold.before(pane.make);
  // Who the pass is for. "Me" stands for nobody's name: it is what the one person at a computer gets when it can't tell theirs.
  pane.you.querySelector(".ui-item-text").textContent = !me || me === "Me" ? "You" : me;
  pane.bin.hidden = !mayDelete; pane.you.hidden = !me;
  pane.foot.hidden = !me && !mayDelete;
  pane.offer();
  if (me && !pane.you.querySelector(".face")) pane.you.prepend(face({ name: me, kind: "person" }));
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

// ---- Search, which also does things ----
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let typing = 0;
function search() {
  if (document.querySelector("dialog[open]")) return;
  const doc = open?.info ? open : null, edits = doc && atLeast(doc.info.role, "edit"), isMain = doc?.draft === "main";
  const dark = themeNow() === "dark" || (!themeNow() && matchMedia("(prefers-color-scheme: dark)").matches);
  const acts = [doc?.points === "parts" && { name: "Point at what should change", icon: "point", keys: `${CMD}E`, run: () => chats.point() },
    canAsk() && { name: doc ? "Ask for a change" : "Ask for something new", icon: "edit", keys: `${CMD}J`, run: () => showPanel("chat") },
    !alone && mayCreate && { name: "New document", icon: "create", run: () => makeNew() },
    doc && { name: "History", icon: "history", keys: "H", run: () => showPanel("history") },
    doc?.shares && { name: "Share", icon: "share", run: () => showPanel("sharing") },
    edits && isMain && { name: "New draft…", icon: "branch", run: () => doc.newDraft() },
    edits && isMain && !alone && { name: "Move to…", icon: "folder", run: () => doc.move() },
    !alone && mayDelete && { name: "Deleted documents", icon: "trash", run: () => bringBackFrom() },
    !alone && hasAgents && { name: "Connected agents", icon: "agents", run: openAgents },
    !isTheme(given) && { name: dark ? "Light colors" : "Dark colors", icon: dark ? "sun" : "moon", run: () => { choose(dark ? "light" : "dark"); pane = null; drawList(); } }].filter(Boolean);
  find({ hint: alone ? "Do something" : "Search or do something", async list(words) {
    const mine = ++typing, has = (text) => text.toLowerCase().includes(words.toLowerCase());
    const known = () => [...new Map([...shelf.inside.values()].flatMap((f) => [...f.docs])).values()].sort((a, b) => b.updated - a.updated);
    let docs = [], note = null;
    if (!alone && !words) docs = known().slice(0, 12);
    else if (!alone) {
      await pause(120); // not at every letter
      const found = mine === typing ? await shelf.search(words) : null;
      docs = found ? found.docs : known().filter((d) => has(d.title || d.name));
      if (found?.more) note = "There are more. Another word narrows it down.";
    }
    const rows = docs.map((d) => ({ name: d.title || d.name, icon: typeIcon(d.type), note: spaced(d.folder), run: () => go(d.name) })), can = acts.filter((a) => has(a.name));
    return [...(rows.length ? [words ? "Documents" : "Changed last", ...rows, ...(note ? [note] : [])] : []), ...(can.length ? ["Actions", ...can] : [])];
  } });
}

/** What was deleted, to bring back from. */
function bringBackFrom() {
  if (document.querySelector("dialog[open]")) return;
  showDeleted({ ask: (words, after) => shelf.deleted(words, after), bringBack: (address) => net.bringBack(address).catch(() => NO_LINE), open: go, has: (folder) => shelf.tree().has(folder),
    about: ({ type, draft }) => ({ kind: typeOf(type)?.label ?? type, drawing: draft === null ? typeIcon(type) : "branch" }), spaced, ago, when, toast, shut: tool("close", "Close", null, { keys: "Esc", cls: "shut" }) });
}

/** Folders to pick from, and one that isn't there yet, made from what was typed. */
const folderRows = (words, now, run) => {
  const all = [...shelf.tree().keys()].filter(Boolean).sort((a, b) => a.localeCompare(b)), clean = words.split("/").map((p) => p.trim()).filter(Boolean).join("/");
  return [...all.filter((f) => f.toLowerCase().includes(words.toLowerCase())).map((f) => ({ name: spaced(f), icon: "folder", note: f === now ? "It is here" : "", run: () => run(f) })),
    ...(!words && now ? [{ name: "The top, in no folder", icon: "nofolder", run: () => run("") }] : []),
    ...(clean && !all.includes(clean) ? [{ name: `Make the folder “${spaced(clean)}”`, icon: "newfolder", run: () => run(clean) }] : [])];
};
const NO_LINE = { ok: false, text: "Not connected. Try again in a moment." };
async function moveFolder(from) {
  const path = h("input", { class: "ui-input", name: "path", value: from, maxlength: 600, autocomplete: "off", spellcheck: "false" });
  const done = await dialog({ title: `Move or rename “${leafOf(from)}”`, text: "Change the last part to rename it, or the parts before that to put it elsewhere. A folder that is there already takes in what is moved. Everybody finds it in the new place.",
    body: h("ui-field", {}, h("label", {}, "Its whole path"), path), yes: "Move", async run(data) {
      const to = data.get("path"), sum = { moved: 0, stayed: 0, why: null };
      for (let after = ""; after !== null;) {
        const part = await net.moveFolder(from, to, after).catch(() => NO_LINE);
        if (!part.ok) throw new Error(part.text);
        sum.moved += part.moved; sum.stayed += part.stayed; sum.why ??= part.why;
        after = part.next;
      }
      if (sum.moved) { shelf.open.delete(from); shelf.reveal(to.split("/").map((part) => part.trim()).filter(Boolean).join("/")); }
      drawList();
      return sum;
    } });
  // Said only now: a toast that comes while a dialog is open goes with it.
  if (done) toast(`Moved ${done.moved === 1 ? "1 document" : `${done.moved} documents`}.${done.stayed ? ` ${done.stayed} stayed: ${done.why}` : ""}`, done.stayed > 0);
}

// ---- One document ----
function go(address, again = false) {
  if (address && shell.narrow && shell.dataset.side === "open") shell.toggle(); // on a phone the list lies over it
  if (open?.address === address && !again) return;
  open?.close();
  open = address ? new OpenDocument(address) : null;
  // The chat stays where it is, and goes on about the next document. The history was the last one's.
  if (panel === "history" || panel === "sharing" || (panel && phone.matches) || !canAsk()) closePanel(); else drawPanel();
  document.body.classList.toggle("drafted", !!address?.includes("@"));
  // So that a reload, or a copy of the address, has the document that is on show.
  if (!framed) { if (address) asked.set("doc", address); else asked.delete("doc"); showAddress(); }
  if (!open) { shell.folded = false; drawHome(); document.title = "Artifacts"; }
  chats.look();
  drawList();
  drawDock();
}
let home = false; // whether the stage has nothing more to say than that there is a list
const say = (title, text, ...more) => { home = false; $("stage").replaceChildren(h("header", { class: "ui-bar bar" }, ways()), h("div", { class: "home" }, h("h2", {}, title), text && h("p", {}, text), more)); };
function drawHome() {
  const some = shelf.counts.size > 0;
  if (!some && shelf.ready) say("No documents yet", mayCreate ? "Make one here, or let an agent make it. It shows up in the list as soon as it exists." : "Let an agent make one. It shows up in the list as soon as it exists.", mayCreate && h("button", { type: "button", class: "ui-button ui-main", onclick: () => makeNew() }, "New document"));
  else say(mayCreate ? "Pick a document, or make a new one" : "Pick a document, or let an agent make one", "A new document shows up in the list as soon as it exists.");
  home = true;
}
/** The way back to the list, at the start of the bar: when it is put away, and on a phone. */
const ways = () => (alone ? [] : [tool("side", "Show the list", null, { keys: "[", cls: "unfold", "data-ui-fold": "" }), tool("left", "Documents", null, { cls: "back", "data-ui-fold": "" })]);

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
/** One press on a card makes the document and opens it. A title, a folder and an agent's first version can be said before that, and needn't be. */
async function makeNew(folder = shelf.at) {
  const only = TYPES.length === 1 ? TYPES[0].name : null;
  let kind = only, fill = false; // what was picked, and whether an agent is to write the first version
  // With a finger the keyboard would come up over the cards, so there the title waits until it is touched.
  const finger = phone.matches || matchMedia("(pointer: coarse)").matches;
  const title = h("input", { class: "title", name: "title", maxlength: 200, placeholder: "Untitled", "aria-label": "Title", autocomplete: "off", autofocus: !finger, onkeydown: (e) => { if (e.key === "ArrowDown" && !e.isComposing) { e.preventDefault(); cards.first(); } } });
  const cards = kindCards(TYPES, { drawing: typeIcon, above: title, pick(name) { kind = name; title.form.requestSubmit(); } });
  if (finger) cards.el.querySelector("button").setAttribute("autofocus", "");
  const paths = [...new Set(["", folder, ...[...shelf.tree().keys()].filter(Boolean).sort((a, b) => a.localeCompare(b))])];
  const where = h("select", { class: "ui-input", name: "folder", "aria-label": "Folder" }, paths.map((path) => h("option", { value: path, selected: path === folder }, path ? `In ${spaced(path)}` : "In no folder")));
  const asks = canAsk(true) && h("label", { class: "ui-check" }, h("input", { type: "checkbox", name: "fill" }), h("span", {}, "Let an agent write the first version"));
  const answer = dialog({ title: "New document", className: "make", body: h("div", {}, title, h("p", { class: "lead" }, only ? "Press it, or Enter, to make one." : "Pick what to make. It opens right away."), cards.el), yes: null, no: null, async run(data) {
    const type = kind, title = data.get("title").trim() || "Untitled";
    cards.busy(type);
    try {
      const done = await create(type, title, data.get("folder"));
      if (!done.ok) throw new Error(done.text);
      fill = data.has("fill");
      return { ...done.document, title };
    } finally { kind = only; cards.busy(null); }
  } });
  const shown = title.closest("dialog");
  shown.style.setProperty("--across", cards.across);
  title.form.querySelector("footer").append(...[where, asks].filter(Boolean));
  title.before(tool("close", "Close", () => shown.close(), { keys: "Esc", cls: "shut" }));
  // Enter in the title doesn't say which kind, so it leads on to the cards. With one kind there is nothing to ask.
  shown.addEventListener("submit", (e) => { if (!kind) { e.preventDefault(); e.stopPropagation(); cards.first(); } }, true);
  shown.addEventListener("click", (e) => { if (e.target === shown && !title.value) shown.close(); }); // beside it, when there is nothing to lose
  const made = await answer;
  if (!made) return;
  go(made.name);
  if (!fill) return;
  const mine = open;
  await mine.there; // so that it goes along with what is asked
  if (open === mine) tell(made.title === "Untitled" ? null : `Make a first version of “${made.title}”.`);
}

/** What the frame may do. The server says the same in the frame's own policy, see frame.ts. */
const SANDBOX = { scripts: "allow-scripts allow-forms", plain: "allow-scripts allow-popups allow-popups-to-escape-sandbox" };

class OpenDocument {
  constructor(address) {
    this.address = address;
    [this.name, this.draft = "main"] = address.split("@");
    this.info = null; this.present = []; this.at = null; this.old = null; this.comparing = false; this.both = null; this.effect = null; this.asked = new Map(); this.loads = 0;
    /** Once it has come. */
    this.there = new Promise((resolve) => { this.arrived = resolve; });
    this.bar = h("header", { class: "ui-bar bar" });
    this.parts = {};
    this.notice = h("div", { class: "ui-notice notice", role: "status", hidden: true });
    this.holder = h("div", { class: "holder waits", "aria-busy": "true" }, ["t", "", "", "", "h", "", ""].map((cls) => h("i", { class: cls })));
    $("stage").replaceChildren(this.bar, this.notice, this.holder);
    this.scrolled({});
    this.drawBar();
    this.listen = (e) => this.fromFrame(e);
    addEventListener("message", this.listen);
    this.socket = net.open(address, (m) => this.receive(m), (up) => { this.up = up; this.drawBar(); }, (why) => this.end(why));
  }
  close() { removeEventListener("message", this.listen); this.socket.close(); this.holder.replaceChildren(); this.frame = null; this.asked.clear(); }
  /** Nothing more will come: it was deleted, or access has ended. What was shown goes too. */
  end(why) {
    if (open !== this) return;
    // Whoever deletes it can hear this before the answer.
    for (const { message, resolve } of this.asked.values()) if (message.t === "delete") resolve({ ok: true, text: "" });
    this.close();
    open = null;
    closePanel();
    document.body.classList.remove("drafted");
    say(why || "This document can't be shown.");
    drawDock();
    if (this.draft !== "main" && !alone) go(this.name);
    embedder.tell({ artifacts: "closed", reason: why });
  }
  /** The document brings scripts of its own. Then it only gets data, and may do less. */
  get scripted() { return this.info.data !== null && !this.info.viewer; }
  /** Something that draws by itself, an app or a type's own viewer. It can fill its frame to the edge, so nothing may lie over that. */
  get fills() { return !!this.info && (this.scripted || !!this.info.viewer); }
  /** Whether there are two versions to show at once: a draft and main, or for a type's own viewer an earlier version and now. Only where the type can. */
  get canCompare() { return !!typeOf(this.info?.type)?.compares && (this.at === null ? this.draft !== "main" && !this.info.merged : !!this.old && !!this.info.viewer); }
  /** Nothing is in it yet, and nobody can begin it by typing. Then the stage says how to begin. */
  get begins() { return this.at === null && !!this.info?.blank && !!typeOf(this.info.type)?.starter; }
  /** Whether the reader decides who may open this. Not with a pass that says so itself: then nobody's list is looked at. Nor where the page around this one shares in its own way. */
  get shares() { return atLeast(this.info?.role, "manage") && !!net.sharing && asked.get("sharing") !== "0" && !passes.read(passes.now).grant; }
  get canEdit() { return atLeast(this.info?.role, "edit") && !this.info.merged && this.at === null; }
  /** What one can point at, to say there what should change: its "parts", or only the "whole" of it, where a script draws it or nothing is there yet. null: nothing can be changed here. */
  get points() { return !chats.box || !this.canEdit || this.comparing || document.body.classList.contains("presenting") ? null : this.fills || !this.frame ? "whole" : "parts"; }
  tellEmbedder() { const { title, type, role } = this.info; embedder.tell({ artifacts: "state", document: this.address, title, type, role }); }

  receive(m) {
    if (m.t === "hello") {
      const before = this.info;
      this.info = m;
      me = m.me ?? me;
      mine = m.mine;
      document.title = m.title || m.name;
      if (!before && !alone) { shelf.reveal(m.folder ?? ""); drawList(); }
      document.body.classList.toggle("presents", !!typeOf(m.type)?.presents);
      this.tellEmbedder();
      // The server knows nothing of what this one had asked for. Until it answers, what is on show stays.
      if (this.at === null) this.compare(this.comparing && this.canCompare);
      // After a lost connection what is running goes on, unless its code has changed: an app's, or that of the type's own viewer.
      if (this.at === null) { if (before && this.frame && (this.scripted ? before.view === m.view : before.viewer === m.viewer)) this.refresh(); else this.load(); }
      // What was sent before the connection was lost, and never answered. The server recognises what it has already done.
      if (before) this.reshare();
      if (before) for (const [command, { message }] of this.asked) this.socket.send({ ...message, command });
      this.drawBar();
      this.arrived();
    } else if (m.t === "change") {
      const { info } = this;
      if (!info) return;
      const view = patched(info.view, m.view), data = info.data === null ? null : patched(info.data, m.data);
      if (view === undefined || data === undefined) { this.socket.send({ t: "sync", command: newId() }); return; }
      const renamed = info.title !== m.title, began = this.begins;
      Object.assign(info, { view, data, title: m.title, blank: m.blank, seq: m.seq, pictures: { ...info.pictures, key: m.key } });
      info.history.push(m.entry);
      for (const id of m.entry.ids ?? []) this.touched.set(id, m.seq);
      document.title = m.title;
      if (renamed) this.tellEmbedder();
      // While it is compared with main, what the change comes to is in the next message.
      if (this.at === null ? !this.both : this.comparing) { if (m.restart || began !== this.begins) this.load(); else this.refresh(m.entry.ids, isMe(m.entry) ? undefined : m.entry.who, inFrame(hueOf(m.entry)), !this.both && m.entry.kind === "agent" && !isMe(m.entry)); }
      this.say(m.entry);
      this.drawBar();
    } else if (m.t === "compared") {
      if (!this.info || !this.comparing || this.at !== null) return;
      const own = this.info.viewer ? this.info.data : this.info.view, had = m.first ? { before: own, data: own } : this.both;
      if (m.why) this.both = null;
      else {
        const before = had ? patched(had.before, m.before) : undefined, data = had ? patched(had.data, m.data) : undefined;
        if (before === undefined || data === undefined) { this.socket.send({ t: "sync", command: newId() }); return; }
        this.both = { before, data };
      }
      this.effect = m;
      this.refresh(m.entry?.ids, m.entry && !isMe(m.entry) ? m.entry.who : undefined, m.entry && inFrame(hueOf(m.entry)));
      this.drawBar();
    } else if (m.t === "version") {
      if (this.at !== m.at) return;
      const was = m.was === undefined ? undefined : patched(m.view, m.was);
      this.old = { ...m, was };
      this.load();
      this.drawBar();
    } else if (m.t === "history") {
      this.info.history.unshift(...m.history);
      this.info.more = m.more;
     
    } else if (m.t === "role") {
      this.info.role = m.role;
      if (!this.shares && panel === "sharing") closePanel();
      this.tellEmbedder();
      this.refresh();
      this.drawBar();
    } else if (m.t === "sharing") {
      this.reshare();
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
      this.drawBar();
    } else if (m.t === "done") {
      this.asked.get(m.command)?.resolve(m);
      this.asked.delete(m.command);
    }
  }
  /** Who it is shared with may be different now. Asked for only when somebody is looking. */
  reshare() { if (panel === "sharing") this.access?.load(); else this.access = null; }
  ask(message) {
    const command = newId();
    return new Promise((resolve) => {
      this.asked.set(command, { resolve, message });
      // What somebody typed or clicked is kept, and goes when the connection is back.
      if (!this.socket.send({ ...message, command }) && !["edit", "split", "drop", "command"].includes(message.t)) { this.asked.delete(command); resolve({ ok: false, text: "Not connected. Try again in a moment." }); }
    });
  }

  // ---- The frame. The only way in or out is the methods below. ----
  /** How often the frame was asked where its parts are, and who waits for that. */
  n = 0;
  waiting = new Map();
  places() {
    return new Promise((resolve) => {
      const n = ++this.n, late = setTimeout(() => this.waiting.get(n)?.([]), 1000);
      this.waiting.set(n, (list) => { clearTimeout(late); this.waiting.delete(n); resolve(placesIn(list)); });
      this.post({ artifact: "places", n });
    });
  }
  /** What can be pointed at, as the chat wants it. all: also the document as a whole, which the mouse is over nearly everywhere. */
  async things(all) {
    const about = (more) => JSON.stringify({ artifact: this.address, type: this.info.type, ...more });
    const whole = () => ({ id: this.address, label: unmarked(this.info.title || this.name), text: about({ whole: true, seq: this.info.seq }), at: this.holder });
    if (this.points !== "parts") return this.points && all ? [whole()] : [];
    const places = await this.places(), { frame } = this;
    if (this.points !== "parts") return [];
    if (this.parts.view !== this.info.view) this.parts = new Parts(this.info.view);
    // A change to something in a part is one to the part.
    const changed = new Map();
    for (const [id, seq] of this.touched) for (let up = id; up !== undefined; up = this.parts.around(up)) changed.set(up, Math.max(seq, changed.get(up) ?? 0));
    const parts = places.flatMap(([id, x, y, width, height]) => {
      const part = this.parts.get(id);
      return part ? [{ id: `${this.address}#${id}`, of: part.of === undefined ? this.address : `${this.address}#${part.of}`, label: part.label, text: about({ ...part.about, ...(changed.has(id) && { changed: changed.get(id) }) }), at: { x, y, width, height }, inside: frame, show: () => this.post({ artifact: "bring", id }) }] : [];
    });
    return all ? [whole(), ...parts] : parts;
  }
  parts = new Parts("");
  /** Which change was the last one to a part, as far as it was seen here: not every change is one of the words. */
  touched = new Map();
  /** Starts with an empty frame. It says when it is ready, and then gets the document. */
  load() {
    this.loads = 0;
    if (this.begins) return this.drawBegin();
    this.holder.drawn = null;
    const frame = h("iframe", { title: this.info.title || this.name });
    frame.setAttribute("sandbox", this.scripted ? SANDBOX.scripts : SANDBOX.plain);
    frame.setAttribute("referrerpolicy", "no-referrer");
    // A document has no business going anywhere. The policy blocks other sites, this catches the rest.
    frame.addEventListener("load", () => { if (++this.loads > 1 && frame === this.frame) { this.holder.replaceChildren(h("p", { class: "hint" }, "This document tried to open another page in its place, so it was closed.")); this.frame = null; } });
    // While somebody points, the chat lies over the frame, and hands on the turns of the wheel.
    frame.addEventListener("wheel", ({ clientX, clientY, deltaX: dx, deltaY: dy }) => { const { left, top } = frame.getBoundingClientRect(); this.post({ artifact: "wheel", x: clientX - left, y: clientY - top, dx, dy }); });
    this.frame = frame;
    if (net.fill) net.fill(frame, this.info.type); else frame.src = net.frame(this.info.type);
    this.holder.classList.remove("waits"); this.holder.removeAttribute("aria-busy");
    this.holder.replaceChildren(frame);
    this.scrolled({});
  }
  /** In the place of a document that has nothing in it: where to ask for it, and what there is to begin with. */
  drawBegin() {
    const { label, starter } = typeOf(this.info.type), asks = canAsk(), edits = this.canEdit;
    this.frame = null;
    this.holder.classList.remove("waits"); this.holder.removeAttribute("aria-busy");
    redraw(this.holder, [asks, edits], () => h("div", { class: "home" }, h("h2", {}, `This ${label.toLowerCase()} is empty`),
      edits && [h("p", {}, `${asks ? "Say in the chat what it should be, and it gets built here." : "An agent can build it."} Or start with something small that works: ${starter.about}.`),
        h("div", { class: "ui-row" }, asks && h("button", { type: "button", class: "ui-button ui-main", "data-key": "ask", onclick: () => showPanel("chat") }, "Describe it"),
          h("button", { type: "button", class: `ui-button${asks ? "" : " ui-main"}`, "data-key": "begin", onclick: async () => { const done = await this.ask({ t: "begin" }); if (!done.ok) toast(done.text, true); } }, starter.label))]));
    this.scrolled({});
  }
  /** What is on show: now, or an earlier version. With before, for a type's own viewer, or was, for a view, two at once: that and what came of it. */
  get shown() {
    const { both } = this;
    if (this.at === null) return !both || this.info.viewer ? { ...this.info, ...both } : { ...this.info, view: both.data, was: both.before };
    return this.comparing && this.old ? { ...this.info, before: this.old.data } : { ...this.info, ...this.old };
  }
  /** Hands the frame the whole document. pen: an agent made this change, so it may be written out once more. It works out what is different. An app only gets its data, because its page is already running. */
  refresh(changed, by, color, pen = false) {
    if (this.begins && !this.frame) this.drawBegin();
    if (!this.frame || !this.info) return;
    const { data, before, view, was, pictures } = this.shown;
    // Two versions at once are only to look at: what is on show then is neither the draft nor main.
    if (!this.scripted) this.post({ artifact: "show", view, ...(was !== undefined && { was }), editable: this.canEdit && before === undefined && was === undefined, enter: typeOf(this.info.type)?.enter, theme: themeNow(), changed, color, by, ...(pen && { pen }), ...this.around, ...(this.info.viewer && { data: JSON.parse(data), ...(before !== undefined && { before: JSON.parse(before) }), pictures, user: me }) });
    else this.post({ artifact: "data", data: JSON.parse(data), pictures });
  }
  /** What the frame draws around the document itself: the room that the bar at its foot needs, who changed what lately, and where to ask about what is selected. */
  get around() {
    const { info, at } = this, room = this.fills ? 0 : roomBelow();
    if (this.scripted) return { room };
    const titled = !bare;
    return { room, titled, asks: canAsk() && at === null && !(this.comparing && !info.viewer), keys: CMD, marks: at === null && !this.comparing ? this.marks() : [], lit: this.lit(), points: this.points, held: chats.held(this.address) };
  }
  /** What stays marked: what an earlier version's own change was, or what a draft would change, each part in the color of whoever changed it last. */
  lit() {
    const { history } = this.info, { at } = this;
    if (this.comparing && this.info.viewer) return undefined; // it draws that itself
    if (at !== null) {
      const e = history.find((e) => e.seq === at); // making it isn't a change to anything
      return e && e.tool !== "artifact_create" ? { key: at, ids: e.ids, color: inFrame(hueOf(e)) } : undefined;
    }
    if (!this.comparing || !this.both) return undefined;
    const ids = new Set(this.effect.ids), colors = {};
    for (const e of history) for (const id of e.ids ?? []) if (ids.has(id)) colors[id] = inFrame(hueOf(e));
    return { key: "draft", ids: [...ids], color: inFrame("var(--ui-focus)"), colors };
  }
  /** Who changed each part last, if that was in the last three days. */
  marks() {
    const { history } = this.info, gone = new Set(history.map((e) => e.undone)), last = new Map(), all = new Map();
    for (const e of history) if (e.tool !== "artifact_create" && e.undone === undefined && !gone.has(e.seq) && Date.now() - e.ts < 3 * 864e5) for (const id of e.ids ?? []) last.set(id, e);
    for (const [id, e] of last) { if (!all.has(e)) all.set(e, []); all.get(e).push(id); }
    return [...all].map(([e, ids]) => { const days = Math.max(0, Date.now() - e.ts) / 864e5; return { at: e.seq, ids, color: inFrame(hueOf(e)), fade: days < 0.15 ? 1 : Math.round((0.75 - days * 0.2) * 100) / 100, about: `${named(e)}, ${ago(e.ts, true)}`, what: sayWhat(e) }; });
  }
  post(message) { this.frame?.contentWindow?.postMessage(message, "*"); }
  async fromFrame({ source, data: m }) {
    if (!this.frame || source !== this.frame.contentWindow || !m || typeof m !== "object") return;
    if (m.artifact === "ready") {
      const { data, view, pictures } = this.shown;
      this.post({ artifact: "fonts", fonts: FONTS });
      if (!this.scripted) this.refresh(); else this.post({ artifact: "show", view, data: JSON.parse(data), pictures, user: me, theme: themeNow(), ...this.around });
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
    } else if (m.artifact === "split" && this.at === null && !this.scripted && [m.id, m.value, m.rest, m.next].every((each) => typeof each === "string")) {
      const done = await this.ask({ t: "split", id: m.id, value: m.value, rest: m.rest, next: m.next, base: typeof m.base === "string" ? m.base : undefined });
      this.post({ artifact: "saved", id: m.next, ok: done.ok });
      if (!done.ok) { toast(done.text, true); this.refresh(); } else if (/Yours were kept/.test(done.text)) toast(done.text.split("\n").at(-1));
    } else if (m.artifact === "drop" && this.at === null && !this.scripted && typeof m.id === "string") {
      const done = await this.ask({ t: "drop", id: m.id, base: typeof m.base === "string" ? m.base : undefined });
      if (!done.ok) { toast(done.text, true); this.refresh(); }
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
    } else if (m.artifact === "scrolled") {
      this.scrolled(m);
    // What is around a document is ours only where no script of the document runs. One that has some could press all of these by itself.
    } else if (this.scripted) {
      // nothing more from those
    } else if (m.artifact === "places" && Number.isInteger(m.n)) {
      this.waiting.get(m.n)?.(m.places);
    } else if (m.artifact === "mouse") {
      if (this.points === "parts") chats.mouse(this.frame, m);
    } else if (m.artifact === "moved") {
      if (this.points === "parts") chats.moved();
    } else if (m.artifact === "look" && Number.isInteger(m.at) && this.info.history.some((e) => e.seq === m.at)) {
      this.show(m.at === this.info.history.at(-1).seq ? null : m.at); showPanel("history");
    } else if (m.artifact === "ask") {
      showPanel("chat");
    } else if (m.artifact === "key" && typeof m.key === "string") {
      pressed(m.key, m.cmd === true, typeof m.id === "string" ? m.id : undefined);
    }
  }

  /** Shows what a draft would change in main, or what has changed since an earlier version, or no longer. Of a version everything is here already. */
  compare(on) {
    if (this.at === null && (on || this.comparing)) this.socket.send({ t: "compare", on, command: newId() });
    this.comparing = on;
    if (!on) this.both = this.effect = null;
  }
  /** The document has been scrolled: the bar gets its line, and on a phone its title comes and the bar at the foot goes. */
  scrolled({ moved, titled, down }) {
    shell.toggleAttribute("data-scrolled", moved === true);
    document.body.classList.toggle("titled", titled === true); document.body.classList.toggle("down", down === true && !this.fills);
  }
  /** An earlier version, by the number of its last change, or null for now. */
  show(at) {
    if (at === null || this.at === null) this.compare(false);
    this.at = at; this.old = null;
    if (at === null) this.load(); else this.socket.send({ t: "version", at, command: newId() });
    this.drawBar();
  }
  /** Takes back the reader's own last change, or one of theirs by its number. The server knows which are theirs. */
  async undo(at) {
    const done = await this.ask({ t: "undo", at });
    const said = done.text.split("\n").at(-1);
    toast(done.ok && !said.startsWith("Taken back, except") ? "Taken back." : said, !done.ok);
  }
  /** What an agent did for the reader is said, unless they are looking at the chat, which says it. */
  say(e) { if (panel !== "chat" && this.at === null && e.for && e.by === mine && e.undone === undefined && e.tool !== "artifact_create") toast(`${e.who}: ${sayWhat(e)}`, false, this.isMine(e) && { label: "Undo", run: () => this.undo(e.seq) }); }
  /** Whether the reader can take it back. The server has the last word. */
  isMine(e) { return (e.chat ? e.by === mine : isMe(e)) && e.tool !== "artifact_create" && e.undone === undefined && !this.info.history.some((x) => x.undone === e.seq); }
  /** Slides, one at a time, on the whole screen where the browser and the page around this one allow it. */
  presentation(on) {
    document.body.classList.toggle("presenting", on);
    if (on) {
      this.holder.requestFullscreen?.().catch(() => {});
      this.holder.onfullscreenchange = () => { if (!document.fullscreenElement) this.presentation(false); };
      this.frame?.focus();
    } else { this.holder.onfullscreenchange = null; if (document.fullscreenElement) document.exitFullscreen(); }
    this.post({ artifact: "present", on });
    if (!on) this.refresh(); // what came meanwhile said that there is nothing to point at
    drawDock();
  }
  async addPicture(file) {
    const stored = await net.upload(this.name, file).catch(() => ({ ok: false, text: "The picture could not be sent." }));
    const image = /image:[0-9a-f]{20}/.exec(stored.text)?.[0];
    const done = stored.ok && image ? await this.ask({ t: "picture", image, id: this.cursor, text: file.name.replace(/\.\w+$/, "") }) : stored;
    if (!done.ok) toast(done.text, true);
  }

  // ---- Around the frame ----
  drawBar() {
    const i = this.info, { parts } = this, isDraft = this.draft !== "main", edits = atLeast(i?.role, "edit"), small = phone.matches;
    chats.look();
    const drafts = (i?.drafts ?? []).filter((d) => d.merged === null || d.name === this.draft);
    const all = [...new Map(this.present.filter((p) => p.draft === this.draft && (p.kind === "person" || (!p.done && Date.now() - p.at < 60000))).map((p) => [p.name, p])).values()];
    const doing = (p) => (p.kind === "person" ? "looking" : p.tool === "artifact_wait" ? "waiting" : ["artifact_read", "artifact_grep"].includes(p.tool) ? "reading" : "working");
    this.working = all.find((p) => doing(p) === "working") ?? null;
    if (!parts.title) {
      parts.ways = ways();
      parts.title = h("div", { class: "title" });
      parts.version = h("button", { type: "button", class: "chip", id: "version" }); parts.versions = h("ui-menu", { for: "version" });
      parts.more = tool("more", "More", null, { id: "more" }); parts.menu = h("ui-menu", { for: "more", align: "end" });
      parts.people = h("div", { class: "people" });
      parts.edited = h("button", { type: "button", class: "ui-button ui-plain edited", "data-ui-tip": "History", "data-ui-keys": "H", onclick: () => togglePanel("history") });
      parts.state = h("span", { class: "state", role: "status" });
      parts.undo = tool("undo", "Undo", () => this.undo(), { tip: "Undo your last change", keys: `${CMD}Z` });
      parts.present = tool("present", "Present", () => this.presentation(true), { keys: "P" });
      parts.share = h("button", { type: "button", class: "ui-button share", onclick: () => togglePanel("sharing") }, "Share");
      parts.file = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/avif", hidden: true, onchange: () => { if (parts.file.files[0]) this.addPicture(parts.file.files[0]); parts.file.value = ""; } });
    }

    // Where one is: the folders, the document, and which version of it.
    const title = i ? i.title || this.name : this.name, folder = alone ? "" : i?.folder ?? "";
    const renames = this.canEdit && i.retitles;
    if (!this.naming || !renames) redraw(parts.title, [folder, title, renames], () => [folder && folder.split("/").map((f) => [h("span", {}, f), icon("right")]),
      h("h1", { title }, renames ? h("button", { type: "button", "data-key": "title", "aria-description": "Press to change the title", onclick: () => this.rename() }, title) : title)]);
    const version = drafts.length > 0 && (!small || isDraft), forks = i && !isDraft && edits;
    parts.version.setAttribute("aria-label", `Version: ${isDraft ? this.draft : "Main"}`);
    redraw(parts.version, this.draft, () => [icon("branch"), h("span", {}, isDraft ? this.draft : "Main"), caret()]);
    const versions = () => [h("button", { type: "button", "aria-checked": !isDraft, onclick: () => go(this.name) }, icon(typeIcon(i?.type)), "Main"), drafts.map((d) => h("button", { type: "button", "aria-checked": d.name === this.draft, onclick: () => go(`${this.name}@${d.name}`) }, icon("branch"), d.name))];
    redraw(parts.versions, [drafts.map((d) => d.name), this.draft, i?.type, forks], () => [h("div", { role: "group" }, versions()), forks && [h("hr"), h("button", { type: "button", onclick: () => this.newDraft() }, icon("plus"), "New draft…")]]);

    // What one does now and then, with its name. On a phone more goes there.
    const removes = i && !i.merged && (atLeast(i.role, "manage") || (isDraft && edits)), pictures = this.canEdit && typeOf(i.type)?.pictures;
    const item = (drawing, name, onclick, cls) => h("button", { type: "button", class: cls, onclick }, icon(drawing), name);
    const has = { small, loaded: !!i, renames, drafts: small && !isDraft && drafts.map((d) => d.name), forks, pictures, moves: forks && !alone, removes, shares: small && this.shares };
    redraw(parts.menu, has, () => {
      const first = [small && i && item("history", "History", () => showPanel("history")), has.shares && item("share", "Share", () => showPanel("sharing")), small && !isDraft && drafts.map((d) => item("branch", `Draft: ${d.name}`, () => go(`${this.name}@${d.name}`))),
        forks && item("plus", "New draft…", () => this.newDraft()), renames && item("edit", "Rename…", () => setTimeout(() => this.rename())), has.moves && item("folder", "Move to…", () => this.move()), pictures && item("picture", "Add picture", () => parts.file.click())].flat().filter(Boolean);
      return [...first, removes && first.length > 0 && h("hr"), removes && item("trash", isDraft ? "Delete draft…" : "Delete…", () => this.remove(), "ui-danger")];
    });

    // Who else is here.
    const others = all.filter((p) => p.kind !== "person" || !isMe(p)).sort((a, b) => (a.kind === "person") - (b.kind === "person")), most = others.length > 4 ? 3 : 4;
    redraw(parts.people, others.map((p) => [p.name, p.for, p.kind, doing(p)]), () => {
      const rest = others.slice(most).map((p) => p.name).join(", ");
      return [...others.slice(0, most).map((p) => { const about = `${p.name}${p.for ? ` for ${whom(p)}` : ""}, ${doing(p)}`; return face(p, { big: true, working: doing(p) === "working", role: "img", tabindex: 0, "aria-label": about, "data-ui-tip": about }); }),
        rest && h("span", { class: "face big rest", role: "img", tabindex: 0, "aria-label": `Also here: ${rest}`, "data-ui-tip": rest }, `+${others.length - most}`)];
    });

    // What is going on: nothing gets through, somebody is at work, or when it was changed last, which leads to the history.
    const last = i?.history.at(-1), off = this.up === false;
    redraw(parts.state, [off, this.working?.name], () => (off ? [icon("offline"), "Not connected"] : this.working ? `${this.working.name} is changing it` : null));
    parts.state.classList.toggle("off", off);
    if (off) parts.state.dataset.uiTip = "What you change now is sent when the connection is back"; else delete parts.state.dataset.uiTip;
    const edited = last ? `Edited ${ago(last.ts, true)}` : "History";
    if (parts.edited.textContent !== edited) parts.edited.textContent = edited;
    parts.edited.setAttribute("aria-pressed", String(panel === "history"));
    parts.share.setAttribute("aria-pressed", String(panel === "sharing"));
    parts.undo.disabled = !!i && !i.more && !i.history.some((e) => this.isMine(e));
    arrange(this.bar, parts.ways, parts.title, version && [parts.version, parts.versions], !small && parts.menu.childElementCount > 0 && parts.more, h1space(parts), parts.people,
      (off || this.working) ? parts.state : null, i && !small && !off && !this.working && parts.edited, this.canEdit && parts.undo, typeOf(i?.type)?.presents && parts.present, !small && this.shares && parts.share, small && parts.menu.childElementCount > 0 && parts.more, parts.menu, parts.file);
    // A menu looks for its button only when it is put in, and that can come later.
    for (const [menu, button] of [[parts.menu, parts.more], [parts.versions, parts.version]]) if (menu.isConnected && button.isConnected) menu.button = button;

    const says = this.sayNotice();
    this.notice.hidden = !says.length;
    redraw(this.notice, says, () => h("span", { class: "ui-grow" }, says.join(" ")));
    if (open === this) { drawDock(); drawTabs(); }
  }
  /** What the bars can't say: what two versions at once come to, and what stands in the way. */
  sayNotice() {
    const { info, at } = this;
    if (!info) return [];
    if (at !== null) { const e = this.comparing && info.history.find((x) => x.seq === at); return e ? [`What has changed since ${isMe(e) ? "your" : `${e.who}'s`} change, ${when(e.ts)}.`] : []; }
    if (this.effect) return this.sayEffect();
    return info.merged && this.draft !== "main" ? ["This draft has been merged. It can't be changed any more."] : [];
  }

  /** What the comparison with main can't show by itself. */
  sayEffect() {
    const { why, conflicts, problem, changes, gone } = this.effect;
    if (why) return [`This draft can't be compared with Main at the moment: ${why}`];
    return [Object.values(changes).some(Boolean) || conflicts ? "What merging this draft would change in Main as it is now." : "Merging this draft would change nothing in Main.",
      gone && `It deletes ${gone}.`, // said as well, because not every view has a place to show that
      conflicts && `${conflicts === 1 ? "One thing was" : `${conflicts} things were`} changed on both sides and ${conflicts === 1 ? "is" : "are"} shown as in Main, until somebody decides in Merge.`,
      problem && `It can't be merged as it is: ${problem}`].filter(Boolean);
  }
  /** The bar at the foot, when this is a draft or an earlier version. In a draft it says what makes it one, and how it ends. */
  foot() {
    const { info, at, draft } = this, edits = atLeast(info.role, "edit") && !info.merged;
    const compares = this.canCompare && { name: at === null ? "Changes" : "What changed", pressed: this.comparing, run: () => { this.compare(!this.comparing); this.refresh(); this.drawBar(); } };
    if (at !== null) {
      const e = info.history.find((x) => x.seq === at);
      return { who: e, says: when(e.ts), short: day(e.ts), tip: `As it was after ${isMe(e) ? "your" : `${e.who}'s`} change: ${sayWhat(e)}`, acts: [compares,
        edits && this.isMine(e) && { name: "Undo this change", run: () => { this.show(null); this.undo(at); } },
        { name: "Back to now", run: () => this.show(null) },
        edits && { name: "Restore", main: true, run: async () => { this.show(null); const done = await this.ask({ t: "restore", at }); toast(done.ok ? "Restored. The version before it is still in the history." : done.text, !done.ok); } }] };
    }
    if (draft === "main") return null;
    return { icon: "branch", says: info.merged ? "Merged" : "Draft", tip: info.merged ? "" : "Nothing here is in Main until you merge it", acts: [
      !info.merged && canAsk() && panel !== "chat" && { name: "Ask", run: () => showPanel("chat") }, this.points === "parts" && panel !== "chat" && { name: "Point at what should change", icon: "point", keys: `${CMD}E`, run: () => chats.point() }, compares,
      info.merged ? { name: "Open Main", main: true, run: () => go(this.name) } : edits && { name: "Merge…", main: true, run: () => this.merge() }] };
  }

  /** The conversation about this document. It goes on while the panel is closed, and starts anew when the page does. */
  get talk() { return Talk.about.get(this.address); }

  // ---- What one does now and then, each in a dialog ----
  drawHistory() {
    const last = this.info.history.at(-1)?.seq, now = this.at ?? last;
    redraw($("times"), [this.info.history.map((e) => [e.seq, e.undone]), now, this.info.more, day(Date.now())], () => {
      let before = null;
      const rows = [...this.info.history].reverse().flatMap((e) => {
        const title = day(e.ts), head = title !== before && h("h2", {}, before = title);
        return [head, h("button", { type: "button", class: "time", "data-key": `t:${e.seq}`, "aria-current": e.seq === now, onclick: () => { if (phone.matches) closePanel(); this.show(e.seq === last ? null : e.seq); } },
          face(e), h("b", {}, named(e), e.for && h("span", {}, ` for ${whom(e)}`)), h("small", { title: when(e.ts) }, clock(e.ts)), h("span", { class: "what" }, sayWhat(e)))];
      });
      return [rows, this.info.more && h("button", { type: "button", class: "ui-button", "data-key": "earlier", onclick: () => this.socket.send({ t: "history", at: this.info.history[0].seq, command: newId() }) }, "Show earlier changes")];
    });
  }
  /** The title in the bar becomes a field. Enter, or going elsewhere, keeps what was typed. Escape doesn't. */
  rename() {
    if (this.naming) return;
    const { title } = this.parts, had = this.info.title, h1 = title.querySelector("h1");
    const finish = async (keep, back) => {
      if (this.naming !== field) return;
      const now = field.value.replace(/\s+/g, " ").trim(), changed = keep && now && now !== had;
      this.naming = null; title.drawn = null;
      this.drawBar();
      if (back) title.querySelector("button")?.focus();
      const done = changed ? await this.ask({ t: "title", text: now }) : null;
      if (done && !done.ok) toast(done.text, true);
    };
    const field = this.naming = h("input", { class: "ui-input", value: had, maxlength: 200, "aria-label": "Title", autocomplete: "off", spellcheck: "false", onblur: () => finish(true),
      onkeydown: (e) => { if (e.isComposing || !["Enter", "Escape"].includes(e.key)) return; e.preventDefault(); e.stopPropagation(); finish(e.key === "Enter", true); } });
    h1.replaceChildren(field);
    field.focus(); field.select();
  }
  async remove() {
    const what = this.draft === "main" ? `“${this.info.title || this.name}”` : `the draft “${this.draft}”`;
    if (await dialog({ title: `Delete ${what}?`, text: `It disappears for everybody. ${alone ? "You can bring it back right after, and for 30 days by asking an agent." : "For 30 days you can bring it back, under Deleted in the list."}`, yes: "Delete", danger: true, run: async () => { const done = await this.ask({ t: "delete" }); if (!done.ok) throw new Error(done.text); } }))
      toast(`Deleted ${what}.`, false, { label: "Bring it back", run: () => this.bringBack() });
  }
  async bringBack() {
    const done = await net.bringBack(this.address).catch(() => NO_LINE);
    // Somebody else can have been quicker. Then it is there as well.
    if (done.ok || done.code === "no_change") go(this.address); else toast(done.text, true);
  }
  move() {
    const to = async (folder) => {
      const done = await net.place(this.name, folder).catch(() => NO_LINE);
      toast(done.ok ? `Moved to ${folder ? spaced(folder) : "the top"}.` : done.text, !done.ok);
    };
    find({ hint: `Move “${this.info.title || this.name}” to`, icon: "folder", empty: "No folders yet. Write the name of a new one", list: (words) => folderRows(words, this.info.folder ?? "", to) });
  }
  newDraft() {
    const there = new Set(this.info.drafts.map((d) => d.name));
    const make = async (draft) => { const done = await this.ask({ t: "fork", draft }); if (!done.ok) return toast(done.text, true); go(`${this.name}@${draft}`); toast("This is a copy to work on. Nothing is in Main until you merge it."); };
    find({ hint: "Name the draft", icon: "branch", empty: "Letters, numbers and hyphens", list: (words) => {
      const name = words.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
      return !name ? [] : there.has(name) ? [{ name: `Open the draft “${name}”`, icon: "branch", run: () => go(`${this.name}@${name}`) }] : [{ name: `Make the draft “${name}”`, icon: "branch", run: () => make(name) }];
    } });
  }
  async merge() {
    const done = await this.ask({ t: "merge", commit: false });
    if (open !== this) return;
    if (!done.merge) return toast(done.text, true);
    const { changes, blended, conflicts, problem, recheck } = done.merge, answers = {};
    const parts = counted([["edited", changes.set], ["added", changes.insert], ["moved", changes.move], ["removed", changes.delete]].filter(([, n]) => n).map(([w, n]) => `${n} ${w}`).join(", "));
    const plain = (text) => { const t = document.createElement("template"); t.innerHTML = text ?? ""; return t.content.textContent.trim().replace(/\s*\n\s*/g, " · ") || text; };
    let button = null;
    const ready = () => { button.disabled = !!problem || conflicts.some((c) => !answers[c.key]); };
    const side = (c, side, name) => h("label", {}, h("input", { type: "radio", name: c.key, id: `${side}-${c.key}`, onchange: () => { answers[c.key] = side; ready(); } }), h("span", {}, h("b", {}, name), h("span", {}, c[side] === null ? "Deleted" : plain(c[side]))));
    const body = h("div", { class: "merges" },
      blended.length > 0 && h("section", {}, h("h3", {}, "Both changed, in different words. Read these:"), blended.map((b) => h("blockquote", {}, plain(b.text)))),
      conflicts.map((c) => h("fieldset", { class: "sides" }, h("legend", {}, `${c.property === "place" ? "Moved to two places" : c.property === "deleted" ? "Deleted on one side, changed on the other" : c.property === "#text" ? "Both rewrote this" : `Both changed “${c.property}”${/^[A-Z]+\d+$/.test(c.node) ? ` of ${c.node}` : ""}`}. Which one stays?`),
        c.base !== null && h("p", { class: "was" }, `Before: ${plain(c.base)}`), side(c, "main", "Main"), side(c, "draft", this.draft))),
      recheck.map((r) => h("p", {}, r)), problem && h("p", { class: "ui-bad" }, `It can't be merged as it is: ${problem}`));
    const merged = dialog({ title: `Merge ${this.draft} into Main`, text: parts ? `${parts} without a problem.` : conflicts.length ? "Nothing merges by itself." : "The draft changes nothing.", className: "wide", body, yes: "Merge", run: async () => {
      const merged = await this.ask({ t: "merge", commit: true, answers });
      if (!merged.ok) return "again";
    } });
    button = body.closest("dialog").querySelector("footer .ui-main");
    ready();
    const end = await merged;
    if (end === "again") { toast("Something changed in the meantime. Look again.", true); return this.merge(); }
    if (end === true) { toast("Merged."); go(this.name); }
  }
}
const h1space = (parts) => parts.space ??= h("span", { class: "space" });
/** What somebody did, in a few words. */
function sayWhat(e) {
  const { said = e.what } = e; // changes from before the server had words for them only have how many there were
  if (e.tool === "artifact_create") return "Created it";
  if (e.tool === "artifact_merge") return `Merged the draft “${e.draft}”${said && `: ${said}`}`;
  if (e.undone !== undefined) return `Took back an earlier change: ${said}`;
  if (e.tool === "artifact_upgrade") return `Brought it up to version ${e.version} of its type`;
  if (e.tool === "artifact_restore") { const then = open?.info?.history.find((x) => x.seq === e.version); return `Went back to ${then ? when(then.ts) : "an earlier version"}`; }
  if (e.tool === "picture") return "Added a picture";
  if (e.tool === "begin") return "Began it with something small";
  // Enter is a new line first of all, and what was typed before it is in the same change.
  if (e.tool === "split") return said.startsWith("edited ") ? capital(said.replace(/^edited /, "typed in ").replace(/, added an? \w+$/, ", began a new line")) : "Began a new line";
  if (e.tool === "drop") return "Took out an empty line";
  // Typing is one part. It can have been empty before, or be now.
  if (e.tool === "typed") return e.said ? capital(said.replace(/^(edited|added) /, "typed in ").replace(/^deleted /, "cleared ")) : "Typed in the text";
  if (e.kind === "app") return `Used the app: ${said}`;
  return e.said ? capital(said) : counted(said) || "Changed it";
}
const capital = (text) => text[0].toUpperCase() + text.slice(1);
/** "2 edited, 1 added" as somebody would say it. Anything else stays as it is. */
function counted(what = "") {
  const parts = what.split(", ").map((part) => /^(\d+) (edited|added|moved|deleted|removed)$/.exec(part));
  if (!what || parts.some((m) => !m)) return what;
  const said = parts.map(([, n, did], i) => `${did} ${n}${i ? "" : n === "1" ? " part" : " parts"}`).join(", ");
  return capital(said);
}

// ---- The bar at the foot: where one asks, and how a draft or an earlier version ends ----
const dock = () => {
  if (bare || document.body.classList.contains("presenting")) return null;
  const doc = open?.info ? open : null, foot = doc?.foot();
  if (foot) return foot;
  if (panel === "chat" || (open && !doc) || !canAsk()) return null;
  const { working, unread } = chats, busy = doc?.working;
  return { ask: busy ? `${busy.name} is changing it` : unread ? "There is an answer for you" : working ? "Working on it" : !doc ? "Ask for something new" : doc.canEdit ? "Ask for a change" : "Ask about this", working: !!(busy || working), points: doc?.points === "parts" };
};
/** How much of a document lies under it. The document leaves that free at its end, unless it ends above it, see fills. */
const roomBelow = () => (bare || asked.get("fit") === "1" ? 0 : canAsk() || (open && (open.at !== null || open.draft !== "main")) ? 88 : 0);
function drawDock() {
  const el = $("dock"), now = dock();
  el.hidden = !now;
  document.body.classList.toggle("docked", !!now);
  document.body.classList.toggle("above", !!now && !!open?.fills); // then the document ends above the bar
  if (!now) { el.drawn = null; el.replaceChildren(); return; }
  const { ask, working, points, who, icon: drawing, says, short, tip } = now, acts = now.acts?.filter(Boolean);
  redraw(el, { ask, working, points, says, short: short && phone.matches, acts: acts?.map((a) => [a.name, a.pressed]), at: open?.at, address: open?.address }, () => (ask
    ? [h("button", { type: "button", class: "ui-ask", "data-key": "ask", onclick: () => showPanel("chat") }, agent({ working }), h("span", {}, ask), h("kbd", { class: "ui-key" }, `${CMD}J`)), points && tool("point", "Point at what should change", () => chats.point(), { keys: `${CMD}E`, cls: "point", "data-key": "point" })]
    : h("div", { class: "foot" }, who ? face(who) : icon(drawing), h("span", { class: "ui-grow", title: tip || null }, short && phone.matches ? short : says),
      acts.map((a) => a.icon ? tool(a.icon, a.name, a.run, { keys: a.keys, "data-key": a.name }) : h("button", { type: "button", class: `ui-button ${a.main ? "ui-main" : "ui-plain"}`, "data-key": a.name, "aria-pressed": a.pressed, onclick: a.run }, a.name)))));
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
  drawDock(); open?.refresh();
}, () => { /* then there is none */ });

class Talk {
  /** By the address of the document. "" is the one about a document that isn't there yet. */
  static about = new Map();
  /** The one about what is on show. */
  static get now() { return Talk.about.get(open?.address ?? ""); }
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
    this.log = h("ui-log", { class: "talk", label: "Messages" });
    this.about = h("div", { class: "about", slot: "about", hidden: true });
    this.words = h("textarea", { "aria-label": `Message to ${chat.name}`, placeholder: open ? "What should change?" : "What should it be?" });
    // Enter, Shift and Enter, Send and Stop are the composer's.
    this.write = h("ui-composer", { "onui-send": (e) => this.send(e.detail.text), "onui-stop": () => this.stop() }, this.about, this.words);
  }
  /** The document this is about, when it is the one on show. */
  get here() { return open?.talk === this && open.info ? open : null; }
  /** Puts it into the panel. */
  draw(focus) {
    const { name, problem, own } = chat;
    if (!this.log.childElementCount) this.log.append(this.hint = problem ? h("p", { class: "failed" }, problem)
      : h("div", { class: "hello" }, agent(), h("p", { class: "note" }, own ? `${name} answers here. What you ask for is changed in the document right away, and Undo takes it back.` : `${name} answers here.`)));
    arrange($("chat"), this.log, !problem && this.write);
    this.drawAbout();
    if (focus) this.words.focus();
  }
  get showing() { return panel === "chat" && this.log.isConnected; }
  /** Adds something that was said or done, and returns the paragraph with its words. */
  line(kind, text) {
    const words = h("p", { class: kind }, text);
    this.log.append(kind === "mine" || kind === "theirs" ? h("article", { class: `ui-message${kind === "mine" ? " ui-mine" : ""}` }, words) : words);
    return words;
  }

  /** People see what goes along with their words, and can leave it out. */
  drawAbout() {
    const selection = this.here?.selection;
    this.about.hidden = !selection;
    if (!selection) return this.about.replaceChildren();
    const { ids, text } = selection;
    const about = text ? `“${text.length > 80 ? `${text.slice(0, 80)}…` : text}”` : ids.length === 1 ? `The part you are in (${ids[0]})` : `${ids.length} parts`;
    this.about.replaceChildren(h("span", { class: "ui-chip ui-bare" }, h("span", { class: "ui-item-text" }, about), h("button", { type: "button", "aria-label": "Leave out", onclick: () => { this.here.selection = null; this.drawAbout(); } }, icon("close"))));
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
      if (picks.length) this.log.append(this.options = h("div", { class: "ui-row" }, picks.map((o) => h("button", { type: "button", class: "ui-button", onclick: () => this.send(o) }, o))));
      if (!this.showing) toast(`${chat.name} asks: ${text.slice(0, 200)}`);
    } else if (type === "open" && typeof address === "string" && /^[a-z0-9-]+(@[a-z0-9-]+)?$/.test(address)) {
      const { showing } = this;
      if (!Talk.about.has(address)) Talk.about.set(address, this);
      if (Talk.about.get("") === this) Talk.about.delete(""); // it goes along with what came of it
      // Whoever has gone on to something else isn't pulled away from it.
      if (showing) { go(address); drawPanel(true); } else toast(`${chat.name} has made something: ${address}`);
    }
  }
}

// ---- The chat component, on a server that has it ----
// It is an element of its own, which stands beside the document, in the panel. This is all that the two know of each other:
// the viewer says who is there and what is open, and hears when a new document is there to show. What an agent changes
// arrives like any other change. It is made of Palette too, and takes its colors and letters from this page.
/** How long the component shows that something has changed at a part, and a little more. */
const STAYS = 6000;
const chats = {
  box: null, label: undefined,
  /** Not for somebody who may only look, nor where the page around the viewer brings an agent of its own or says no. */
  async start() {
    if (!chatsAt || !net.mayChat || around || asked.get("chat") === "0" || !(await net.mayChat(chatsAt))) return;
    document.head.append(h("script", { type: "module", src: `${chatsAt}/chat.js` }));
    await customElements.whenDefined("chat-box");
    const box = document.createElement("chat-box");
    box.setAttribute("src", chatsAt);
    box.setAttribute("form", "page"); // it fills the place it is in, and has no window or sidebar of its own
    box.setAttribute("placeholder", "What should change?");
    // In that form it takes itself to be open at all times, and then an answer counts as read when nobody sees it. So it is told when it is.
    Object.defineProperty(box, "open", { get: () => box.hasAttribute("open"), set: (on) => { if (on) showPanel("chat"); else closePanel(); } });
    box.pass = async () => { const pass = await passes.get(); if (!pass) this.end(); return pass ?? ""; };
    box.context = () => this.open();
    box.things = () => this.things();
    // On a phone the chat lies over what one wants to point at. The bar at the foot is in the way everywhere.
    new MutationObserver(() => { const on = this.pointing; if (document.body.classList.toggle("pointing", on) && phone.matches) closePanel(); }).observe(box, { attributes: true, attributeFilter: ["class"] });
    // Where the mouse really is in this page. What a frame says of it is handed on as the same event, and isn't counted.
    for (const what of ["pointermove", "pointerover"]) addEventListener(what, () => { if (!this.handing) this.mouseAt = Date.now(); }, { capture: true, passive: true });
    box.addEventListener("chat-host", ({ detail: { chat, name, detail } }) => { if (name === "open") this.show(chat, detail?.document); });
    this.box = box;
    this.paint();
    $("chat").replaceChildren(box);
    box.client?.watch(() => drawDock());
    open?.drawBar(); open?.refresh();
    drawDock();
  },
  end() { this.box?.remove(); this.box = null; if (panel === "chat") closePanel(); drawDock(); },
  paint() { const theme = themeNow(); if (theme) this.box?.setAttribute("theme", theme); else this.box?.removeAttribute("theme"); },
  get working() { return !!this.box?.client?.chats.some((c) => c.state === "working"); },
  get unread() { return this.box?.client?.unread ?? 0; },
  /** What goes along with a message: which document is open, and what is selected in it. People see the label, and can leave it out. */
  open() {
    if (!open?.info) return null;
    const { address, name, info, at, selection } = open, title = info.title || name;
    const about = !selection ? "" : selection.text ? `: “${selection.text.length > 60 ? `${selection.text.slice(0, 60)}…` : selection.text}”` : ", the part you are in";
    return { label: unmarked(title + about), text: JSON.stringify({ artifact: address, type: info.type, title, version: at ?? info.seq, ...(selection && { selected: selection }) }) };
  },
  /** Something else may be open or selected. */
  look() { const label = this.open()?.label; if (label !== this.label) { this.label = label; this.box?.refresh(); } },

  // What somebody points at, to say there what should change. The component draws it and sends it as a message like any other, so
  // here it is only said what there is. See parts/in-place.js.
  handing: false, starting: false, mouseAt: 0, askedAt: 0, leaving: 0,
  /** What was asked for at a part, by the part: { chat, ask, thing, over }. over: since when it is done. */
  asked: new Map(), watched: new WeakSet(),
  get pointing() { return this.box?.classList.contains("pointing") === true; },
  async things() {
    this.askedAt = Date.now();
    const here = open ? await open.things(this.pointing || this.starting || this.waits(this.asked.get(open.address))) : [], ids = new Set(here.map((t) => t.id));
    for (const { id, label, text } of here) { const one = this.asked.get(id); if (one) one.thing = { label, text }; }
    this.follow();
    // What was asked for in another document, or further down than one sees, is still there, only nowhere on show. If it weren't
    // in the list, what comes of it would stay where it was last, which is right only for a part that was taken out.
    const out = (id) => open?.points === "parts" && id.startsWith(`${open.address}#`) && !open.parts.all.has(id.slice(open.address.length + 1));
    const away = { x: -1e5, y: 0, width: 1, height: 1 };
    // On a phone the panel lies over the document, and nothing that stands at a part should lie over the panel.
    const covered = phone.matches && panel && !this.pointing && !this.starting;
    return [...(covered ? here.map((t) => ({ ...t, at: away })) : here), ...[...this.asked].filter(([id]) => !ids.has(id) && !out(id)).map(([id, { thing }]) => ({ ...thing, id, at: away }))];
  },
  /** Starts to point: at a part of the document on show, if its ID is known, and otherwise at nothing yet. */
  async point(id) {
    if (!this.box || !open?.points) return;
    this.starting = true;
    try { await this.box.point(open.points === "whole" ? open.address : id === undefined ? undefined : `${open.address}#${id}`); } finally { this.starting = false; }
  },
  /** Keeps what was asked for at a part from this page, and how far it is. */
  follow() {
    const chat = this.box.client?.chat(this.box.chat), { asked } = this;
    if (chat && !this.watched.has(chat)) { this.watched.add(chat); chat.watch(() => this.follow()); } // it says so at the moment when something is sent
    for (const { id, thing } of chat?.unsent ?? []) if (thing && asked.get(thing.id)?.ask !== id) asked.set(thing.id, { chat, ask: id, thing: { label: thing.label, text: thing.text }, over: null });
    for (const one of asked.values()) {
      if (one.over !== null || one.chat.unsent.some((u) => u.id === one.ask)) continue;
      const at = one.chat.messages.findIndex((m) => m.id === one.ask), answer = at < 0 ? undefined : one.chat.messages.slice(at + 1).find((m) => m.from.kind === "agent");
      if ((answer && answer.state !== "working") || (at < 0 && one.chat.ready) || one.chat.gone) { one.over = Date.now(); setTimeout(() => this.hold(), STAYS + 100); }
    }
    this.hold();
  },
  waits: (one) => !!one && (one.over === null || Date.now() - one.over < STAYS),
  /** The parts of a document where somebody here waits for a change, or has just seen it. Whose it is, is said there. */
  held(address) { return [...this.asked].filter(([id, one]) => id.startsWith(`${address}#`) && this.waits(one)).map(([id]) => id.slice(address.length + 1)); },
  hold() { const ids = open ? this.held(open.address) : [], key = JSON.stringify([open?.address, ids]); if (key !== this.holds) { this.holds = key; open?.post({ artifact: "held", ids }); } },
  /** The frame has scrolled. Only of interest while something is drawn at one of its parts, and then they are asked for all the time. */
  moved() { if (Date.now() - this.askedAt < 1000) this.box.moved(); },
  /** Where the mouse is in a frame, or that it has left it. Only ever a place in that frame, and never a press. */
  mouse(frame, { x, y, buttons }) {
    clearTimeout(this.leaving);
    const hand = (el, clientX, clientY) => { this.handing = true; try { el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, composed: true, pointerType: "mouse", clientX, clientY, buttons: buttons ? 1 : 0 })); } finally { this.handing = false; } };
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      // It can be on its way to the sign, which is in this page and would go if this said that the mouse is nowhere.
      const left = Date.now();
      this.leaving = setTimeout(() => { if (this.mouseAt < left) hand(document.documentElement, -1, -1); }, 250);
      return;
    }
    const { left, top, width, height } = frame.getBoundingClientRect();
    if (x >= 0 && y >= 0 && x <= width && y <= height) hand(frame, left + x, top + y);
  },

  /** A document that an agent has just made. Whoever has gone on to something else isn't pulled away from it. */
  show(chat, address) {
    if (typeof address !== "string" || !/^[a-z0-9-]+$/.test(address)) return;
    if (this.box.open && this.box.chat === chat && document.visibilityState === "visible") go(address); else toast(`A new document is there: ${address}`);
  },
};
// ---- Beside the document: the chat, the history and who it is shared with ----
/** What is beside it: "chat", "history", "sharing" or nothing. */
let panel = null;
/** Whether there is somebody to ask. soon: and whether that will work. */
const canAsk = (soon = false) => !!chats.box || (!!chat && !(soon && chat.problem));
const tabs = h("ui-tabs", { selected: "chat", "onui-select": (e) => showPanel(e.detail.value, false) }, h("div", { role: "tablist", "aria-label": "Beside the document" }),
  h("div", { "data-tab": "chat", id: "chat" }), h("div", { "data-tab": "history", id: "times" }), h("div", { "data-tab": "sharing", id: "sharing" }));
const tab = { chat: h("button", { value: "chat" }, "Chat"), history: h("button", { value: "history" }, "History"), sharing: h("button", { value: "sharing" }, "Sharing") };
$("panel").append(h("div", { class: "edge", role: "separator", "aria-orientation": "vertical", "aria-label": "Width of the panel", "aria-valuemin": 320, "aria-valuenow": 368, tabindex: 0 }), tabs, tool("close", "Close", () => closePanel(), { keys: "Esc", cls: "shut" }));
$("panel").addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing) { e.preventDefault(); closePanel(); } });
function drawTabs() {
  arrange(tabs.firstElementChild, canAsk() && tab.chat, open?.info && tab.history, open?.shares && tab.sharing);
  if (panel === "history") open?.drawHistory();
  if (panel === "sharing" && open?.shares) (open.access ??= new Sharing(open, forSharing)).show($("sharing"));
}
function showPanel(name, focus = name === "chat") {
  if ((name === "chat" && !canAsk()) || (name === "history" && !open?.info) || (name === "sharing" && !open?.shares)) return;
  const before = panel;
  panel = name;
  tabs.selected = name;
  $("panel").hidden = false;
  document.body.classList.add("paneled");
  document.body.classList.toggle("chatting", name === "chat");
  if (before !== name) chats.box?.toggleAttribute("open", name === "chat"); // and then the component puts the cursor where one writes
  drawPanel(focus);
  fit();
}
function drawPanel(focus = false) {
  if (panel === "chat" && !chats.box && chat) {
    if (!Talk.now) Talk.about.set(open?.address ?? "", new Talk());
    Talk.now.draw(focus);
  }
  drawTabs();
  open?.drawBar();
  drawDock();
}
function closePanel() {
  if (!panel) return;
  const was = panel, inside = $("panel").matches(":focus-within");
  panel = null;
  $("panel").hidden = true;
  document.body.classList.remove("paneled", "chatting");
  chats.box?.toggleAttribute("open", false);
  open?.drawBar();
  drawDock();
  fit();
  if (inside) ((was === "chat" ? $("dock").querySelector("button") : null) ?? open?.bar.querySelector(was === "sharing" ? ".share" : ".edited") ?? open?.bar.querySelector("button"))?.focus({ preventScroll: true });
}
const togglePanel = (name) => { if (panel === name) closePanel(); else showPanel(name); };
/** Opens the chat, and says something in it as the reader, if there is something to say. */
function tell(text) {
  showPanel("chat");
  if (!text) return;
  if (chats.box) chats.box.say(text); else Talk.now?.send(text);
}
const forSharing = { net, face, named, whom, when, day, clock, redraw, pause, toast: (...all) => toast(...all), mine: () => mine, showing: (part) => panel === "sharing" && open?.access === part };
/** With a panel open there isn't always room for the list as well. It comes back with it gone. */
let away = false;
function fit() {
  const tight = !!panel && !shell.narrow && innerWidth < 1180;
  if (tight && !shell.folded) { away = true; shell.folded = true; } else if (!tight && away) { away = false; shell.folded = false; }
}
addEventListener("resize", fit);
phone.addEventListener?.("change", () => { open?.drawBar(); drawDock(); });
shell.addEventListener("ui-fold", () => { away = false; });
// The panel's width, by its edge. This browser keeps it. From 600 on the chat has room for the list of all chats beside the one on show.
{
  const edge = $("panel").firstElementChild, LEAST = 320;
  const to = (width, keep = true) => { const w = Math.round(Math.max(LEAST, Math.min(width, innerWidth * 0.6))); shell.style.setProperty("--ui-panel", `${w}px`); edge.setAttribute("aria-valuenow", String(w)); if (keep) try { localStorage.setItem("panel", String(w)); } catch { /* then only for now */ } };
  try { const kept = Number(localStorage.getItem("panel")); if (kept) to(kept, false); } catch { /* as it comes */ }
  edge.addEventListener("pointerdown", (e) => {
    e.preventDefault(); edge.setPointerCapture(e.pointerId);
    document.body.classList.add("dragging"); // the frame would take the mouse
    const { right } = $("panel").getBoundingClientRect(), move = (e) => to(right - e.clientX);
    edge.addEventListener("pointermove", move);
    edge.addEventListener("lostpointercapture", () => { edge.removeEventListener("pointermove", move); document.body.classList.remove("dragging"); }, { once: true });
  });
  edge.addEventListener("dblclick", () => to(368));
  edge.addEventListener("keydown", (e) => { const by = { ArrowLeft: 24, ArrowRight: -24 }[e.key]; if (by) { e.preventDefault(); to($("panel").offsetWidth + by); } });
}

const toast = (text, bad = false, action) => toasted(text, { ...(bad && { tone: "bad" }), ...(action && { action }) });

// ---- Keys. Those that are pressed in a document come from its frame, and are as few. ----
/** id: the part that has the keyboard, if it was pressed in a document. */
function pressed(key, cmd, id) {
  if (document.querySelector("dialog[open]")) return false;
  const k = key.toLowerCase();
  if (cmd) {
    if (k === "k") search(); else if (k === "j" && canAsk()) { if (panel === "chat" && $("panel").matches(":focus-within")) closePanel(); else showPanel("chat"); } else if (k === "e" && open?.points) chats.point(id); else if (k === "z" && open?.canEdit) open.undo(); else return false;
  } else if (k === "[" && !alone) { if (!shell.narrow) shell.toggle(); } else if (k === "h" && open?.info) togglePanel("history"); else if (k === "p" && typeOf(open?.info?.type)?.presents) open.presentation(true); else if (key === "Escape" && panel) closePanel(); else return false;
  return true;
}
addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.altKey || e.isComposing) return;
  const cmd = MAC ? e.metaKey : e.ctrlKey, types = e.composedPath()[0]?.matches?.("input, textarea, select, [contenteditable=true]");
  if ((types && (!cmd || e.key.toLowerCase() === "z")) || (!cmd && (e.metaKey || e.ctrlKey)) || (cmd && e.shiftKey) || document.querySelector(":popover-open:is(ui-menu)")) return;
  if (pressed(e.key, cmd)) e.preventDefault();
});
// A press in the document's frame is somewhere else too, and no click of it arrives here.
addEventListener("blur", () => { for (const menu of document.querySelectorAll("ui-menu")) menu.close?.(); });
// The list that is put away comes back over the sheet for as long as the mouse is at the edge.
if (!alone) {
  document.body.append(h("div", { class: "peek", onpointerenter: (e) => { if (e.pointerType === "mouse") document.body.classList.add("peeking"); } }));
  $("list").addEventListener("pointerleave", () => { if (!document.querySelector("ui-menu:popover-open")) document.body.classList.remove("peeking"); });
  shell.addEventListener("ui-fold", () => document.body.classList.remove("peeking"));
}

setInterval(() => { drawList(); open?.drawBar(); }, 30_000);
if (alone) { $("list").remove(); go(asked.get("doc")); } else {
  shell.remember = "artifacts"; // from here on. What was kept counts only where there is a document: with none, the list is all there is to look at
  try { shell.folded = !!asked.get("doc") && localStorage.getItem("ui-shell:artifacts") === "1"; } catch { /* then it is there */ }
  if (asked.get("doc")) go(asked.get("doc")); else drawHome();
  shelf.line = net.list((m) => {
    if (m.t === "list") { me = m.me ?? me; mayCreate = m.create === true; mayDelete = m.deletes === true; hasAgents = m.connections === true; }
    shelf.hear(m);
    if (m.t === "list") { if (home && !open) drawHome(); deletedNews(); }
    if (m.t === "doc" || m.t === "gone") drawListSoon(); else drawList();
  }, (why) => { Object.assign(shelf, { line: null, ready: true, counts: new Map(), inside: new Map() }); drawList(); if (!open) say(why); });
  drawList();
  // On a phone the list is a page of its own, and the first one when nothing else was asked for.
  requestAnimationFrame(() => { if (shell.narrow && !open && shell.dataset.side !== "open") { shell.toggle(); document.activeElement?.blur(); } });
}
drawDock();
chats.start().catch(() => { /* then there is none */ });
window.artifactViewer = { go, get open() { return open; } };
