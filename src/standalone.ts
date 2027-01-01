// A Worker with nothing but artifacts in it: a server of its own, that anything can use over HTTP, MCP and in a frame.
// It has the viewer at /, and the chat component in it, at /chat. This file isn't in the package.
import { serveChats } from "../chats";
import { fromEnv } from "../identity";
import { serveArtifacts } from "./serve";
import type { ChatEnv } from "chat-component/server";
import type { ArtifactsEnv } from "./env";

export { Artifact } from "./artifact";
export { ArtifactIndex } from "./index-object";

interface Env extends ArtifactsEnv, ChatEnv {
  /** Origins that may show documents in a frame, with spaces between. */
  ARTIFACTS_FRAME_ANCESTORS?: string;
  /** Cloudflare Access, if it stands in front of /v1/sign-in. See artifacts/identity. */
  ARTIFACTS_ACCESS_TEAM?: string; ARTIFACTS_ACCESS_AUD?: string;
}

let server: ReturnType<typeof serveArtifacts> | undefined;
const documents = (request: Request, env: Env) => (server ??= serveArtifacts({ frameAncestors: (env.ARTIFACTS_FRAME_ANCESTORS ?? "").split(/\s+/).filter(Boolean), chats: "/chat", signIn: fromEnv(env) })).fetch(request, env);

const chats = serveChats({ documents });
export class Chat extends chats.Chat {}
export class ChatDesk extends chats.Desk {}

export default {
  fetch: (request, env) => (new URL(request.url).pathname.startsWith("/chat/") ? chats.fetch(request, env) : documents(request, env)),
} satisfies ExportedHandler<Env>;
