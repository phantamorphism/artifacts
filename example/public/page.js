import { embedArtifact } from "/artifacts/embed.js";

const $ = (selector) => document.querySelector(selector);
const say = (text) => { $("output").textContent = text; };
let view, open;

for (const button of ["mia", "leo", "kim"].map((id) => $(`#${id}`))) button.onclick = async () => {
  await fetch(`/i-am/${button.id}`, { method: "POST" });
  for (const other of document.querySelectorAll("header button")) { other.setAttribute("aria-pressed", String(other === button)); other.disabled = false; }
  view?.close();
  open = null;
  // No document named, so it shows the list of everything this person has access to.
  view = embedArtifact($("main"), { url: "/artifacts", pass: () => fetch("/pass").then((r) => r.text()), onState: (state) => { open = state; }, onClosed: (reason) => { open = null; say(reason); } });
  say("");
};

$("#agent").onclick = async () => {
  if (open?.type !== "html") return say("Open a text document first.");
  const answer = await (await fetch("/agent", { method: "POST", body: JSON.stringify({ artifact: open.document, words: `Added at ${new Date().toLocaleTimeString()}` }) })).json();
  say(answer.ok ? "" : answer.text);
};
$("#connect").onclick = async () => {
  const { url, headers } = await (await fetch("/connect")).json();
  say(`claude mcp add --transport http artifacts ${url} --header "Authorization: ${headers.Authorization}"`);
};
