// What stands behind the viewer's chat, on the server. The server asks its plugins in turn, and the first one that finds
// what it needs answers everybody. The types are the contract, so this file is also what the plugins here are written against.
import type { AgentEvent, AgentRequest } from "./agent.js";
export type { AgentEvent, AgentRequest } from "./agent.js";

/** What somebody wrote, and what was said before in the same conversation, oldest first. */
export type Asked = AgentRequest & { before: { from: "person" | "agent"; text: string }[] };
export interface ToolSpec { name: string; description: string; /** JSON Schema. */ input_schema: Record<string, unknown> }
/** The documents' tools, in the name of the person who asks. They can do what that person may do, and no more. */
export interface Tools {
  tools(): Promise<ToolSpec[]>;
  /** callId: the same for a call that is sent twice. */
  call(tool: string, input: unknown, callId?: string): Promise<{ ok: boolean; code: string; text: string; note: string | null }>;
}
/**
 * Answers one request. It changes documents only with the tools, and people see that as it happens. Returning means
 * finished, throwing means failed, and the person sees the error's message. When signal aborts, they pressed Stop.
 */
export type Provider = (asked: Asked, tools: Tools, signal: AbortSignal) => AsyncIterable<AgentEvent>;

/** A Worker's bindings, with the settings and secrets among them. */
export type Env = Record<string, unknown>;
export interface ChatPlugin {
  /** What ARTIFACTS_CHAT says to pick this one. */
  name: string;
  /** What has to be there, in a sentence. People see it when ARTIFACTS_CHAT asks for this one and it isn't. */
  needs: string;
  /** Whether it can answer here, and as whom. null: it can't, so the next one is asked. Called often, so it has to be quick. */
  find(env: Env): Promise<Found | null> | Found | null;
}
export interface Found {
  /** Shown to people, in the chat and in the history of what it changed. */
  name: string;
  provider: Provider;
}

/** For serveArtifacts({ chat }). */
export interface Chat {
  /** Who answers here. With a problem instead of a provider, people see what is wrong. null: there is no chat. */
  behind(env: Env): Promise<Found | { name: string; problem: string } | null>;
}
export interface ChatOptions {
  /** In the order in which they are asked. The five that come with it if left out. */
  plugins?: ChatPlugin[];
}
export function chat(options?: ChatOptions): Chat;

/** Claude over Anthropic's API: ANTHROPIC_API_KEY. */
export const anthropic: ChatPlugin;
/** Anything that speaks OpenAI's chat completions, such as OpenRouter: OPENAI_API_KEY or OPENROUTER_API_KEY, OPENAI_BASE_URL. */
export const openai: ChatPlugin;
/** Claude Code on the machine of the helper, with its own sign-in: ARTIFACTS_CHAT_HELPER. */
export const claudeCode: ChatPlugin;
/** The same with Codex. */
export const codex: ChatPlugin;
/** Cloudflare's Workers AI, over the binding AI. */
export const workersAI: ChatPlugin;
/** These five, in the order in which they are asked. */
export const builtInPlugins: ChatPlugin[];
