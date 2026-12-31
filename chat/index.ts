// The chat behind the viewer: which plugin answers. The first that finds what it needs, unless ARTIFACTS_CHAT names one.
import type { Chat, ChatOptions, ChatPlugin } from "../types/chat";
import { anthropic } from "./anthropic";
import { claudeCode, codex } from "./cli";
import { openai } from "./openai";
import { workersAI } from "./workers-ai";

export { anthropic, claudeCode, codex, openai, workersAI };
export type * from "../types/chat";

/** Keys first, then what is signed in on this machine, and Workers AI last, because it needs nothing but a binding. */
export const builtInPlugins: ChatPlugin[] = [anthropic, openai, claudeCode, codex, workersAI];

export function chat({ plugins = builtInPlugins }: ChatOptions = {}): Chat {
  return {
    async behind(env) {
      const wanted = typeof env.ARTIFACTS_CHAT === "string" ? env.ARTIFACTS_CHAT.trim() : "";
      if (wanted === "off") return null;
      if (!wanted) {
        for (const plugin of plugins) { const found = await plugin.find(env); if (found) return found; }
        return null;
      }
      // Somebody has said which one, so nothing else takes its place without a word.
      const plugin = plugins.find((p) => p.name === wanted);
      if (!plugin) return { name: "Chat", problem: `ARTIFACTS_CHAT is "${wanted.slice(0, 40)}", and there is no such plugin here. There are ${plugins.map((p) => p.name).join(", ")}, or off.` };
      return await plugin.find(env) ?? { name: "Chat", problem: `ARTIFACTS_CHAT is ${plugin.name}. ${plugin.needs}` };
    },
  };
}
