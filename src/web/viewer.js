// The viewer: a list of documents, and one of them in a sandboxed frame with its people, history and drafts.
// Everything it shows comes from documents or other users, so it only ever sets text, never markup.

{
const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.data ?? {})) el.dataset[k] = v;
  if (props.label) el.setAttribute("aria-label", props.label);
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
};
const ICONS = {
  html: "M6 4h9l4 4v12H6zM9 11h7M9 14h7M9 17h4", sheet: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14",
  diagram: "M4 4h7v5H4zM13 15h7v5h-7zM7.5 9v8.500H13", slides: "M3 5h18v11H3zM12 16v4M8 20h8", app: "M4 5h16v14H4zM4 9h16M8 13l2 2 5-4",
};
const icon = (type) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v); svg.classList.add("icon");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", ICONS[type] ?? ICONS.html);
  svg.append(path);
  return svg;
};
const COLORS = ["#d6336c", "#1c7ed6", "#e8590c", "#7048e8", "#0c8599", "#a16207", "#c2255c", "#2b8a3e"];
const colorOf = (name) => COLORS[[...name].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];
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
const { base = "", embedders = "" } = document.documentElement.dataset;
const asked = new URLSearchParams(location.hash.slice(1));
const single = asked.get("doc");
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
  if (m.artifacts === "theme") { theme = m.theme; paint(); open?.post({ artifact: "theme", theme }); }
});

/** The pass comes with the address (after the #, which no server sees) or from the page around this one. */
const passes = {
  now: asked.get("pass"),
  runsOut(pass) { try { return JSON.parse(atob(pass.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp * 1000; } catch { return 0; } },
  async get() {
    if (this.now && this.runsOut(this.now) > Date.now() + 5000) return this.now;
    // Without a page around it there is nobody to ask, so the one it has goes on until it runs out.
    if (framed) this.now = await embedder.ask(); else if (this.first && this.runsOut(this.first) > Date.now()) this.now = this.first; else this.now = null;
    return this.now;
  },
};
if (asked.has("pass")) { // out of the address bar and the history
  asked.delete("pass");
  history.replaceState(null, "", `${location.pathname}${[...asked].length ? `#${asked}` : ""}`);
  if (!framed) try { sessionStorage.setItem("pass", passes.now); } catch { /* then a reload needs a new link */ }
} else if (!framed) try { passes.now = sessionStorage.getItem("pass"); } catch { /* the same */ }

passes.first = passes.now;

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
  async upload(name, file) {
    const response = await fetch(`${base}/v1/documents/${name}/images`, { method: "POST", body: file, headers: { authorization: `Bearer ${await passes.get()}` } });
    return response.json();
  },
};
const net = window.artifactRecording ?? live;

let me = "";
let docs = null;
let open = null; // the document on the stage

// ---- The list ----
function drawList() {
  if (single) return;
  const items = (docs ?? []).filter((d) => !d.deleted).sort((a, b) => b.updated - a.updated).map((d) => {
    const here = open?.name === d.name;
    const link = (address, ...inside) => h("a", { href: "#", className: open?.address === address ? "on" : "", onclick: (e) => { e.preventDefault(); go(address); } }, inside);
    return h("li", { className: here ? "here" : "" },
      link(d.name, icon(d.type), h("span", {}, h("b", { textContent: d.title || d.name }), h("small", { textContent: `${d.by}, ${ago(d.updated)}` }))),
      d.drafts.map((draft) => h("div", { className: "draft" }, link(`${d.name}@${draft}`, h("span", { textContent: `Draft: ${draft}` })))));
  });
  $("list").hidden = false;
  $("list").replaceChildren(
    h("header", {}, h("h1", { textContent: "Artifacts" })),
    docs === null ? h("p", { className: "hint", textContent: "Connecting…" }) : items.length ? h("ul", {}, items) : h("p", { className: "hint", textContent: "No documents yet. Ask an agent to create one." }),
    me && h("footer", {}, `You are ${me}`));
}

// ---- One document ----
function go(address, again = false) {
  if (open?.address === address && !again) return;
  open?.close();
  open = address ? new OpenDocument(address) : null;
  document.body.classList.toggle("reading", !!open);
  if (!open) { drawHome(); closePanel(); document.title = "Artifacts"; }
  drawList();
}

const say = (title, text) => { $("stage").replaceChildren(h("div", { className: "home" }, h("h2", { textContent: title }), text && h("p", { textContent: text }))); };
function drawHome() { say("Pick a document, or let an agent make one", "A new document shows up in the list as soon as it exists."); }

/** What the frame may do. The server says the same in the frame's own policy, see frame.ts. */
const SANDBOX = { scripts: "allow-scripts allow-forms", plain: "allow-scripts allow-popups allow-popups-to-escape-sandbox" };

class OpenDocument {
  constructor(address) {
    this.address = address;
    [this.name, this.draft = "main"] = address.split("@");
    this.info = null; this.present = []; this.at = null; this.old = null; this.asked = new Map(); this.loads = 0;
    this.bar = h("header", { className: "bar" });
    this.notice = h("div", { className: "notice", hidden: true });
    this.holder = h("div", { className: "holder" });
    $("stage").replaceChildren(this.bar, this.notice, this.holder);
    closePanel();
    this.drawBar();
    this.listen = (e) => this.fromFrame(e);
    addEventListener("message", this.listen);
    this.socket = net.open(address, (m) => this.receive(m), (up) => { this.up = up; this.drawBar(); }, (why) => this.end(why));
  }
  close() { removeEventListener("message", this.listen); this.socket.close(); this.holder.replaceChildren(); this.frame = null; this.asked.clear(); }
  /** Nothing more will come: it was deleted, or access has ended. What was shown goes too. */
  end(why) {
    if (open !== this) return;
    this.close();
    open = null;
    closePanel();
    document.body.classList.remove("reading");
    say(why || "This document can't be shown.");
    if (this.draft !== "main" && !single) go(this.name);
    embedder.tell({ artifacts: "closed", reason: why });
  }
  get canEdit() { return atLeast(this.info?.role, "edit") && !this.info.merged && this.at === null; }
  tellEmbedder() { const { title, type, role } = this.info; embedder.tell({ artifacts: "state", document: this.address, title, type, role }); }

  receive(m) {
    if (m.t === "hello") {
      const before = this.info;
      this.info = m;
      me = m.me ?? me;
      document.title = m.title || m.name;
      this.tellEmbedder();
      // After a lost connection a running app goes on, unless its code has changed.
      if (this.at === null) { if (before && this.frame && (m.data === null || before.view === m.view)) this.refresh(); else this.load(); }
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
      if (this.at === null) { if (m.restart) this.load(); else this.refresh(m.entry.ids, colorOf(m.entry.who)); }
      this.drawBar(); this.drawPanel();
    } else if (m.t === "version") {
      if (this.at !== m.at) return;
      this.old = m;
      this.load();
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
    } else if (m.t === "drafts") {
      if (!this.info) return;
      this.info.drafts = m.drafts;
      const own = m.drafts.find((d) => d.name === this.draft);
      if (own && own.merged !== this.info.merged) { this.info.merged = own.merged; this.refresh(); }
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
      if (!this.socket.send({ ...message, command }) && !["edit", "data"].includes(message.t)) { this.asked.delete(command); resolve({ ok: false, text: "Not connected. Try again in a moment." }); }
    });
  }

  // ---- The frame. The only way in or out is the methods below. ----
  /** Starts with an empty frame. It says when it is ready, and then gets the document. */
  load() {
    this.loads = 0;
    const scripts = this.info.data !== null;
    const frame = h("iframe", { title: this.info.title || this.name });
    frame.setAttribute("sandbox", scripts ? SANDBOX.scripts : SANDBOX.plain);
    frame.setAttribute("referrerpolicy", "no-referrer");
    // A document has no business going anywhere. The policy blocks other sites, this catches the rest.
    frame.addEventListener("load", () => { if (++this.loads > 1 && frame === this.frame) { this.holder.replaceChildren(h("p", { className: "hint", textContent: "This document tried to open another page in its place, so it was closed." })); this.frame = null; } });
    this.frame = frame;
    if (net.fill) net.fill(frame, this.info.type); else frame.src = net.frame(this.info.type);
    this.holder.replaceChildren(frame);
  }
  /** What is on show: now, or an earlier version. */
  get shown() { return this.at === null ? this.info : { ...this.info, ...this.old }; }
  /** Hands the frame the whole document. It works out what is different. An app only gets its data, because its page is already running. */
  refresh(changed, color) {
    if (!this.frame || !this.info) return;
    const { data, view, pictures } = this.shown;
    if (data === null) this.post({ artifact: "show", view, editable: this.canEdit, theme, changed, color });
    else this.post({ artifact: "data", data: JSON.parse(data), pictures });
  }
  post(message) { this.frame?.contentWindow?.postMessage(message, "*"); }
  async fromFrame({ source, data: m }) {
    if (!this.frame || source !== this.frame.contentWindow || !m || typeof m !== "object") return;
    if (m.artifact === "ready") {
      const { data, view, pictures } = this.shown;
      if (data === null) this.refresh(); else this.post({ artifact: "show", view, data: JSON.parse(data), pictures, user: me, theme });
      if (this.at === null && data !== null) this.socket.send({ t: "problem", text: "", command: newId() });
    } else if (m.artifact === "problem" && typeof m.text === "string") {
      toast(`The document reported a problem: ${m.text.slice(0, 200)}`, true);
      if (this.at === null) this.socket.send({ t: "problem", text: m.text.slice(0, 300), command: newId() });
    } else if (m.artifact === "crowded" && typeof m.text === "string") {
      if (this.canEdit) this.socket.send({ t: "problem", text: m.text.slice(0, 300), command: newId() });
    } else if (m.artifact === "edit" && this.at === null && this.info.data === null && typeof m.id === "string" && typeof m.value === "string") {
      const done = await this.ask({ t: "edit", id: m.id, value: m.value, base: typeof m.base === "string" ? m.base : undefined });
      this.post({ artifact: "saved", id: m.id, ok: done.ok });
      if (!done.ok) { toast(done.text, true); this.refresh(); } else if (/Yours were kept/.test(done.text)) toast(done.text.split("\n").at(-1));
    } else if (m.artifact === "data" && Number.isInteger(m.n)) {
      const done = this.at !== null ? { ok: false, text: "This is an earlier version." } : await this.ask({ t: "data", change: m.change });
      if (!done.ok) toast(done.text, true);
      this.post({ artifact: "done", n: m.n, ok: done.ok, text: done.text });
    } else if (m.artifact === "at" && typeof m.id === "string") {
      this.cursor = m.id;
    } else if (m.artifact === "present" && m.on === false) {
      this.presentation(false);
    } else if (m.artifact === "size" && asked.get("fit") === "1" && Number.isFinite(m.height)) {
      embedder.tell({ artifacts: "size", height: Math.ceil(m.height) + this.bar.offsetHeight + this.notice.offsetHeight });
    }
  }

  /** An earlier version, by the number of its last change, or null for now. */
  show(at) {
    this.at = at; this.old = null;
    if (at === null) this.load(); else this.socket.send({ t: "version", at, command: newId() });
    this.drawBar(); this.drawPanel();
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
    const isDraft = this.draft !== "main";
    const drafts = (i?.drafts ?? []).filter((d) => d.merged === null || d.name === this.draft);
    const people = [...new Map(this.present.filter((p) => p.draft === this.draft && (p.kind === "person" || Date.now() - p.at < 60000)).map((p) => [p.name, p])).values()];
    const chip = (p) => {
      const doing = p.kind === "person" ? "looking" : p.tool === "artifact_wait" ? "waiting" : /read|grep/.test(p.tool ?? "") ? "reading" : "working";
      const el = h("span", { className: `chip ${p.kind}`, title: `${p.name}${p.for ? ` for ${p.for}` : ""}: ${p.kind === "person" ? "looking at this" : `agent, ${doing}`}` }, h("i"), h("b", { textContent: p.name }), h("small", { textContent: doing }));
      el.style.setProperty("--who", colorOf(p.name));
      return el;
    };
    const pick = drafts.length ? h("select", { label: "Version", onchange: () => go(pick.value === "main" ? this.name : `${this.name}@${pick.value}`) },
      h("option", { value: "main", textContent: "Main document" }), drafts.map((d) => h("option", { value: d.name, textContent: `Draft: ${d.name}` }))) : null;
    if (pick) pick.value = this.draft;
    const edits = atLeast(i?.role, "edit");
    const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/avif", hidden: true, onchange: () => { if (file.files[0]) this.addPicture(file.files[0]); } });
    this.bar.replaceChildren(...[
      !single && h("button", { className: "back", label: "Back to the list", textContent: "‹", onclick: () => go(null) }),
      h("div", { className: "title" }, h("h2", { textContent: i ? i.title || this.name : this.name })),
      h("div", { className: "people" }, people.map(chip)),
      h("div", { className: "tools" }, pick,
        i?.type === "slides" && h("button", { textContent: "Present", onclick: () => this.presentation(true) }),
        this.canEdit && ["html", "slides"].includes(i.type) && [file, h("button", { textContent: "Add picture", onclick: () => file.click() })],
        i && h("button", { textContent: "History", ariaPressed: panel === "history", onclick: () => togglePanel("history") }),
        i && !isDraft && edits && h("button", { textContent: "New draft", ariaPressed: panel === "draft", onclick: () => togglePanel("draft") }),
        i && isDraft && !i.merged && edits && h("button", { className: "main", textContent: "Merge…", ariaPressed: panel === "merge", onclick: () => togglePanel("merge") }),
        i && !i.merged && (atLeast(i.role, "manage") || (isDraft && edits)) && h("button", { textContent: "Delete…", ariaPressed: panel === "delete", onclick: () => togglePanel("delete") }))].filter(Boolean));
    const say = [];
    if (this.up === false) say.push("Not connected. Trying again. What you change now is sent when the connection is back.");
    if (this.at !== null) { const e = i.history.find((x) => x.seq === this.at); say.push(`An earlier version: after ${e.who}'s change on ${when(e.ts)}.`); }
    else if (isDraft && i) say.push(i.merged ? "This draft has been merged. It can't be changed any more." : "This is a draft. Nothing here is in the main document until you merge it.");
    this.notice.hidden = !say.length;
    const back = async () => {
      const { at } = this;
      this.show(null);
      const done = await this.ask({ t: "restore", at });
      toast(done.ok ? "Restored. The version before it is still in the history." : done.text, !done.ok);
    };
    this.notice.replaceChildren(h("span", { textContent: say.join(" ") }), ...(this.at === null ? [] : [h("button", { textContent: "Back to now", onclick: () => this.show(null) }), ...(edits && !i.merged ? [h("button", { textContent: "Restore this version", onclick: back })] : [])]));
  }

  drawPanel() {
    if (!panel || !this.info) return;
    if (panel === "history") this.drawHistory();
    else if (panel === "draft") this.drawNewDraft();
    else if (panel === "delete") this.drawDelete();
    else if (panel === "merge" && this.info.merged) closePanel();
  }

  drawHistory() {
    const last = this.info.history.at(-1)?.seq;
    const rows = [...this.info.history].reverse().map((e) => {
      const dot = h("i"); dot.style.setProperty("--who", colorOf(e.who));
      const what = e.tool === "artifact_create" ? "Created it" : e.tool === "artifact_merge" ? `Merged the draft "${e.draft}": ${e.what}` : e.tool === "artifact_restore" ? `Went back to an earlier version: ${e.what}` : e.tool === "picture" ? "Added a picture" : e.tool === "typed" ? "Typed in the text" : e.kind === "app" ? `Used the app: ${e.what}` : e.what || "Changed it";
      const current = this.at === null ? e.seq === last : e.seq === this.at;
      return h("li", {}, h("button", { ariaCurrent: String(current), onclick: () => this.show(e.seq === last ? null : e.seq) }, dot,
        h("span", {}, h("b", { textContent: e.for ? `${e.who} for ${e.for}` : e.who }), h("span", { textContent: what }), h("small", { textContent: when(e.ts) }))));
    });
    fillPanel("History", h("p", { className: "hint", textContent: "Pick a change to see the document as it was right after it." }), h("ol", { className: "history" }, rows),
      this.info.more && h("button", { textContent: "Show earlier changes", onclick: () => this.socket.send({ t: "history", at: this.info.history[0].seq, command: newId() }) }));
  }

  drawDelete() {
    const what = this.draft === "main" ? "this document" : "this draft";
    fillPanel(`Delete ${what}`, h("p", { textContent: `It disappears for everybody. For 30 days, ${this.draft === "main" ? "somebody who manages it" : "you"} can ask an agent to bring it back.` }),
      h("button", { className: "main", textContent: `Delete ${what}`, onclick: async () => { const done = await this.ask({ t: "delete" }); if (!done.ok) toast(done.text, true); } }));
  }

  drawNewDraft() {
    if ($("draftname")) return;
    const name = h("input", { id: "draftname", placeholder: "shorter-intro", pattern: "[a-z0-9][a-z0-9-]*", required: true, maxLength: 40 });
    const form = h("form", { onsubmit: async (e) => {
      e.preventDefault();
      const done = await this.ask({ t: "fork", draft: name.value });
      if (done.ok) go(`${this.name}@${name.value}`); else toast(done.text, true);
    } }, h("label", { htmlFor: "draftname", textContent: "Name, in lower case with hyphens" }), name, h("button", { className: "main", textContent: "Make the draft" }));
    fillPanel("New draft", h("p", { textContent: "A draft is a copy to work on without touching this document. Agents reach it under its own name. Merge it when it is ready, or leave it." }), form);
    name.focus();
  }

  async drawMerge(answers = {}) {
    fillPanel("Merge into the main document", h("p", { className: "hint", textContent: "Comparing…" }));
    const done = await this.ask({ t: "merge", commit: false });
    if (panel !== "merge") return;
    if (!done.merge) return fillPanel("Merge into the main document", h("p", { textContent: done.text }));
    const { changes, blended, conflicts, problem, recheck } = done.merge;
    const parts = [["edited", changes.set], ["added", changes.insert], ["moved", changes.move], ["deleted", changes.delete]].filter(([, n]) => n).map(([w, n]) => `${n} ${w}`);
    const button = h("button", { className: "main", textContent: "Merge", onclick: async () => {
      button.disabled = true;
      const merged = await this.ask({ t: "merge", commit: true, answers });
      if (merged.ok) { toast("Merged."); go(this.name); } else { toast("Something changed in the meantime. Look again.", true); this.drawMerge(); }
    } });
    const ready = () => { button.disabled = !!problem || conflicts.some((c) => !answers[c.key]); };
    const plain = (text) => { const t = h("template"); t.innerHTML = text ?? ""; return t.content.textContent.trim().replace(/\s*\n\s*/g, " · ") || text; };
    const choice = (c, side, label) => {
      const id = `${side}-${c.key}`;
      const input = h("input", { type: "radio", name: c.key, id, checked: answers[c.key] === side, onchange: () => { answers[c.key] = side; ready(); } });
      return h("label", { htmlFor: id }, input, h("span", {}, h("b", { textContent: label }), h("span", { textContent: c[side] === null ? "Deleted" : plain(c[side]) })));
    };
    ready();
    fillPanel("Merge into the main document",
      h("p", { textContent: parts.length ? `Fits without a problem: ${parts.join(", ")}.` : conflicts.length ? "Nothing merges by itself." : "The draft changes nothing." }),
      blended.length > 0 && h("section", {}, h("h4", { textContent: "Both changed, in different words. Read these:" }), blended.map((b) => h("blockquote", { textContent: plain(b.text) }))),
      conflicts.length > 0 && h("section", {}, h("h4", { textContent: conflicts.length === 1 ? "One thing to decide" : `${conflicts.length} things to decide` }),
        conflicts.map((c) => h("fieldset", {}, h("legend", { textContent: c.property === "place" ? "Moved to two places" : c.property === "deleted" ? "Deleted on one side, changed on the other" : c.property === "#text" ? "Both rewrote this" : `Both changed "${c.property}"${/^[A-Z]+\d+$/.test(c.node) ? ` of ${c.node}` : ""}` }),
          c.base !== null && h("p", { className: "hint", textContent: `Before: ${plain(c.base)}` }), choice(c, "main", "Keep main"), choice(c, "draft", "Take the draft")))),
      recheck.map((r) => h("p", { textContent: r })),
      problem && h("p", { className: "bad", textContent: `It can't be merged as it is: ${problem}` }),
      button);
  }
}

// ---- The side panel and messages ----
let panel = null;
function togglePanel(name) {
  if (panel === name) { closePanel(); open?.drawBar(); return; }
  panel = name;
  $("panel").replaceChildren();
  if (name === "merge") open.drawMerge(); else open.drawPanel();
  open.drawBar();
}
function fillPanel(title, ...content) {
  const scroll = $("panel").scrollTop;
  $("panel").hidden = false;
  document.body.classList.add("paneled");
  $("panel").replaceChildren(h("header", {}, h("h3", { textContent: title }), h("button", { textContent: "Close", onclick: () => { closePanel(); open?.drawBar(); } })), ...content.flat().filter(Boolean));
  $("panel").scrollTop = scroll;
}
function closePanel() { panel = null; $("panel").hidden = true; $("panel").replaceChildren(); document.body.classList.remove("paneled"); }

let toastTimer = 0;
function toast(text, bad = false) {
  $("toast").textContent = text;
  $("toast").className = bad ? "show bad" : "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").className = ""; }, 6000);
}

setInterval(() => { drawList(); open?.drawBar(); }, 20_000);
if (single) go(single);
else {
  document.body.classList.add("listed");
  drawHome();
  net.list((m) => {
    if (m.t === "list") { docs = m.docs; me = m.me ?? me; }
    if (m.t === "doc") docs = [m.doc, ...(docs ?? []).filter((d) => d.name !== m.doc.name)];
    if (m.t === "gone") docs = (docs ?? []).filter((d) => d.name !== m.name);
    drawList();
  }, (why) => { docs = []; say(why); });
  drawList();
}
window.artifactViewer = { go, get open() { return open; } };
}
