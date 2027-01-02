// Puts a document into any page. No dependencies, no build step.
//
//   import { embedArtifact } from "artifacts/embed";
//   const view = embedArtifact(element, { url: "/artifacts", document: "launch-plan", pass: () => fetch("/api/artifact-pass").then((r) => r.text()) });
//
// With `agent`, an agent of yours answers in the viewer's chat, in place of the one that the server may have. You bring what answers:
//
//   agent: { name: "Helper", async *respond({ conversation, text, document, selection }, { signal }) { yield "I'm on it."; … } }
//
// The pass goes to the frame as a message and to nowhere else: it isn't in an address, a log or this page's storage.

export function embedArtifact(element, { url, pass, document: name, bar = true, fit = false, theme, agent, sharing = true, onState, onClosed, title = "Document" }) {
  const base = new URL(url.replace(/\/?$/, "/"), location.href);
  const frame = window.document.createElement("iframe");
  const options = new URLSearchParams({ ...(name && { doc: name }), ...(!bar && { bar: "0" }), ...(fit && { fit: "1" }), ...(theme && { theme }), ...(agent ? { agent: agent.name || "Agent" } : agent === false && { chat: "0" }), ...(!sharing && { sharing: "0" }) });
  frame.src = `${new URL("view", base)}#${options}`;
  frame.title = title;
  frame.allow = "fullscreen";
  frame.style.cssText = "display:block;width:100%;height:100%;border:0";
  const send = (message) => frame.contentWindow?.postMessage(message, base.origin);

  /** What the agent is doing at the moment, by number, each with the way to stop it. */
  const runs = new Map();
  const answer = async (run, request) => {
    const stop = new AbortController();
    runs.set(run, stop);
    const tell = (more) => { if (runs.get(run) === stop) send({ artifacts: "agent", run, ...more }); };
    try {
      for await (const event of agent.respond(request, { signal: stop.signal })) {
        if (stop.signal.aborted) return;
        tell({ event: typeof event === "string" ? { type: "text", text: event } : event });
      }
      tell({ end: true });
    } catch (e) { tell({ end: true, error: String(e?.message ?? e) }); } finally { runs.delete(run); }
  };
  const halt = (run) => { const stop = runs.get(run); runs.delete(run); stop?.abort(); };

  const listen = async ({ source, origin, data: m }) => {
    if (source !== frame.contentWindow || origin !== base.origin || !m || typeof m !== "object") return;
    if (m.artifacts === "pass?") {
      try { send({ artifacts: "pass", pass: await (typeof pass === "function" ? pass() : pass) }); } catch { send({ artifacts: "pass", pass: null }); }
    } else if (m.artifacts === "agent" && agent && !runs.has(m.run)) answer(m.run, m.request);
    else if (m.artifacts === "agent-stop") halt(m.run);
    else if (m.artifacts === "state") onState?.({ document: m.document, title: m.title, type: m.type, role: m.role });
    else if (m.artifacts === "closed") onClosed?.(m.reason);
    else if (m.artifacts === "size" && fit && Number.isFinite(m.height)) frame.style.height = `${Math.min(Math.max(m.height, 80), 20000)}px`;
  };
  addEventListener("message", listen);
  element.replaceChildren(frame);

  return {
    frame,
    /** Shows another document in the same frame. */
    open: (name) => send({ artifacts: "open", document: name }),
    setTheme: (theme) => send({ artifacts: "theme", theme }),
    close() { removeEventListener("message", listen); [...runs.keys()].forEach(halt); frame.remove(); },
  };
}
