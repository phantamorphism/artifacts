// How much one person or one agent may ask for, so that an agent that runs away, or a script in a loop, can't keep the
// server from everybody else. It is far more than work takes. Only whoever holds the secret, as itself, isn't counted.
//
// The counts are in the memory of the Worker. So counting costs next to nothing and writes nothing, and a new start begins
// at zero. Where the server runs in many places at once, as on Cloudflare, each of them counts by itself.
import type { Caller } from "./access";
import type { ToolResult } from "./core/types";
import type { ArtifactsEnv } from "./env";

/** As many as this at once, and as many again in this time. */
export interface Rate { most: number; ms: number }
const MINUTE = 60_000, HOUR = 3600_000;
export const CALLS = 600, DOCUMENTS = 300;
/** Nobody is told to come back sooner than this, so that whoever does has room for more than one call. */
const LEAST_WAIT = 5;

/** What everybody has left. It comes back bit by bit, not all at once at the end of a minute. */
export class Counter {
  private readonly all = new Map<string, { left: number; at: number }>();
  private full = 1000;
  private now({ most, ms }: Rate, known: { left: number; at: number } | undefined, at: number): number {
    return known ? Math.min(most, known.left + (Math.max(0, at - known.at) / ms) * most) : most;
  }
  /** Takes n, or nothing. The answer is for how many milliseconds there isn't enough, 0 when it was taken. */
  take(key: string, rate: Rate, n = 1, at = Date.now()): number {
    n = Math.min(n, rate.most); // or it would never be possible
    const left = this.now(rate, this.all.get(key), at);
    if (left < n) return ((n - left) / rate.most) * rate.ms;
    this.all.set(key, { left: left - n, at });
    if (this.all.size > this.full) this.clear(rate, at);
    return 0;
  }
  /** What was taken came to nothing. */
  back(key: string, rate: Rate): void {
    const known = this.all.get(key);
    if (known) known.left = Math.min(rate.most, known.left + 1);
  }
  /** Forgets only those who have everything left, which is the same as never having been here. So no crowd makes it forget anybody else. */
  private clear(rate: Rate, at: number): void {
    for (const [key, known] of this.all) if (this.now(rate, known, at) >= rate.most) this.all.delete(key);
    this.full = Math.max(1000, this.all.size * 2);
  }
  get size(): number { return this.all.size; }
}

/**
 * Who is counted together, or null for whoever isn't counted. Made only of what the pass proves: a run of an agent is not in
 * it, because the agent says itself which run it is. A pass for some documents only counts by itself, so that a guest's link
 * uses up nothing of the person it was made for.
 */
export function countedAs({ space, system, actor, connection, doc, grant }: Caller): string | null {
  if (system) return null;
  const who = connection ? `connection/${connection}` : actor.kind === "agent" ? actor.id.slice(0, actor.id.lastIndexOf("/")) : actor.id;
  return [space, doc !== undefined ? `doc:${doc}` : grant ? "granted" : "", who].join("|"); // only the last part can hold a "|"
}

const wrong = new Set<string>();
/** A number, or "off" for no limit. Anything else is a slip of the hand, so the usual limit holds, and the log says so once. */
function most(env: ArtifactsEnv, name: "ARTIFACTS_CALLS_A_MINUTE" | "ARTIFACTS_DOCUMENTS_AN_HOUR", usual: number): number | null {
  const given = String(env[name] ?? "").trim();
  if (!given) return usual;
  if (given.toLowerCase() === "off") return null;
  if (/^[1-9]\d{0,8}$/.test(given)) return Number(given);
  if (!wrong.has(name)) { wrong.add(name); console.error(`${name} must be a whole number from 1, or "off". Until then it is ${usual}.`); }
  return usual;
}

// Beside the servers and not in them, so that it also counts for a host that calls serveArtifacts anew for each request.
const calls = new Counter(), made = new Counter();

/** What one caller may still ask for, for the length of a request. */
export class Allowance {
  private readonly key: string | null;
  constructor(private readonly env: ArtifactsEnv, private readonly caller: Caller) { this.key = countedAs(caller); }
  private get agent(): boolean { return this.caller.actor.kind === "agent"; }

  /** Counts a call, or n. Null: go on. Otherwise the refusal, and nothing was counted. */
  call(n = 1): ToolResult | null {
    const limit = this.key === null ? null : most(this.env, "ARTIFACTS_CALLS_A_MINUTE", CALLS);
    const ms = limit === null || n < 1 ? 0 : calls.take(this.key!, { most: limit, ms: MINUTE }, n);
    return ms === 0 ? null : refusal(ms, (wait) => (this.agent
      ? `Too many calls in a short time, so this one did nothing. ${limit} a minute are allowed. Wait ${wait}, then go on. If you keep making the same call, stop and tell whoever you work for.`
      : `That was too much in a short time, so nothing was done. Try again in ${wait}.`));
  }
  /** Runs something that makes a new document or a draft, if there is room for one more. What makes none, because it was refused or was done before, doesn't count. */
  async making<T extends ToolResult>(make: () => Promise<T>): Promise<T | ToolResult> {
    const limit = this.key === null ? null : most(this.env, "ARTIFACTS_DOCUMENTS_AN_HOUR", DOCUMENTS);
    if (limit === null) return make();
    const rate = { most: limit, ms: HOUR }, ms = made.take(this.key!, rate);
    if (ms > 0) return refusal(ms, (wait) => (this.agent
      ? `Too many new documents and drafts, so nothing was made. ${limit} an hour are allowed. The next one can be made in ${wait}. If nobody asked you for this many, stop and tell whoever you work for.`
      : `You have made very many documents in a short time, so this one wasn't made. Try again in ${wait}.`));
    let result: T | undefined;
    try { return result = await make(); } finally { if (result?.code !== "ok") made.back(this.key!, rate); }
  }
}

function refusal(ms: number, text: (wait: string) => string): ToolResult {
  const wait = Math.max(LEAST_WAIT, Math.ceil(ms / 1000));
  return { ok: false, code: "too_many", text: text(wait < 100 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`), note: null, wait };
}
