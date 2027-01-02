import type { AgentAdapter } from "./agent.js";
export type { AgentAdapter, AgentEvent, AgentRequest } from "./agent.js";

export interface EmbedOptions {
  /** Where the artifacts are served, such as "/artifacts" or "https://artifacts.example.com". */
  url: string;
  /** Fetches a pass for whoever is looking from your own server. Called again whenever one runs out. */
  pass: (() => Promise<string>) | string;
  /** The document, or "name@draft". Leave it out to show a list of everything the user has access to. */
  document?: string;
  /** The bar with title, people, history and drafts. On if left out. */
  bar?: boolean;
  /** Makes the frame as tall as the document, instead of filling the element. */
  fit?: boolean;
  /** Follows the reader's system if left out. */
  theme?: "light" | "dark";
  /** An agent of this page, which answers in the chat beside the document. Left out, the server's answers, if it has one. false: no chat. */
  agent?: AgentAdapter | false;
  /** Whether those who manage a document can share it in the viewer. false if your page does that itself. */
  sharing?: boolean;
  /** For people who use a screen reader: what the frame holds. */
  title?: string;
  /** The document is on show, was renamed, or the user may do something else with it now. */
  onState?: (state: { document: string; title: string; type: string; role: "view" | "edit" | "manage" }) => void;
  /** It can't be shown any longer: deleted, or access has ended. */
  onClosed?: (reason: string) => void;
}
export interface Embedded {
  frame: HTMLIFrameElement;
  /** Shows another document in the same frame. */
  open(document: string): void;
  setTheme(theme: "light" | "dark" | null): void;
  /** Takes it out of the page. */
  close(): void;
}
/** Puts a document into the element. Give the element a height, or use fit. */
export function embedArtifact(element: Element, options: EmbedOptions): Embedded;
