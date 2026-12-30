import { embedArtifact } from "/artifacts/embed.js";

const $ = (selector) => document.querySelector(selector);
const say = (text) => { $("output").textContent = text; };
let view;

/** The adapter between the viewer and this page's agent, which runs on the server. It carries requests there and events back. */
const said = new Map(); // what was said, by conversation
const agent = {
  name: "Helper",
  async *respond(request, { signal }) {
    const before = said.get(request.conversation) ?? [];
    said.set(request.conversation, [...before, { from: "person", text: request.text }]);
    const response = await fetch("/agent", { method: "POST", body: JSON.stringify({ ...request, before }), signal });
    if (!response.ok) throw new Error(await response.text());
    let rest = "";
    for await (const text of pieces(response.body)) {
      const lines = (rest + text).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.type === "text" || event.type === "question") said.get(request.conversation).push({ from: "agent", text: event.text });
        yield event;
      }
    }
  },
};
/** Not every browser lets you go through a stream with for await. */
async function* pieces(stream) {
  const reader = stream.getReader(), decoder = new TextDecoder();
  try { for (;;) { const { value, done } = await reader.read(); if (done) return; yield decoder.decode(value, { stream: true }); } } finally { reader.cancel().catch(() => {}); }
}

for (const button of ["mia", "leo", "kim"].map((id) => $(`#${id}`))) button.onclick = async () => {
  await fetch(`/i-am/${button.id}`, { method: "POST" });
  for (const other of document.querySelectorAll("header button")) { other.setAttribute("aria-pressed", String(other === button)); other.disabled = false; }
  view?.close();
  // No document named, so it shows the list of everything this person has access to.
  view = embedArtifact($("main"), { url: "/artifacts", agent, pass: () => fetch("/pass").then((r) => r.text()), onClosed: say });
  say("");
};

$("#connect").onclick = async () => {
  const { url, headers } = await (await fetch("/connect")).json();
  say(`claude mcp add --transport http artifacts ${url} --header "Authorization: ${headers.Authorization}"`);
};
