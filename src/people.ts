// Who has signed in here, and which logins are one person. One list for each space, because linking hands over what is in that
// space, kept by an ArtifactIndex whose name no space can have. A person's ID is that of their first login. Another login of
// theirs is a line that leads to it.
import { ROLES } from "./access";
import type { Access, AccessChange, Role } from "./access";

export interface KnownLogin {
  /** "<issuer>:<their ID there>" */
  login: string;
  /** Who that is in documents. The login itself, unless it was linked. */
  person: string;
  name: string | null; first: number | null; last: number | null;
}
type Kept = Omit<KnownLogin, "login" | "person"> & { person?: string };

/** The name of the object that keeps them. A space's own name can't hold a "/". */
export const peopleOf = (space: string) => `people/${space}`;
const KEY = "login:";

export class People {
  constructor(private readonly storage: DurableObjectStorage) {}
  private get(login: string): Kept | undefined { return this.storage.kv.get<Kept>(KEY + login); }

  /** Somebody has signed in. The answer is who they are in documents. */
  signedIn(login: string, name: string | null, now = Date.now()): string {
    const kept = this.get(login);
    this.storage.kv.put(KEY + login, { ...kept, name: name ?? kept?.name ?? null, first: kept?.first ?? now, last: now } satisfies Kept);
    return kept?.person ?? login;
  }
  logins(): KnownLogin[] {
    return [...this.storage.kv.list<Kept>({ prefix: KEY })].map(([key, { person, name, first, last }]) => ({ login: key.slice(KEY.length), person: person ?? key.slice(KEY.length), name, first, last }));
  }
  /** What these IDs are called, and whose each is now, of those that somebody has signed in with. */
  known(ids: string[]): Map<string, { name: string | null; person: string }> {
    const wanted = new Set(ids), known = new Map<string, { name: string | null; person: string }>();
    // A person's own login comes before another one of theirs.
    for (const { login, person, name } of this.logins()) {
      if (wanted.has(login)) known.set(login, { name: name ?? known.get(login)?.name ?? null, person });
      if (wanted.has(person) && !known.get(person)?.name) known.set(person, { name, person });
    }
    return known;
  }
  /**
   * Who has signed in with exactly this name, or has this ID. Several can have one name. Never by a part of it: that would
   * be a list of everybody who comes here, for anybody who types a letter.
   */
  called(text: string): { id: string; name: string | null }[] {
    const logins = this.logins(), plain = (name: string) => name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase(), wanted = plain(text);
    if (!wanted) return [];
    const found = [...new Set(logins.filter(({ login, person, name }) => login === text || person === text || (name && plain(name) === wanted)).map((known) => known.person))].slice(0, 10), known = this.known(found);
    return found.map((id) => ({ id, name: known.get(id)?.name ?? null }));
  }
  /** From now on this login is that person. What led to the login leads there too, so there is never more than one step. */
  link(login: string, to: string): { person: string } | { problem: string } {
    const person = this.get(to)?.person ?? to;
    if (person === login) return { problem: to === login ? "That is the same login." : `${to} is linked to ${login} already. Unlink that first.` };
    for (const known of this.logins()) if (known.person === login && known.login !== login) this.put(known.login, person);
    this.put(login, person);
    return { person };
  }
  unlink(login: string): { person: string } | { problem: string } {
    const person = this.get(login)?.person;
    if (!person) return { problem: `${login} isn't linked to anybody.` };
    this.put(login, undefined);
    return { person };
  }
  private put(login: string, person: string | undefined): void { this.storage.kv.put(KEY + login, { name: null, first: null, last: null, ...this.get(login), person } satisfies Kept); }
}

/** What to change in who a document is shared with, so that one person has what two had. null: the first has nothing in it. */
export function handOver({ members }: Access, from: string, to: string): AccessChange | null {
  const [old, now] = [`user:${from}`, `user:${to}`], had = Object.hasOwn(members, old) ? members[old]! : null;
  if (!had) return null;
  const has = Object.hasOwn(members, now) ? members[now]! : null, rank = (role: Role | null) => (role ? ROLES.indexOf(role) : -1);
  return { members: { [old]: null, [now]: rank(has) > rank(had) ? has : had } };
}
