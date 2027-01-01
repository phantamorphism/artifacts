// A server of documents as an app for Cell (github.com/phantamorphism/workerd-desktop), with your document types.
import type { DurableObject } from "cloudflare:workers";
import type { Artifacts } from "./client.js";
import type { DocType } from "./type.js";

export interface DesktopOptions {
  /** The app's id, as in its app.json. In a browser it is part of the app's address, and nobody else's page may show it. */
  id: string;
  /** Every document type there is here, such as [...builtInTypes, checklist]. The built-in ones if left out. */
  types?: DocType[];
  /** Puts in documents on the first start. Not when there are some already, such as ones brought over from another server. */
  examples?(artifacts: Artifacts): Promise<void>;
}
/** The classes to export, under these names, and what answers. app.json in the repository of artifacts has the bindings that go with them. */
export interface Desktop {
  Artifact: typeof DesktopObject; ArtifactIndex: typeof DesktopObject;
  Chat: typeof DesktopObject; ChatDesk: typeof DesktopObject;
  Desk: typeof DesktopObject;
  fetch(request: Request, env: any): Promise<Response>;
}
export function serveDesktop(options: DesktopOptions): Desktop;
/** html, slides, sheet, diagram and app. */
export const builtInTypes: DocType[];

declare class DesktopObject extends DurableObject<any> {}
