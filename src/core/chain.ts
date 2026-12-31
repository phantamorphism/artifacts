// Every change carries the hash of the one before it, and a merge the hashes of both sides, as commits do in git.
// So one hash stands for everything that led up to it.
//
// What is hashed is the change as canonical JSON: keys sorted, no spaces (for what is in here, the same as RFC 8785).
// The hashes that exist were made this way, so the way never changes. Another one gets another number in place of v.
import { MAIN } from "./types";
import type { Op } from "./types";

/** A change with what its hash is made of. */
export interface Link {
  seq: number; draft: string; id: string;
  who: string; name: string; for: string | null; kind: string;
  ts: number; tool: string; summary: string; ops: Op[];
  /** Stands for the rest that is stored with it, which isn't for everybody who may read: see callHash. */
  call: string;
  /** The hash of the change before it. None for the first one, and for a merge also that of the draft's last change. */
  parents: string[];
  hash: string;
}

export const linkHash = ({ seq, draft, id, who, name, for: person, kind, ts, tool, summary, ops, call, parents }: Omit<Link, "hash">): string =>
  sha256(canonical({ v: 1, seq, draft, id, who, name, for: person, kind, ts, tool, summary, ops, call, parents }));
/** The call as it was made, what its author had read, and what the history shows of it, each as it is stored. */
export const callHash = (request: string, read: string, detail: string): string => sha256(JSON.stringify([request, read, detail]));

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v ?? null)).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const all = value as Record<string, unknown>;
  return `{${Object.keys(all).filter((key) => all[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonical(all[key])}`).join(",")}}`;
}

/** Goes through a history from its first change, main and drafts together, and stops at the first one that doesn't fit. */
export class ChainCheck {
  changes = 0;
  /** What is wrong, or null as long as nothing is. */
  problem: string | null = null;
  private seq = 0;
  private readonly seen = new Map<string, string>(); // hash to draft
  private readonly heads = new Map<string, string>(); // draft to its last hash

  add(link: Link): void {
    if (this.problem) return;
    const why = this.fault(link);
    if (why) { this.problem = `change ${link.seq}: ${why}`; return; }
    this.changes++;
    this.seq = link.seq;
    this.seen.set(link.hash, link.draft);
    this.heads.set(link.draft, link.hash);
  }
  has(hash: string): boolean { return this.seen.has(hash); }
  head(draft: string): string | null { return this.heads.get(draft) ?? null; }

  private fault(link: Link): string | null {
    const { seq, draft, parents: [before, other, ...more], hash } = link;
    if (seq <= this.seq) return "it is out of order";
    if (linkHash(link) !== hash) return "what it holds doesn't fit its hash";
    const last = this.heads.get(draft);
    if (last !== undefined ? before !== last : draft === MAIN ? before !== undefined : this.seen.get(before ?? "") !== MAIN) return "it doesn't follow the change before it";
    const side = other === undefined ? null : this.seen.get(other) ?? MAIN;
    if (more.length || (side !== null && (draft !== MAIN || side === MAIN || this.heads.get(side) !== other))) return "it doesn't follow the draft it merged";
    return null;
  }
}

// ---- SHA-256. Of our own, because a change is stored in one go, and the platform's is asynchronous. ----------

const fraction = (x: number) => ((x - Math.floor(x)) * 2 ** 32) | 0;
const PRIMES: number[] = [];
for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every((p) => n % p)) PRIMES.push(n);
const START = PRIMES.slice(0, 8).map((p) => fraction(Math.sqrt(p)));
const K = Int32Array.from(PRIMES, (p) => fraction(Math.cbrt(p)));

export function sha256(text: string): string {
  const data = new TextEncoder().encode(text);
  const rest = data.length % 64, whole = data.length - rest;
  const end = new Uint8Array(rest < 56 ? 64 : 128); // the last bytes, a one, zeros, and the length in bits
  end.set(data.subarray(whole));
  end[rest] = 0x80;
  new DataView(end.buffer).setBigUint64(end.length - 8, BigInt(data.length) * 8n);

  const state = Int32Array.from(START), w = new Int32Array(64);
  const take = (from: Uint8Array) => {
    for (let at = 0; at < from.length; at += 64) {
      for (let i = 0; i < 16; i++) w[i] = (from[at + i * 4]! << 24) | (from[at + i * 4 + 1]! << 16) | (from[at + i * 4 + 2]! << 8) | from[at + i * 4 + 3]!;
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15]!, y = w[i - 2]!;
        w[i] = w[i - 16]! + w[i - 7]! + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10));
      }
      let a = state[0]!, b = state[1]!, c = state[2]!, d = state[3]!, e = state[4]!, f = state[5]!, g = state[6]!, h = state[7]!;
      for (let i = 0; i < 64; i++) {
        const one = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
        const two = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + one) | 0; d = c; c = b; b = a; a = (one + two) | 0;
      }
      state[0]! += a; state[1]! += b; state[2]! += c; state[3]! += d; state[4]! += e; state[5]! += f; state[6]! += g; state[7]! += h;
    }
  };
  take(data.subarray(0, whole));
  take(end);
  return [...state].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}
