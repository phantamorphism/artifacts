import { DurableObject } from "cloudflare:workers";
import type { Chat } from "./chat.js";
import type { SignIn } from "./identity.js";
import type { DocType } from "./type.js";

/** What your Worker has to provide. The names are fixed. */
export interface ArtifactsEnv {
  ARTIFACTS: DurableObjectNamespace<any>;
  ARTIFACT_INDEX: DurableObjectNamespace<any>;
  /** At least 32 characters. Signs the passes that say who somebody is. */
  ARTIFACTS_SECRET: string;
  /** How many calls one person, or one agent's connection, may make in a minute. A number or "off", 600 if left out. */
  ARTIFACTS_CALLS_A_MINUTE?: string;
  /** How many documents and drafts one of them may make in an hour. A number or "off", 300 if left out. */
  ARTIFACTS_DOCUMENTS_AN_HOUR?: string;
}
export interface ServeOptions {
  /** Where this is mounted, such as "/artifacts". The root if left out. */
  path?: string;
  /** Origins of pages that may show a document in a frame, such as "https://app.example.com". The Worker's own origin always may. */
  frameAncestors?: string[];
  /**
   * Every document type there is here, such as [...builtInTypes, checklist]. The built-in ones if left out. With types
   * of your own, export classes made from the two that serveArtifacts returns, because the documents have to know the types too.
   */
  types?: DocType[];
  /** What answers in the viewer's chat, such as chat() from "artifacts/chat". Without it there is no chat, unless the page around the viewer brings one. */
  chat?: Chat;
  /** Where the chat component is on this origin, such as "/chat". The viewer then has that chat, and not the one that `chat` gives. See "artifacts/chats". */
  chats?: string;
  /**
   * "inline" puts the script of a type's viewer into the page of the frame, instead of at an address of its own. For a server
   * behind something that lets in only who has a cookie, because the frame has none. The page is then as large as the script.
   */
  viewers?: "inline";
  /** Who signs people in when no page around the viewer does, with plugins from "artifacts/identity". Left out, only passes that your host has signed count. */
  signIn?: SignIn;
}
export interface Served {
  /** Answers every request under the path: the viewer, live connections, MCP and the HTTP interface. */
  fetch(request: Request, env: ArtifactsEnv): Promise<Response>;
  /** The Durable Object classes that know the same types. In your Worker: export class Artifact extends documents.Artifact {}, and the same for ArtifactIndex. */
  Artifact: typeof Artifact;
  ArtifactIndex: typeof ArtifactIndex;
}
export function serveArtifacts(options?: ServeOptions): Served;
/** html, slides, sheet, diagram and app. Made with "artifacts/type", like yours. */
export const builtInTypes: DocType[];

/** One document, of the built-in types. Export it from your Worker, or the one that serveArtifacts returns. */
export class Artifact extends DurableObject<ArtifactsEnv> {}
/** The list of one space's documents. Export it too. */
export class ArtifactIndex extends DurableObject<ArtifactsEnv> {}
