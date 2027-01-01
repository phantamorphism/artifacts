// Checks a JWT from somebody else, with their public keys. Nothing in a token is believed before its signature is, except
// which of the keys to try. No dependencies: WebCrypto does the arithmetic.
import type { TokenRules } from "../types/identity";
import { SignInError } from "../src/sign-in-error";

const MAX_TOKEN = 16_000;
const SKEW = 30; // seconds that two clocks may differ
/** The ones with a public key, so that nobody can sign with what everybody may read. Which of them it is, the key says and not only the token. */
const ALGORITHMS: Record<string, { kty: string; import: SubtleCryptoImportKeyAlgorithm; verify: SubtleCryptoSignAlgorithm }> = {
  RS256: { kty: "RSA", import: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, verify: { name: "RSASSA-PKCS1-v1_5" } },
  ES256: { kty: "EC", import: { name: "ECDSA", namedCurve: "P-256" }, verify: { name: "ECDSA", hash: "SHA-256" } },
};

export async function checkToken(token: string, { issuer, audience, key }: TokenRules, now = Date.now()): Promise<Record<string, unknown> & { sub: string; exp: number }> {
  const [head, body, signature, more] = token.split(".");
  const header = token.length <= MAX_TOKEN && more === undefined ? json(head) : null, signed = bytes(signature);
  if (!header || !body || !signed) throw new SignInError("malformed", "This sign-in can't be read.");
  const algorithm = typeof header.alg === "string" && Object.hasOwn(ALGORITHMS, header.alg) ? ALGORITHMS[header.alg]! : null;
  // "crit" names rules that whoever checks has to know. This knows none. Keys that a token brings itself are never looked at.
  if (!algorithm || header.crit !== undefined || typeof header.kid !== "string" || !header.kid || header.kid.length > 200) throw new SignInError("malformed", "This sign-in isn't signed in a way that counts here.");
  const jwk = await key(header.kid);
  if (!jwk || jwk.kty !== algorithm.kty || (jwk.alg !== undefined && jwk.alg !== header.alg) || (jwk.use !== undefined && jwk.use !== "sig")) throw new SignInError("signature", "This sign-in wasn't signed by who signs people in here.");
  let genuine = false;
  try {
    const { kty, n, e, crv, x, y } = jwk;
    const known = await crypto.subtle.importKey("jwk", (kty === "RSA" ? { kty, n, e } : { kty, crv, x, y }) as JsonWebKey, algorithm.import, false, ["verify"]);
    const bits = (known.algorithm as { modulusLength?: number }).modulusLength;
    genuine = (bits === undefined || bits >= 2048) && await crypto.subtle.verify(algorithm.verify, known, signed, new TextEncoder().encode(`${head}.${body}`));
  } catch { /* a key that is none */ }
  if (!genuine) throw new SignInError("signature", "This sign-in wasn't signed by who signs people in here.");

  const claims = json(body), seconds = now / 1000;
  if (!claims) throw new SignInError("malformed", "This sign-in can't be read.");
  if (claims.iss !== issuer) throw new SignInError("issuer", "This sign-in comes from somewhere else.");
  const meant = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!meant.some((a) => typeof a === "string" && audience.includes(a))) throw new SignInError("audience", "This sign-in is for another application.");
  if (!isTime(claims.exp) || claims.exp <= seconds) throw new SignInError("expired", "This sign-in has run out. Sign in again.");
  for (const from of [claims.nbf, claims.iat]) if (from !== undefined && !(isTime(from) && from <= seconds + SKEW)) throw new SignInError("too_early", "This sign-in isn't good yet. Is the server's clock right?");
  if (typeof claims.sub !== "string" || !claims.sub.trim()) throw new SignInError("nobody", "This sign-in is for a program and not for a person.");
  return claims as Record<string, unknown> & { sub: string; exp: number };
}

const HOUR = 3_600_000;
const AGAIN = 30_000, LONGEST = 24 * HOUR;

/**
 * Kept in memory. A key that isn't among them is a reason to look again, because that is how new ones come, but only every
 * half a minute, or made-up tokens could have this server ask all day. When the address doesn't answer, the keys it has
 * go on for a day.
 */
export function keysAt(url: string): TokenRules["key"] {
  let keys = new Map<string, JsonWebKey>(), got = 0, tried = 0, missed = 0;
  return async (kid) => {
    const now = Date.now();
    const old = now - got > HOUR && now - tried > AGAIN, unknown = !keys.has(kid) && now - missed > AGAIN;
    if (old || unknown) {
      tried = now;
      if (!old) missed = now; // a new key can come right after the last look, so that one doesn't count
      try {
        // Not sent on to somewhere else: the keys come from this address or not at all.
        const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
        const found = response.status === 200 ? (await response.json() as { keys?: unknown }).keys : null;
        if (!Array.isArray(found)) throw new Error(`it answered ${response.status}, without keys`);
        keys = new Map(found.filter((k) => k && typeof k.kid === "string").map((k) => [k.kid, k]));
        got = now;
      } catch (e) { console.error(`The keys at ${url} can't be had:`, e); }
    }
    if (!got || now - got > LONGEST) throw new SignInError("no_keys", "Signing in doesn't work at the moment. Try again in a minute.");
    return keys.get(kid) ?? null;
  };
}

const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
function bytes(encoded: string | undefined): Uint8Array<ArrayBuffer> | null {
  if (!encoded || !/^[\w-]+$/.test(encoded)) return null;
  try { return Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)); } catch { return null; }
}
function json(encoded: string | undefined): Record<string, unknown> | null {
  const data = bytes(encoded);
  try { const value: unknown = data && JSON.parse(new TextDecoder().decode(data)); return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; } catch { return null; }
}
