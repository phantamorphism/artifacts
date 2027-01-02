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

/** The same, for reading. What a document type gets: it changes a document only through an Edit. */
export interface NodeView { readonly id: string; readonly parent: string | null; readonly children: readonly string[]; readonly kind: string; readonly props: Readonly<Props>; readonly version: number; readonly created: number }
export interface DocView { readonly root: string; readonly nodes: ReadonlyMap<string, NodeView> }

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
  /** The hash of the change before it on its line. A merge also has that of the draft's last change. See chain.ts. */
  parents: string[];
  hash: string;
}

export type ErrorCode =
  | "not_found" | "ambiguous" | "no_change" // the old_string
  | "broken_text" | "schema" // the resulting document
  | "stale" | "not_read" // what the agent had read
  | "no_such_type" | "type_failed" // the contract behind the document
  | "exists" | "no_such_artifact" | "no_such_node" | "bad_input" | "command_reused" | "wrong_tool"
  | "conflicts" | "closed" // drafts
  | "not_allowed" | "too_big" | "too_many";

const REFUSED: unique symbol = Symbol.for("artifacts.EditError") as never;
/**
 * A refused call. Nothing has been written when this is thrown.
 * A type from another package brings its own copy of this class, so instanceof goes by the mark and not by the class.
 */
export class EditError extends Error {
  readonly [REFUSED] = true;
  constructor(readonly code: ErrorCode, message: string, readonly nodes: string[] = []) { super(message); }
  static [Symbol.hasInstance](e: unknown): e is EditError { return typeof e === "object" && e !== null && REFUSED in e; }
}

export interface ToolResult { ok: boolean; code: "ok" | "replayed" | ErrorCode; text: string; note: string | null; /** With "too_many": in how many seconds to come back. */ wait?: number }

export const MAIN = "main";
