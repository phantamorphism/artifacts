// Swaps proof from outside for a pass, at one address. This is the only place where anything but a pass says who somebody
// is, so it is also the only one that a cookie could open, and the only one that needs protection from other sites.
//
//   GET  /v1/sign-in   A browser goes here to sign in. Whatever stands in front of it has them do that, and then it sends them back to the viewer
//   POST /v1/sign-in   The proof comes in, a pass goes out. The viewer does this by itself whenever it needs one
//   /v1/logins         Who has signed in, and linking two logins of one person by hand. Only for whoever holds the secret
import type { SignIn } from "../types/identity";
import { callerOf, objectName } from "./access";
import type { Caller } from "./access";
import type { ArtifactsEnv } from "./env";
import { handOver, peopleOf } from "./people";
import { signPass } from "./pass";
import { SignInError } from "./sign-in-error";

const ISSUER = /^[a-z][a-z0-9-]{0,30}$/, LOGIN = /^[a-z][a-z0-9-]{0,30}:[^\s/\u0000-\u001f]+$/, ID = /^[^\s/\u0000-\u001f]{1,128}$/;
const HOUR = 3600, AT_ONCE = 50;
/** One way to write every ID, so that no two become the same. What an ID here can't hold is written as in an address. */
const within = (issuer: string, id: string) => `${issuer}:${id.replace(/[%/\s\u0000-\u001f\u007f]/g, (c) => encodeURIComponent(c))}`;
const json = (body: object, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const problem = (status: number, code: string, text: string) => json({ ok: false, code, text }, status);

/** What the viewer's page says about signing in. */
export interface SignInPage { signOut: string | null }
export interface SignInRoutes {
  page: SignInPage;
  /** null: that isn't one of its addresses. systemOf: the space that whoever asks may do everything in, if they hold a pass of that kind. server: the whole server, for what it can do already. */
  answer(request: Request, env: ArtifactsEnv, at: { base: string; rest: string[]; systemOf: () => Promise<string | null>; server: (request: Request) => Promise<Response> }): Promise<Response | null>;
}

export function signInRoutes({ with: plugins, space = "main", seconds = HOUR }: SignIn): SignInRoutes {
  if (!plugins?.length) throw new Error("signIn needs a plugin, such as cloudflareAccess() from artifacts/identity");
  for (const { issuer } of plugins) if (!ISSUER.test(issuer)) throw new Error(`an issuer is a short word in lower case, not "${issuer}"`);
  for (const { issuer, signOut } of plugins) if (signOut !== undefined && !/^\/(?![/\\])/.test(signOut)) throw new Error(`signOut of "${issuer}" has to be an address on this server, such as "/cdn-cgi/access/logout"`);
  if (new Set(plugins.map((p) => p.issuer)).size < plugins.length) throw new Error("two sign-in plugins have the same issuer, so their people would be the same too");
  if (!(seconds > 0)) throw new Error("seconds has to be more than 0");
  const people = (env: ArtifactsEnv) => env.ARTIFACT_INDEX.getByName(peopleOf(space));

  /** The first plugin that finds proof decides. */
  async function who(request: Request, env: ArtifactsEnv) {
    for (const plugin of plugins) {
      const login = await plugin.who(request, env);
      if (!login) continue;
      if (typeof login.id !== "string" || !login.id.trim()) throw new SignInError("nobody", "This sign-in doesn't say who it is.");
      const id = within(plugin.issuer, login.id), groups = login.groups?.map((g) => within(plugin.issuer, g));
      // Cut short, two people could become one. So neither is let in.
      if (!ID.test(id) || groups?.some((g) => !ID.test(g)) || (groups?.length ?? 0) > 100) throw new SignInError("too_long", "This sign-in has an ID that is too long, or too many groups.");
      const left = Math.floor(Math.min(seconds, ((login.until ?? Infinity) - Date.now()) / 1000));
      if (!(left > 0)) throw new SignInError("expired", "This sign-in has run out. Sign in again.");
      return { id, groups, left, name: login.name?.trim().slice(0, 200) || null };
    }
    return null;
  }

  async function signIn(request: Request, env: ArtifactsEnv, base: string): Promise<Response> {
    if (request.method !== "GET" && request.method !== "POST") return problem(405, "bad_input", "Use GET or POST.");
    if (request.method === "POST" && fromElsewhere(request)) return problem(403, "not_allowed", "Only this server's own pages may ask for that.");
    let found: Awaited<ReturnType<typeof who>>;
    try { found = await who(request, env); } catch (e) {
      if (!SignInError.is(e)) throw e;
      return request.method === "GET" ? page(e.message) : problem(e.why === "no_keys" ? 503 : 401, e.why, e.message);
    }
    if (request.method === "GET") return found ? new Response(null, { status: 303, headers: { location: `${base}/#signed-in`, "cache-control": "no-store" } })
      : page("Nobody has signed you in on the way here. Whoever runs this server has to put the sign-in in front of this address.");
    if (!found) return problem(401, "missing", "You aren't signed in.");
    const sub = await people(env).signedIn(found.id, found.name);
    return json({ ok: true, pass: await signPass(env.ARTIFACTS_SECRET, { space, sub, kind: "person", ...(found.name && { name: found.name }), ...(found.groups?.length && { groups: found.groups }) }, found.left) });
  }

  /** What the server itself may do in this space, for one request. */
  const system = (): Caller => callerOf({ kind: "system", sub: "system", name: "System", space, iat: Date.now() / 1000, exp: Date.now() / 1000 + 60 });
  /** Ends the passes that somebody has, so that the next one says who they are now. */
  async function newPasses(env: ArtifactsEnv, base: string, id: string, server: (request: Request) => Promise<Response>): Promise<void> {
    const pass = await signPass(env.ARTIFACTS_SECRET, { space, sub: "system", kind: "system" }, 60);
    const done = await server(new Request(`${base}/v1/cut-off`, { method: "POST", headers: { authorization: `Bearer ${pass}` }, body: JSON.stringify({ sub: `user:${id}` }) }));
    if (!done.ok) throw new Error(`passes of ${id} couldn't be ended: ${done.status}`);
  }

  async function logins(request: Request, env: ArtifactsEnv, base: string, server: (request: Request) => Promise<Response>): Promise<Response> {
    if (request.method === "GET") return json({ logins: await people(env).logins() });
    if (request.method !== "POST" && request.method !== "DELETE") return problem(405, "bad_input", "Use GET, POST or DELETE.");
    const { login, person, after = "" } = await request.json().catch(() => null) as { login?: unknown; person?: unknown; after?: unknown } ?? {};
    if (typeof login !== "string" || !LOGIN.test(login) || login.length > 128) return problem(400, "bad_input", 'login is "<issuer>:<id>", as in the list of logins');
    if (request.method === "DELETE") {
      const done = await people(env).unlink(login);
      if ("problem" in done) return problem(409, "no_change", done.problem);
      await newPasses(env, base, done.person, server); // whoever had it might not be them
      return json({ ok: true, person: login });
    }
    if (typeof person !== "string" || !ID.test(person) || typeof after !== "string") return problem(400, "bad_input", "person is the ID of who it is, as in the list of logins or in who a document is shared with");
    const done = await people(env).link(login, person);
    if ("problem" in done) return problem(409, "no_change", done.problem);
    if (!after) await newPasses(env, base, login, server);
    // What they made or were given with this login, while nobody knew that it was them.
    const { documents, next } = await env.ARTIFACT_INDEX.getByName(space).sharedWith(`user:${login}`, after, AT_ONCE);
    const carried = await Promise.all(documents.map(async ({ name, access }) => {
      const change = handOver(access, login, done.person);
      return !change || (await env.ARTIFACTS.getByName(objectName(space, name)).share(system(), change)).ok;
    }));
    return json({ ok: true, person: done.person, carried: carried.filter(Boolean).length, left: documents.filter((_, i) => !carried[i]).map((d) => d.name), next });
  }

  return {
    page: { signOut: plugins.find((p) => p.signOut)?.signOut ?? null },
    async answer(request, env, { base, rest, systemOf, server }) {
      if (rest.length !== 1) return null;
      if (rest[0] === "sign-in") return signIn(request, env, base);
      if (rest[0] !== "logins") return null;
      return await systemOf() === space ? logins(request, env, base, server) : problem(403, "not_allowed", 'Only a pass of the kind "system" may do that, for the space that people sign in to.');
    },
  };
}

/**
 * Whether another site's page sent this. A browser says so itself, and signs people in with a cookie that it would send along.
 * What isn't a browser says nothing and has no cookies either. The name is compared and not the whole origin, because behind a
 * tunnel this server hears http where the browser sees https.
 */
function fromElsewhere(request: Request): boolean {
  const origin = request.headers.get("origin"), site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return true;
  return origin !== null && !(URL.canParse(origin) && new URL(origin).host === new URL(request.url).host);
}
const page = (text: string) => new Response(`${text}\n`, { status: 401, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
