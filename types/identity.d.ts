// Who somebody is when no app around the viewer says so. A plugin looks at a request for proof from somewhere else, such as
// Cloudflare Access, and says whose it is. It runs at one address only, which swaps the proof for a pass. Everything else on
// the server goes on taking passes and nothing but passes. The types are the contract, and the plugins here are made with it.

/** Somebody, as the one who signed them in knows them. */
export interface Login {
  /** Their permanent ID there. Never an email address or a name, because those change and are given to others. */
  id: string;
  /** Shown to others. */
  name?: string;
  /** Groups they are in there. A document is then shared with "group:<issuer>:<group>". */
  groups?: string[];
  /** Milliseconds: when the proof runs out. A pass made from it never lasts longer. */
  until?: number;
}
export interface IdentityPlugin {
  /**
   * Who signs people in, in a short word such as "access". It goes in front of every ID from here, as in "access:7335d417", so
   * two of them can't mean the same person by accident. It is in the history of every document, so it is permanent.
   */
  issuer: string;
  /**
   * Whose proof a request carries. null: there is none of this kind, so the next plugin is asked. Proof that is there and
   * doesn't count is refused by throwing SignInError, and then nobody else is asked. Whoever gets past here gets a pass, and
   * what is shared with everyone in the space is open to them. So this, or what it trusts, decides who is let in at all.
   */
  who(request: Request, env: any): Promise<Login | null> | Login | null;
  /** An address on this server that signs out there, such as "/cdn-cgi/access/logout". */
  signOut?: string;
}
/** Proof that is there but doesn't count. People can see the message. */
export class SignInError extends Error {
  constructor(why: string, message: string);
  readonly why: string;
}

/** For serveArtifacts({ signIn }). */
export interface SignIn {
  /** They are asked in this order. */
  with: IdentityPlugin[];
  /** Whose documents the passes are for. "main" if left out. */
  space?: string;
  /** How long a pass lasts at most before the proof is looked at again. An hour if left out. */
  seconds?: number;
}

export interface CloudflareAccessOptions {
  /** Your team's domain: "https://your-team.cloudflareaccess.com". */
  team: string;
  /** The application's Audience (AUD) tag. Several, if several applications lead here. */
  audience: string | string[];
}
/**
 * Cloudflare Access in front of the address that signs people in. It checks the token that Access adds to a request: its
 * signature with the team's public keys, who made it, for which application, and until when.
 */
export function cloudflareAccess(options: CloudflareAccessOptions): IdentityPlugin;
/** The same from ARTIFACTS_ACCESS_TEAM and ARTIFACTS_ACCESS_AUD. Without both of them there is no sign-in. */
export function fromEnv(env: any): SignIn | undefined;

export interface TokenRules {
  /** Exactly what has to be in "iss". */
  issuer: string;
  /** One of these has to be in "aud". */
  audience: string[];
  /** The public key with this ID, or null. See keysAt. */
  key(kid: string): Promise<JsonWebKey | null>;
}
/** For a plugin of your own: the claims of a JWT (RS256 or ES256) that counts, or SignInError. */
export function checkToken(token: string, rules: TokenRules, now?: number): Promise<Record<string, unknown> & { sub: string; exp: number }>;
/** The public keys at an address, as a JWK set. They are kept for an hour, and asked for again when a new one is used. */
export function keysAt(url: string): TokenRules["key"];
