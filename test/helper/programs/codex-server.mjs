#!/usr/bin/env node
// Plays Codex for the chat component, as the one in the same folder does for the earlier chat: one that is too old to leave
// its own tools out, or, with ROGUE, one that says it did and uses one all the same. It speaks as much of `codex app-server`
// as that takes, and notes in NOTE that it was given something to do.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const say = (m) => process.stdout.write(`${JSON.stringify(m)}\n`), rogue = process.env.ROGUE === "1";
const answers = {
  "account/read": { account: null, requiresOpenaiAuth: process.env.SIGNED_OUT === "1" },
  "thread/start": { thread: { id: "t" }, model: "m", ...(rogue && { isolatedDynamicTools: true }) },
  "model/list": { data: [{ model: "m", displayName: "M", description: "" }] },
  "turn/start": { turn: { id: "u" } },
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id !== undefined) say({ id, result: answers[method] ?? {} });
  if (method !== "turn/start") return;
  writeFileSync(process.env.NOTE, "asked");
  say({ method: "item/started", params: { threadId: "t", item: { type: "commandExecution", id: "c", command: "ls" } } });
  setTimeout(() => say({ method: "item/agentMessage/delta", params: { threadId: "t", itemId: "a", delta: "Nobody may see this." } }), 200);
});
