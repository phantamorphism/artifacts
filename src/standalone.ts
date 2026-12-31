// A Worker with nothing but artifacts in it: a server of its own, that anything can use over HTTP, MCP and in a frame.
// It has the viewer at /, and the chat component in it, at /chat. This file isn't in the package.
import { serveChats } from "../chats";
import { serveArtifacts } from "./serve";
import type { ChatEnv } from "chat-component/server";
import type { ArtifactsEnv } from "./env";

export { Artifact } from "./artifact";
export { ArtifactIndex } from "./index-object";

interface Env extends ArtifactsEnv, ChatEnv {
  /** Origins that may show documents in a frame, with spaces between. */
  ARTIFACTS_FRAME_ANCESTORS?: string;
  /** Only in the desktop app, see desktop.ts. */
  DESK?: { getByName(name: string): { secret(): Promise<string> } };
}

let server: ReturnType<typeof serveArtifacts> | undefined;
const documents = (request: Request, env: Env) => (server ??= serveArtifacts({ frameAncestors: (env.ARTIFACTS_FRAME_ANCESTORS ?? "").split(/\s+/).filter(Boolean), chats: "/chat" })).fetch(request, env);

// A chat goes on when nobody asks for anything, and then has only the Worker's own environment. The desktop app keeps its secret elsewhere.
const chats = serveChats({ documents, ready: async (env: Env) => (env.ARTIFACTS_SECRET ? env : { ...env, ARTIFACTS_SECRET: await env.DESK!.getByName("desk").secret() }) });
export class Chat extends chats.Chat {}
export class ChatDesk extends chats.Desk {}

export default {
  fetch: (request, env) => (new URL(request.url).pathname.startsWith("/chat/") ? chats.fetch(request, env) : documents(request, env)),
} satisfies ExportedHandler<Env>;
