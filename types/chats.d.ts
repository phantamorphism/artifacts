// The chat component in the viewer, and what your Worker needs for it: many chats for each person, one of which runs the others.
import { DurableObject } from "cloudflare:workers";
import type { ArtifactsEnv } from "./worker.js";

export interface ChatsOptions {
  /** Where the chat is, "/chat" if left out. The same as `chats` in serveArtifacts. */
  path?: string;
  /** Your server of the documents, such as (request, env) => documents.fetch(request, env), and the path it is mounted at. */
  documents(request: Request, env: any): Promise<Response>;
  mount?: string;
  /** The environment with ARTIFACTS_SECRET in it, for an app that keeps that somewhere else. */
  ready?(env: any): Promise<ArtifactsEnv> | ArtifactsEnv;
  /**
   * How much one person may use, over all their chats, or a function of who it is, asked anew for each answer. Left out, it is what the
   * settings ARTIFACTS_CHAT_ANSWERS_A_DAY and so on say. Nothing is limited until one of these is there.
   */
  limits?: ChatLimit | ChatLimit[] | null | ((person: { id: string; name: string }, env: any) => ChatLimit | ChatLimit[] | null | undefined | Promise<ChatLimit | ChatLimit[] | null | undefined>);
  /** What an answer has cost, in dollars, for a limit on money. Left out, it goes by the setting ARTIFACTS_CHAT_PRICES. undefined: not known, and then the answer ends. */
  price?(used: { agent: string; model?: string; input: number; output: number; cached?: number; stored?: number }, env: any): number | undefined;
}
/** At most so much in an hour, a day or a month, which begin by UTC. cost is in dollars. */
export interface ChatLimit { per: "hour" | "day" | "month"; answers?: number; tokens?: number; cost?: number }
/** The names are fixed. */
export interface ChatsEnv {
  /** The class made from Chat, and the one made from Desk. Both keep their data in SQLite. */
  CHATS: DurableObjectNamespace<any>;
  CHAT_DESKS: DurableObjectNamespace<any>;
}
export interface ServedChats {
  /** Answers every request under the path. */
  fetch(request: Request, env: any): Promise<Response>;
  /** In your Worker: export class Chat extends chats.Chat {}, and export class ChatDesk extends chats.Desk {}. */
  Chat: typeof ChatObject;
  Desk: typeof ChatObject;
}
export function serveChats(options: ChatsOptions): ServedChats;

declare class ChatObject extends DurableObject<any> {}
