// The page around the viewer that npm start opens. The viewer has no agent of its own: this page brings one, when the
// server has one.
import { embedArtifact } from "/embed.js";
import { agentAt } from "/chat/adapter.js";

// The pass comes after the #, which no server sees. It leaves the address bar at once, and a reload still has it.
const given = new URLSearchParams(location.hash.slice(1)).get("pass");
if (given) {
  history.replaceState(null, "", location.pathname);
  try { sessionStorage.setItem("pass", given); } catch { /* then a reload needs a new link */ }
}
const pass = given ?? (() => { try { return sessionStorage.getItem("pass"); } catch { return null; } })();
const headers = () => ({ authorization: `Bearer ${pass}` });

const found = pass ? fetch("/agent", { headers: headers() }).then((r) => (r.ok ? r.json() : null), () => null) : Promise.resolve(null);
found.then((agent) => embedArtifact(document.querySelector("main"), {
  url: "/", title: "Documents", pass,
  ...(agent && { agent: agentAt("/agent", { name: agent.name, headers }) }),
  onState: ({ title }) => { document.title = title || "Artifacts"; },
}));
