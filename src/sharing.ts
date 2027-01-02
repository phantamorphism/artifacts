// The log of sharing: who gave whom access to a document, or took it away, and when. Only for those who manage the document.
//
// It isn't in the history. Everybody who may open a document can read that, with the IDs in it, and its hashes make it permanent.
// Who else has access is the business of those who manage it, and so is who had it once. So this is kept beside the history, in
// the document's own object, and goes with the document. It has no table, so it needs no step and changes nothing in documents that
// are there. What is different without having been written down here, such as from before there was a log, is found at the next
// change, see `found`.
import type { Access, Role } from "./access";

/** One name on the list, before and after. who: "everyone", or as in the members of Access. null: no access. */
export interface Shift { who: string; from: Role | null; to: Role | null }
/** how: "create" and "share" are somebody's doing. "found": it was like that when this log began, or something that writes no log changed it. */
export interface Shared { n: number; ts: number; how: "create" | "share" | "found"; /** As in the history. "" for what was found. */ by: string; name: string; for: string | null; changes: Shift[] }

const ENTRY = "sharing:", NOW = "shared";
const keyOf = (n: number) => ENTRY + String(n).padStart(12, "0");
export const NOBODY: Access = { everyone: null, members: {} };

export function shifts(before: Access, after: Access): Shift[] {
  const roleOf = (access: Access, who: string) => (Object.hasOwn(access.members, who) ? access.members[who]! : null);
  const names = [...new Set([...Object.keys(before.members), ...Object.keys(after.members)])];
  return [{ who: "everyone", from: before.everyone, to: after.everyone }, ...names.map((who) => ({ who, from: roleOf(before, who), to: roleOf(after, who) }))].filter(({ from, to }) => from !== to);
}

export class SharingLog {
  constructor(private readonly kv: SyncKvStorage) {}

  /** Writes down what is different now. In the same transaction as the change itself. Returns whether anything is. */
  note(how: "create" | "share", by: { id: string; name: string; for?: string }, had: Access, now: Access, ts = Date.now()): boolean {
    const changes = shifts(had, now), known = this.kv.get<Access>(NOW);
    if (!changes.length) return false;
    const unknown = how === "share" ? shifts(known ?? NOBODY, had) : [];
    if (unknown.length) this.add({ ts, how: "found", by: "", name: "", for: null, changes: unknown });
    this.add({ ts, how, by: by.id, name: by.name, for: by.for ?? null, changes });
    this.kv.put(NOW, now);
    return true;
  }
  private add(entry: Omit<Shared, "n">): void {
    const n = (this.last(1)[0]?.n ?? 0) + 1;
    this.kv.put(keyOf(n), { n, ...entry } satisfies Shared);
  }
  /** The last ones, or the last ones before a given one. The newest first. */
  last(count: number, before?: number): Shared[] {
    return [...this.kv.list<Shared>({ prefix: ENTRY, reverse: true, limit: count, ...(before !== undefined && { end: keyOf(before) }) })].map(([, entry]) => entry);
  }
}
