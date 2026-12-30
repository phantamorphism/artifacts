// A Worker with nothing but artifacts in it: a server of its own, that anything can use over HTTP, MCP and in a frame.
import { serveArtifacts } from "./serve";
import type { ArtifactsEnv } from "./env";

export { Artifact } from "./artifact";
export { ArtifactIndex } from "./index-object";

let server: ReturnType<typeof serveArtifacts> | undefined;
export default {
  fetch(request, env) {
    server ??= serveArtifacts({ frameAncestors: (env.ARTIFACTS_FRAME_ANCESTORS ?? "").split(/\s+/).filter(Boolean) });
    return server.fetch(request, env);
  },
} satisfies ExportedHandler<ArtifactsEnv & { /** Origins that may show documents in a frame, with spaces between. */ ARTIFACTS_FRAME_ANCESTORS?: string }>;
