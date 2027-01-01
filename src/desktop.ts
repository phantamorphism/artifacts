// The server of npm start as a desktop app, on Cell. app.json names this file. It isn't in the package: desktop/ is, which does the work.
import { id } from "../app.json";
import { serveDesktop } from "../desktop";
import { addExamples } from "../scripts/examples.mjs";

const app = serveDesktop({ id, examples: addExamples });
export class Artifact extends app.Artifact {}
export class ArtifactIndex extends app.ArtifactIndex {}
export class Chat extends app.Chat {}
export class ChatDesk extends app.ChatDesk {}
export class Desk extends app.Desk {}
export default { fetch: app.fetch };
