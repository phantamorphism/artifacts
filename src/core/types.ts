// The model every document type shares: a tree of nodes, changed only by operations.

/** Everything a node says about itself. "#text" is its text, "#kind" (in ops) its element name, the rest are attributes. */
export type Props = Record<string, string>;

export interface Node {
  id: string;
  parent: string | null;
  children: string[];
  kind: string;
  props: Props;
  /** Sequence number of the last command that changed this node itself. Changes to children don't count. */
  version: number;
  /** Sequence number of the command that inserted it. */
  created: number;
}

export interface Doc {
  root: string;
  nodes: Map<string, Node>;
}

export interface Place { parent: string | null; after: string | null }
export interface Content { kind: string; props: Props }

/** Each op keeps what it replaced, so history and three-way merges have a base. */
export type Op =
  | ({ op: "insert"; id: string } & Place & Content)
  | { op: "set"; id: string; prop: string; value: string | null; was: string | null }
  | ({ op: "move"; id: string; was: Place } & Place)
  | { op: "delete"; id: string; was: Place & Content };

export type ActorKind = "person" | "agent" | "app";
/** Who made a change, as their pass says. Everything is decided by the ID. The name is only shown. */
export interface Actor { id: string; name: string; kind: ActorKind; /** The person an agent works for, by name. */ for?: string }

export interface Command {
  /** One order for the whole artifact, drafts included. */
  seq: number;
  draft: string;
  id: string;
  /** The author's ID, and the name they had at the time. */
  who: string;
  name: string;
  for: string | null;
  kind: ActorKind;
  /** Milliseconds, never going backwards within an artifact. Order comes from seq, not from this. */
  ts: number;
  tool: string;
  /** The call as it was made. Kept because ops alone lose intent, such as "rename everywhere". */
  request: unknown;
  /** For each existing node the command touched, the version its author had read. Empty for people. */
  read: Record<string, number>;
  ops: Op[];
  summary: string;
  /** What the history shows of it, as JSON. */
  detail: string;
}

export type ErrorCode =
  | "not_found" | "ambiguous" | "no_change" // the old_string
  | "broken_text" | "schema" // the resulting document
  | "stale" | "not_read" // what the agent had read
  | "exists" | "no_such_artifact" | "no_such_node" | "bad_input" | "command_reused" | "wrong_tool"
  | "conflicts" | "closed" // drafts
  | "not_allowed" | "too_big";

/** A refused call. Nothing has been written when this is thrown. */
export class EditError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly nodes: string[] = []) { super(message); }
}

export interface ToolResult { ok: boolean; code: "ok" | "replayed" | ErrorCode; text: string; note: string | null }

export const MAIN = "main";
