// A Worker with nothing but artifacts in it: a server of its own, that anything can use over HTTP, MCP and in a frame.
// It has the viewer at / and, when one of the plugins finds what it needs, a chat in it. This file isn't in the package.
import { chat } from "../chat";
import { serveArtifacts } from "./serve";
import type { ArtifactsEnv } from "./env";

export { Artifact } from "./artifact";
export { ArtifactIndex } from "./index-object";

interface Env extends ArtifactsEnv {
  /** Origins that may show documents in a frame, with spaces between. */
  ARTIFACTS_FRAME_ANCESTORS?: string;
}

let server: ReturnType<typeof serveArtifacts> | undefined;
export default {
  fetch(request, env) {
    server ??= serveArtifacts({ frameAncestors: (env.ARTIFACTS_FRAME_ANCESTORS ?? "").split(/\s+/).filter(Boolean), chat: chat() });
    return server.fetch(request, env);
  },
} satisfies ExportedHandler<Env>;
