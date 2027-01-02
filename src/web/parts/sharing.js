// Who a document is shared with, and the log of that, beside the document. Only for those who manage it: to nobody else does the
// server give any of this, see sharing() in src/artifact.ts. Names and IDs come from other people, so they are only ever text.
import { ask, find, h, icon } from "@phantamorphism/palette";

const ROLES = ["view", "edit", "manage"], CAN = { view: "can view", edit: "can edit", manage: "can manage" }, COULD = { view: "could view", edit: "could edit", manage: "could manage" };
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const SUBJECT = /^(user|agent|group):[^\s/]{1,128}$/;
const KIND = { user: "A person", agent: "An agent", group: "A group" };
const kindOf = (who) => who.slice(0, who.indexOf(":")), idOf = (who) => who.slice(who.indexOf(":") + 1);
/** An ID can be long. Its two ends tell it from others, and all of it is in the tip. */
const short = (id) => (id.length > 24 ? `${id.slice(0, 15)}…${id.slice(-6)}` : id);
const MOST = 50; // rows, until somebody wants all of them
const MOST_SAID = 12;
const NO_LINE = { ok: false, text: "Not connected. Try again in a moment." };

export class Sharing {
  /** doc: the open document. use: what the viewer has for this already. */
  constructor(doc, use) { Object.assign(this, { doc, use, now: null, problem: null, all: false, loading: false, again: false }); }

  show(el) { this.el = el; if (!this.now && !this.loading) this.load(); this.draw(); }
  /** Asks again. What is on show stays until the answer is here. */
  async load() {
    if (this.loading) { this.again = true; return; }
    this.loading = true;
    do {
      this.again = false;
      const found = await this.use.net.sharing(this.doc.name).catch(() => NO_LINE);
      this.problem = found.ok ? null : found.text;
      if (found.ok) this.now = found;
    } while (this.again);
    this.loading = false;
    this.draw();
  }
  async earlier() {
    const { now } = this, more = await this.use.net.sharing(this.doc.name, now.log.at(-1).n).catch(() => NO_LINE);
    if (!more.ok) return this.use.toast(more.text, true);
    if (now !== this.now) return; // it has been asked for anew, from the top
    this.now = { ...now, log: [...now.log, ...more.log], more: more.more };
    this.draw();
  }

  get me() { return this.now.you[0]; }
  /** What somebody is called here, the reader too. */
  nameOf(who, name) { return who === "everyone" ? "Everyone" : who === this.me ? "You" : name || short(idOf(who)); }

  // ---- Changing it ----
  /** role: null takes somebody off. as: what they are called, when they aren't on the list yet. */
  async give(who, role, as) {
    const { now, use } = this, { me } = this;
    const members = Object.fromEntries(now.members.map((m) => [m.who, m.role])), had = (who === "everyone" ? now.everyone : members[who]) ?? null;
    if (had === role) return;
    const everyone = who === "everyone" ? role : now.everyone, change = who === "everyone" ? { everyone } : { members: { [who]: role } };
    if (who !== "everyone") members[who] = role;
    if (me && everyone !== "manage" && !Object.values(members).includes("manage")) {
      if (who === me) return use.toast("Somebody has to manage it. Let somebody else do that first.", true);
      // It was "everyone" alone that let anybody manage it. Then the one who ends that is who does it from now on.
      members[me] = "manage";
      change.members = { ...change.members, [me]: "manage" };
    }
    const mine = ROLES[Math.max(...[everyone, ...now.you.map((name) => members[name])].map((r) => ROLES.indexOf(r)))] ?? null;
    if (me && mine !== "manage" && !(await ask(mine ? { title: "Stop managing it yourself?", text: `You ${CAN[mine]} it after that, and can't take this back yourself. Whoever still manages it can.`, yes: "Stop managing", danger: true }
      : { title: "Take yourself off?", text: "The document closes, and you can't open it any more. Whoever still manages it can let you in again.", yes: "Take me off", danger: true }))) return;
    const done = await use.net.share(this.doc.name, change).catch(() => NO_LINE);
    // Who has just taken themselves off gets no answer about the document any more.
    if (!done.ok && (mine !== null || done.code !== "no_such_artifact")) use.toast(done.text, true);
    else if (mine === "manage") {
      const name = this.nameOf(who, now.members.find((m) => m.who === who)?.name ?? as);
      if (!role) use.toast(who === "everyone" ? "It isn't shared with everyone any more." : `Took ${name} off.`, false, { label: "Undo", run: () => this.give(who, had, name) });
      else if (!had) use.toast(`${name} ${CAN[role]} it now.`);
    }
    if (mine === "manage") await this.load();
    return done.ok;
  }
  /** Only people that the reader knows of already are offered. Anybody else is found by their whole name, or by their ID. */
  async add() {
    const { now, use } = this, there = new Set([...now.members.map((m) => m.who), this.me]);
    const row = ({ who, name }) => ({ name: name || short(idOf(who)), icon: { user: "person", agent: "agent", group: "group" }[kindOf(who)], note: name ? short(idOf(who)) : KIND[kindOf(who)], who, called: name });
    const chosen = await find({ hint: "Who to share it with", icon: "share", empty: "Write somebody's whole name, as they have it here, or an ID such as user:42 or group:team", list: async (words) => {
      const has = (text) => !!text && text.toLowerCase().includes(words.toLowerCase());
      const rows = now.known.filter((k) => !there.has(k.who) && (has(k.name) || has(k.who))).slice(0, 30);
      if (words.length > 1 && !SUBJECT.test(words)) {
        await use.pause(200); // not at every letter
        const { people = [] } = await use.net.called(this.doc.name, words).catch(() => ({}));
        for (const { id, name } of people) if (!there.has(`user:${id}`) && !rows.some((r) => r.who === `user:${id}`)) rows.push({ who: `user:${id}`, name });
      }
      if (SUBJECT.test(words) && !there.has(words) && !rows.some((r) => r.who === words)) rows.push({ who: words, name: null });
      return rows.map(row);
    } });
    if (chosen && this.now && await this.give(chosen.who, "view", chosen.called)) this.focus(`r:${chosen.who}`); // from there it is one step to another role
  }
  focus(key) { if (this.el && this.use.showing(this)) [...this.el.querySelectorAll("[data-key]")].find((b) => b.dataset.key === key)?.focus(); }

  // ---- Showing it ----
  draw() {
    const { el, use, now, problem } = this;
    if (!el || !use.showing(this)) return;
    const inside = el.contains(document.activeElement);
    use.redraw(el, [this.doc.name, now, problem, this.all, use.day(Date.now())], () => (!now ? h("p", { class: "ui-label", role: "status" }, problem ?? "Loading…")
      : [problem && h("p", { class: "ui-bad", role: "alert" }, problem), this.list(), h("h2", {}, "What was changed"), this.log()]));
    // Whoever was taken off has taken the keyboard's place with them.
    if (inside && !el.contains(document.activeElement)) this.focus("add");
  }
  list() {
    const { now, me } = this, rank = (m) => (m.who === me ? 9 : ROLES.indexOf(m.role));
    const members = [...now.members].sort((a, b) => rank(b) - rank(a) || this.nameOf(a.who, a.name).localeCompare(this.nameOf(b.who, b.name))), shown = this.all ? members : members.slice(0, MOST);
    return [h("h2", {}, "Who can open it"),
      h("ul", { class: "shared" }, this.row({ who: "everyone", role: now.everyone }, 0), shown.map((m, i) => this.row(m, i + 1))),
      shown.length < members.length && h("button", { type: "button", class: "ui-button ui-plain", "data-key": "all", onclick: () => { this.all = true; this.draw(); this.focus("add"); } }, `Show all ${members.length}`),
      h("button", { type: "button", class: "ui-button", "data-key": "add", onclick: () => this.add() }, icon("plus"), "Add somebody…"),
      h("p", { class: "aside" }, "Only those who manage the document see this.")];
  }
  row({ who, role, name = null }, i) {
    const all = who === "everyone", called = this.nameOf(who, name), sub = all ? "Whoever gets in here" : who === this.me ? name && name !== "Me" ? name : "" : name ? `${kindOf(who) === "user" ? "" : `${KIND[kindOf(who)]}, `}${short(idOf(who))}` : KIND[kindOf(who)];
    const says = role ? capital(CAN[role]) : "No access", id = `role-${i}`;
    const pick = (to, text) => h("button", { type: "button", "aria-checked": to === role, onclick: () => this.give(who, to) }, text);
    return h("li", {}, all ? h("span", { class: "sign" }, icon("everyone")) : this.faceOf(who, name),
      h("span", { class: "who" }, h("b", { title: called }, called), sub && h("small", { title: all ? null : idOf(who) }, sub)),
      h("button", { type: "button", class: "ui-button ui-plain role", id, "data-key": `r:${who}`, "aria-label": `${called}: ${says}` }, says, h("i", { class: "caret" })),
      h("ui-menu", { for: id, align: "end" }, h("div", { role: "group", "aria-label": called }, all && pick(null, "No access"), ROLES.map((r) => pick(r, capital(CAN[r])))),
        !all && [h("hr"), h("button", { type: "button", class: "ui-danger", onclick: () => this.give(who, null) }, icon("close"), who === this.me ? "Take yourself off…" : "Take off")]),
      all && role && role !== "view" && h("p", { class: "warns" }, icon("warn"), role === "manage" ? "Whoever gets in here can change it, share it on and delete it." : "Whoever gets in here can change it."));
  }
  faceOf(who, name) {
    const kind = kindOf(who);
    if (kind === "group") return h("span", { class: "sign" }, icon("group"));
    return this.use.face({ name: name || idOf(who), kind: kind === "agent" ? "agent" : "person", ...(who === this.me && { by: this.use.mine() }) }, { big: true });
  }

  log() {
    const { now, use } = this;
    if (!now.log.length) return h("p", { class: "aside" }, "Nothing since this log began. From now on every change is written down here.");
    let before = null;
    return [now.log.flatMap((e) => {
      const title = use.day(e.ts), head = title !== before && h("h3", {}, before = title), kind = e.by.slice(0, e.by.indexOf("/")), author = { who: e.name, by: e.mark, for: e.for, kind: kind === "agent" ? "agent" : "person" };
      const name = e.how === "found" ? "Already so" : kind === "system" ? "The server" : use.named(author);
      const said = this.say(e), rest = said.length - MOST_SAID;
      return [head, h("div", { class: "time" }, e.how === "found" || kind === "system" ? h("span", { class: "sign" }, icon(e.how === "found" ? "history" : "device")) : use.face(author),
        h("b", {}, name, e.for && h("span", {}, ` for ${use.whom(author)}`)), h("small", { title: use.when(e.ts) }, use.clock(e.ts)),
        h("div", { class: "what" }, said.slice(0, MOST_SAID).map((line) => h("p", {}, line)), rest > 0 && h("p", {}, `and ${rest} more`)))];
    }), now.more && h("button", { type: "button", class: "ui-button", "data-key": "earlier", onclick: () => this.earlier() }, "Show earlier changes")];
  }
  say({ how, changes, by }) {
    const lines = changes.map(({ who, name, from, to }) => {
      const called = this.nameOf(who, name), all = who === "everyone";
      if (!to) return all ? `Closed it to everyone, who ${COULD[from]}` : `Took ${called === "You" ? "you" : called} off, who ${COULD[from]}`;
      if (how !== "share") return `${called} ${CAN[to]}`;
      return `${called} ${CAN[to]} now${from ? `, and ${COULD[from]} before` : ""}`;
    });
    if (how !== "create") return lines;
    // That its maker manages it goes without saying.
    return ["Made it", ...lines.filter((_, i) => !(changes[i].to === "manage" && changes[i].who === `user:${by.split("/")[1]}`))];
  }
}
