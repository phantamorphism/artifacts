// A stand-in for an agent, so that the panel can be tried without a model. It understands almost nothing: it puts what
// somebody writes into the document. Everything around that is as it would be for a real one: it gets the request that
// the viewer sent, works with the tools and a pass for that person, says what it is doing, and asks when it has to.
//
// To use a real one, give `request.text`, the selection as a quote, and `await session.tools()` to your model, run the
// tools it asks for with `session.call`, and yield what it says.
import type { Session } from "artifacts/client";
import type { AgentEvent, AgentRequest } from "artifacts/agent";

/** What was said before in this conversation, which the page keeps and sends along. */
export type Asked = AgentRequest & { before: { from: "person" | "agent"; text: string }[] };

const WHERE = ["After what I selected", "At the end"];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
/** "Trip: socks, a torch" is a name and two things. */
const parts = (text: string) => {
  const [, title, rest] = /^([^:]{1,80}):\s*([\s\S]+)$/.exec(text) ?? [null, null, text];
  return { title, items: rest!.split(/[,\n]+/).map((t) => t.trim()).filter(Boolean).slice(0, 100) };
};

export async function* helper({ text, document, selection, before }: Asked, session: Session): AsyncGenerator<AgentEvent> {
  const must = async (tool: string, input: object) => {
    const { ok, code, text } = await session.call(tool, input);
    if (!ok) throw Object.assign(new Error(text), { code });
    return text;
  };

  if (!document) {
    const { title, items } = parts(text);
    yield { type: "activity", text: "Making a checklist" };
    await pause(600);
    const artifact = `list-${crypto.randomUUID().slice(0, 8)}`;
    await must("artifact_create", { artifact, type: "checklist", title: title ?? "New list" });
    yield { type: "open", document: artifact };
    for (const item of items) { yield { type: "activity", text: `Adding ${item}` }; await must("artifact_checklist_add", { artifact, items: [item] }); await pause(400); }
    yield { type: "text", text: `Here is your list, with ${items.length === 1 ? "one thing" : `${items.length} things`} on it. ` };
    yield { type: "text", text: "Write more, with commas between, and I'll add it." };
    return;
  }

  const artifact = document.address;
  yield { type: "activity", text: "Reading the document" };
  await must("artifact_read", { artifact });
  await pause(500);

  if (document.type === "checklist") {
    const { items } = parts(text);
    yield { type: "activity", text: "Adding to the list" };
    await must("artifact_checklist_add", { artifact, items });
    yield { type: "text", text: `Added ${items.join(", ")}.` };
  } else if (document.type === "html") {
    // The answer to its own question comes as a request like any other.
    const asked = before.at(-1)?.from === "agent" && WHERE.includes(text) ? before.findLast((b) => b.from === "person")!.text : null;
    if (!asked && selection?.ids.length) { yield { type: "question", text: "Where should that go?", options: WHERE }; return; }
    const id = asked && text === WHERE[0] ? selection?.ids.at(-1) : null;
    yield { type: "activity", text: "Writing" };
    const line = id ? (await must("artifact_grep", { artifact, pattern: ".", node: id })).split("\n").find((l) => l.includes(`id="${id}"`)) : null;
    const paragraph = `<p>${escape(asked ?? text)}</p>`;
    // Only where a paragraph may stand: next to another one or a heading. Otherwise at the end.
    if (line && /^<(p|h[1-6]) /.test(line)) await must("artifact_edit", { artifact, old_string: line, new_string: `${line}\n${paragraph}` });
    else await must("artifact_edit", { artifact, old_string: "</article>", new_string: `${paragraph}\n</article>` });
    yield { type: "text", text: "It's in. I'm only a stand-in, so I wrote it down word for word." };
  } else yield { type: "text", text: `I'm only a stand-in for an agent, and this is ${document.type}. I can add to a document or a checklist.` };
}
