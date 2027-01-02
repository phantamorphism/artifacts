// The agents that are connected in somebody's name, and ending one of them. What an agent is called comes from whoever made
// its pass, so it is only ever text. The server decides who may see this, and gives nobody more than their own.
import { ask, h, toast } from "@phantamorphism/palette";
import { agent } from "./agent.js";

const date = (ts) => new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short", ...(new Date(ts).getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
const DOES = { view: "Only reads your documents.", edit: "Reads and changes your documents. It can’t share or delete them.", manage: "Reads, changes, shares and deletes your documents." };
const MAY = { view: "may only read", edit: "may change", manage: "may change, share and delete" }, ORDER = ["view", "edit", "manage"];
const EVERYONE = { view: "read", edit: "change", manage: "change, share and delete" };
const NAMED = 4;

/** What a connection allows, in words. */
export function allows({ max, document, grant, share }) {
  const most = (role) => MAY[ORDER[Math.min(ORDER.indexOf(role), ORDER.indexOf(max))]];
  const only = grant ? Object.entries(grant).filter(([name]) => !document || name === document) : document ? [[document, max]] : null;
  const what = !only ? DOES[max] : !only.length ? "Opens no document at all." : `Nothing but ${only.slice(0, NAMED).map(([name, role]) => `${name} (${most(role)})`).join(", ")}${only.length > NAMED ? ` and ${only.length - NAMED} more` : ""}.`;
  return !only && max !== "view" && share ? `${what} What it makes, everyone here may ${EVERYONE[share]}.` : what;
}

/** list: asks for them. end: ends one. Both answer with what the server said. ago: how long since, in words. */
export async function showConnections({ list, end, ago }) {
  const rows = h("ul", { class: "ui-list joined", "aria-live": "polite" }), dialog = ask({ title: "Connected agents", className: "wide", yes: null, no: "Close",
    text: "Programs such as Claude Code that work in your name, with a pass of their own. The agent in the chat isn’t here, because it has one only while it answers you.", body: rows });
  const say = (text) => rows.replaceChildren(h("li", { class: "none" }, text));
  const row = (c) => {
    const name = c.name ?? c.agent;
    const button = h("button", { type: "button", class: "ui-button", "aria-label": `Disconnect ${name}`, onclick: async () => {
      const done = await ask({ title: `Disconnect ${name}?`, text: "It is out at once, also where it is working now. Your other agents go on. To let it in again, you have to connect it anew.", yes: "Disconnect", danger: true, async run() {
        const said = await end(c.id).catch(() => ({ ok: false, text: "Not connected. Try again in a moment." }));
        if (!said.ok && said.code !== "no_such_connection") throw new Error(said.text);
      } });
      if (!done) return;
      toast(`${name} is disconnected.`);
      await draw();
      rows.closest("dialog")?.querySelector("footer button")?.focus();
    } }, "Disconnect");
    return h("li", { class: "one" }, agent(), h("div", { class: "what" }, h("b", {}, name, c.agent.toLowerCase() !== name.toLowerCase() && h("span", {}, ` ${c.agent}`)), h("span", {}, allows(c)), h("span", { class: "faint" }, `Last used ${ago(c.last, true)}. Made on ${date(c.made)}, good until ${date(c.until)}.`)), button);
  };
  async function draw() {
    const said = await list().catch(() => null);
    if (!said?.ok) return say(said?.text ?? "Not connected. Try again in a moment.");
    if (!said.connections.length) return say("None is connected.");
    rows.replaceChildren(...said.connections.map(row));
  }
  say("Loading…");
  draw();
  return dialog;
}
