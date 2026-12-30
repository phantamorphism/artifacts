import { DurableObject } from "cloudflare:workers";

/** What your Worker has to provide. The names are fixed. */
export interface ArtifactsEnv {
  ARTIFACTS: DurableObjectNamespace<any>;
  ARTIFACT_INDEX: DurableObjectNamespace<any>;
  /** At least 32 characters. Signs the passes that say who somebody is. */
  ARTIFACTS_SECRET: string;
}
export interface ServeOptions {
  /** Where this is mounted, such as "/artifacts". The root if left out. */
  path?: string;
  /** Origins of pages that may show a document in a frame, such as "https://app.example.com". The Worker's own origin always may. */
  frameAncestors?: string[];
}
/** Answers every request under the path: the viewer, live connections, MCP and the HTTP interface. */
export function serveArtifacts(options?: ServeOptions): { fetch(request: Request, env: ArtifactsEnv): Promise<Response> };

/** One document. Export it from your Worker. */
export class Artifact extends DurableObject<ArtifactsEnv> {}
/** The list of one space's documents. Export it too. */
export class ArtifactIndex extends DurableObject<ArtifactsEnv> {}
