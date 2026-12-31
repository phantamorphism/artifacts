// The browser's end of the chat: an adapter for embedArtifact that sends requests to your server and reads the answer,
// a line of JSON per event, as answer() in provider.ts writes it.
//
//   embedArtifact(element, { url, pass, agent: agentAt("/agent", { name: "Claude" }) });

export function agentAt(url, { name, headers = () => ({}) }) {
  const said = new Map(); // what was said, by conversation. The page forgets it when it is loaded again
  return {
    name,
    async *respond(request, { signal }) {
      const before = said.get(request.conversation) ?? [];
      const now = [...before, { from: "person", text: request.text }];
      said.set(request.conversation, now);
      const response = await fetch(url, { method: "POST", body: JSON.stringify({ ...request, before }), headers: { "content-type": "application/json", ...await headers() }, signal });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).text ?? `The server answered ${response.status}.`);
      let answer = "";
      const keep = () => { if (answer.trim()) now.push({ from: "agent", text: answer.trim() }); answer = ""; };
      try {
        for await (const event of lines(response.body)) {
          if (event.error) throw new Error(event.error);
          if (event.type === "text") answer += event.text;
          if (event.type === "question") answer += `\n\n${event.text}`;
          yield event;
        }
      } finally { keep(); }
    },
  };
}

/** Not every browser lets you go through a stream with for await. */
async function* lines(stream) {
  const reader = stream.getReader(), decoder = new TextDecoder();
  let rest = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const parts = (rest + (done ? "" : decoder.decode(value, { stream: true }))).split("\n");
      rest = done ? "" : parts.pop();
      for (const part of parts) if (part) yield JSON.parse(part);
      if (done) return;
    }
  } finally { reader.cancel().catch(() => {}); }
}
