// The connections of agents: one record for each long-lived pass that an agent has used, so that a person can see which of
// theirs have access and end one by itself. Kept in the list of the space, by ID of the person, and without a table of its
// own, so an older version can still open what a newer one has written.
//
// A record is made when the pass is first used and not when it is signed, because whoever holds the secret signs passes
// without asking this server. So every pass from before there were records has one too, as soon as its agent comes back.
import type { Connection } from "./pass";

type Kept = Connection & { ended?: number };

/** Groups that a person's own pass has named, and when that pass was made. */
export interface Said { at: number; groups: string[] }

/** By this a connection is cut off, as "user:<id>" is a person. No ID of theirs can be mistaken for it. */
export const connectionSub = (id: string) => `connection:${id}`;
/** Later than any pass is made, also on a machine whose clock is ahead. An ended connection has no new passes, so it ends for good. */
export const FOR_GOOD = Number.MAX_SAFE_INTEGER;

const KEY = "connection:", GROUPS = "groups:";
/** Not with every call, or a busy agent would be writing here all the time. */
const NOTE_MS = 60_000;

export class Connections {
  constructor(private readonly storage: DurableObjectStorage) {}
  // No ID holds a "/", so nobody's key begins with somebody else's.
  private key = ({ person, id }: Pick<Connection, "person" | "id">) => `${KEY}${person ?? ""}/${id}`;
  private all(person: string | null): [key: string, Kept][] { return [...this.storage.kv.list<Kept>({ prefix: person === null ? KEY : `${KEY}${person}/` })]; }

  /** An agent is using it. An ended one stays as it is. Says whether it is a new one. */
  note(connection: Connection, now = Date.now()): boolean {
    const kept = this.storage.kv.get<Kept>(this.key(connection));
    if (!kept || (kept.ended === undefined && now - kept.last >= NOTE_MS)) this.storage.kv.put(this.key(connection), { ...connection, last: now } satisfies Kept);
    return !kept;
  }
  /** One person's, or with null everybody's. The last used comes first. */
  list(person: string | null, now = Date.now()): Connection[] {
    return this.all(person).map(([, kept]) => kept).filter((c) => c.ended === undefined && c.until > now).sort((a, b) => b.last - a.last).map(({ ended: _, ...c }) => c);
  }
  /** Whether it was there to be ended. With a person, only if it is theirs. */
  end(person: string | null, id: string, now = Date.now()): boolean {
    const found = this.all(person).find(([, c]) => c.id === id && c.ended === undefined);
    if (!found) return false;
    this.storage.kv.put(found[0], { ...found[1], ended: now } satisfies Kept);
    return true;
  }
  /** Forgets those whose pass has run out, and says which. Nothing can come back with them. */
  clear(now = Date.now()): string[] {
    return this.all(null).filter(([, c]) => c.until <= now).map(([key, { id }]) => { this.storage.kv.delete(key); return id; });
  }

  /** What a person's pass says of their groups counts for their agents too, from then on. A pass from before says nothing new. */
  say(person: string, said: Said): void {
    const kept = this.said(person);
    if (!kept || said.at > kept.at) this.storage.kv.put(GROUPS + person, said);
  }
  said(person: string): Said | null { return this.storage.kv.get<Said>(GROUPS + person) ?? null; }
}
