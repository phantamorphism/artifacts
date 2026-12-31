import type { ChildProcess, SpawnOptions } from "node:child_process";

export interface HelperOptions {
  /** The server's ARTIFACTS_SECRET. Only a server that has it too can ask the helper for anything. On a Unix socket it can be left out: only the same user can open that. */
  secret?: string;
  /** Only for this machine. A free one if left out. */
  port?: number;
  /** A Unix socket instead of a port, for a server that reaches it through a binding. */
  socket?: string;
}
export interface Helper {
  /** For ARTIFACTS_CHAT_HELPER. */
  address: string;
  /** The programs it found: "claude-code", "codex". */
  found: string[];
  /** Ends it, and everything it started. */
  stop(): Promise<void>;
}
/**
 * Runs Claude Code or Codex for a server that can't start programs itself. It lives in the process that calls this, so it
 * is gone when that one is, however it ends, and so is every program it started.
 */
export function startHelper(options: HelperOptions): Promise<Helper>;
/** Like spawn, but what it starts, with everything that starts in turn, ends when this process does. Also when it is killed. It has no stdin. */
export function leashed(command: string, args: string[], options?: Omit<SpawnOptions, "stdio" | "detached"> & { stdio?: "inherit" | "pipe" }): ChildProcess;
