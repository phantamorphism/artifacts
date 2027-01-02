import type { Artifact } from "./artifact";
import type { ArtifactIndex } from "./index-object";

/** What the Worker that carries this package has to provide. */
export interface ArtifactsEnv {
  ARTIFACTS: DurableObjectNamespace<Artifact>;
  ARTIFACT_INDEX: DurableObjectNamespace<ArtifactIndex>;
  /** Signs the passes, so whoever holds it says who everybody is. */
  ARTIFACTS_SECRET: string;
  /** How many calls one person, or one agent's connection, may make in a minute. A number or "off", 600 if left out. */
  ARTIFACTS_CALLS_A_MINUTE?: string;
  /** How many documents and drafts one of them may make in an hour. A number or "off", 300 if left out. */
  ARTIFACTS_DOCUMENTS_AN_HOUR?: string;
}
