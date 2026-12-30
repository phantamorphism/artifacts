import type { Artifact } from "./artifact";
import type { ArtifactIndex } from "./index-object";

/** What the Worker that carries this package has to provide. */
export interface ArtifactsEnv {
  ARTIFACTS: DurableObjectNamespace<Artifact>;
  ARTIFACT_INDEX: DurableObjectNamespace<ArtifactIndex>;
  /** Signs the passes, so whoever holds it says who everybody is. */
  ARTIFACTS_SECRET: string;
}
