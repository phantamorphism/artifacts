// Signing in from outside: proof goes in at one address and a pass comes out. Every way to fool it that is tried here goes
// through the whole server, with tokens made as Cloudflare Access makes them, and a stand-in for the address of its keys.
import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudflareAccess, fromEnv, SignInError } from "../identity";
import { Artifacts } from "../src/client";
import { signPass } from "../src/pass";
import { serveArtifacts } from "../src/serve";
import type { IdentityPlugin, SignIn } from "../types/identity";

const base = "http://localhost:8799", TEAM = "https://team.cloudflareaccess.com", AUD = "the-application", secret = (env as { ARTIFACTS_SECRET: string }).ARTIFACTS_SECRET;
const MIA = "7335d417-61da-459d-899c-0a01c76a2f94", LEO = "0c1f7a52-93be-4f0e-8d5a-5b1f6f2f2a10";
type Key = { kid: string; pair: CryptoKeyPair; jwk: JsonWebKey & { kid: string } };
const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const newKey = async (kid: string, algorithm: object = RSA, more: object = {}): Promise<Key> => {
  const pair = await crypto.subtle.generateKey(algorithm as any, true, ["sign", "verify"]) as CryptoKeyPair;
  return { kid, pair, jwk: { ...await crypto.subtle.exportKey("jwk", pair.publicKey) as JsonWebKey, kid, alg: "RS256", use: "sig", ...more } as Key["jwk"] };
};
const b64 = (data: string | ArrayBuffer) => btoa(typeof data === "string" ? String.fromCharCode(...new TextEncoder().encode(data)) : String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const now = () => Math.floor(Date.now() / 1000);
const mia = (more = {}) => ({ aud: [AUD], email: "mia@example.com", iss: TEAM, type: "app", sub: MIA, iat: now(), nbf: now(), exp: now() + 3600, identity_nonce: "n", country: "ZA", ...more });
const sign = async (claims: object, { kid, pair }: Key, head: object = {}) => {
  const text = `${b64(JSON.stringify({ alg: "RS256", kid, typ: "JWT", ...head }))}.${b64(JSON.stringify(claims))}`;
  return `${text}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(text)))}`;
};

let one: Key, two: Key, stranger: Key;
/** What the team's address answers, and how often it was asked. */
let published: () => Response, asked: string[], space = 0, server: ReturnType<typeof serveArtifacts>, artifacts: Artifacts;
const publish = (...keys: Key[]) => { published = () => Response.json({ keys: keys.map((k) => k.jwk), public_cert: {}, public_certs: [] }); };
const make = (signIn?: SignIn) => { server = serveArtifacts({ signIn }); return server; };
const access = () => cloudflareAccess({ team: TEAM, audience: AUD });
beforeAll(async () => { [one, two, stranger] = await Promise.all([newKey("one"), newKey("two"), newKey("one")]); });
beforeEach(() => {
  asked = [];
  publish(one);
  vi.stubGlobal("fetch", async (to: string) => { asked.push(String(to)); return published(); });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const name = `sign-in-${++space}`; // each test has documents of its own
  make({ with: [access()], space: name });
  artifacts = new Artifacts({ url: base, secret, space: name, fetch: (request) => server.fetch(request, env as any) });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const post = (token?: string, headers: Record<string, string> = {}) => server.fetch(new Request(`${base}/v1/sign-in`, { method: "POST", headers: { ...(token && { "cf-access-jwt-assertion": token }), ...headers } }), env as any);
const said = async (token?: string, headers = {}) => { const r = await post(token, headers), { code, pass } = await r.json() as { code?: string; pass?: string }; return [r.status, pass ? "a pass" : code]; };
const passOf = async (claims: object, key = one) => (await (await post(await sign(claims, key))).json() as { pass: string }).pass;
const claimsIn = (pass: string) => JSON.parse(atob(pass.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
const as = (pass: string, path: string, init: RequestInit = {}) => server.fetch(new Request(`${base}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${pass}` } }), env as any);
const sees = async (pass: string) => (await (await as(pass, "documents")).json() as { documents: { name: string; role: string }[] }).documents.map((d) => `${d.name}: ${d.role}`).sort();

describe("proof for a pass", () => {
  it("makes a pass for a person whose ID is the issuer and their ID there, and never their email address", async () => {
    const pass = await passOf(mia({ custom: { name: "Mia Jansen" } }));
    expect(claimsIn(pass)).toMatchObject({ aud: "artifacts", sub: `access:${MIA}`, name: "Mia Jansen", kind: "person" });
    expect(JSON.stringify(claimsIn(pass))).not.toContain("@");
    expect((await as(pass, "documents", { method: "POST", body: JSON.stringify({ name: "hers", type: "html", title: "Hers" }) })).status).toBe(201);
    expect(await artifacts.get("hers")).toMatchObject({ access: { everyone: null, members: { [`user:access:${MIA}`]: "manage" } } });
    const leo = await passOf(mia({ sub: LEO, email: "leo@example.com" }));
    expect([await sees(pass), await sees(leo)]).toEqual([["hers: manage"], []]);
  });
  it("gives them the same ID whatever their team or they themselves are called by then, because it is in the history for good", async () => {
    const before = claimsIn(await passOf(mia())).sub, renamed = "https://new-name.cloudflareaccess.com";
    make({ with: [cloudflareAccess({ team: renamed, audience: "another" })] });
    const after = claimsIn(await passOf(mia({ iss: renamed, aud: ["another"], email: "mia.jansen@example.com" }))).sub;
    expect([before, after]).toEqual([`access:${MIA}`, `access:${MIA}`]);
  });
  it("takes somebody who was removed and added again for somebody new, until they are linked to who they were", async () => {
    const again = "b2f6b1de-0000-4000-8000-000000000001", was = `access:${MIA}`;
    const old = await passOf(mia());
    await as(old, "documents", { method: "POST", body: JSON.stringify({ name: "hers", type: "html", title: "Hers" }) });
    expect(await sees(await passOf(mia({ sub: again })))).toEqual([]); // the same address, and maybe somebody else's by now
    await artifacts.linkLogin(`access:${again}`, was);
    const pass = await passOf(mia({ sub: again }));
    expect([claimsIn(pass).sub, await sees(pass)]).toEqual([was, ["hers: manage"]]);
  });
  it("calls them by the part of their address before the @ when the token has no name", async () => {
    expect(claimsIn(await passOf(mia())).name).toBe("mia");
    expect(claimsIn(await passOf(mia({ email: undefined }))).name).toBeUndefined();
  });
  it("never lasts longer than the proof", async () => {
    const lasts = async (exp: number) => { const { iat, exp: until } = claimsIn(await passOf(mia({ exp: now() + exp }))); return until - iat; };
    expect(await lasts(86_400)).toBe(3600);
    expect(await lasts(120)).toBeLessThanOrEqual(120);
  });
  it("sends a browser back to the viewer, and never to anywhere else", async () => {
    const go = async (token?: string, query = "") => server.fetch(new Request(`${base}/v1/sign-in${query}`, { headers: token ? { "cf-access-jwt-assertion": token } : {}, redirect: "manual" }), env as any);
    const back = await go(await sign(mia(), one), "?to=https://evil.example");
    expect([back.status, back.headers.get("location"), back.headers.get("cache-control")]).toEqual([303, `${base}/#signed-in`, "no-store"]);
    expect([(await go()).status, (await go(await sign(mia(), stranger))).status]).toEqual([401, 401]);
  });
  it("isn't there without a plugin, and the server is as it was", async () => {
    make();
    const page = async () => (await server.fetch(new Request(`${base}/view`), env as any)).text();
    expect((await post(await sign(mia(), one))).status).toBe(401); // it asks for a pass, as every address does
    expect((await as(await signPass(secret, { sub: "x", kind: "system" }, 60), "logins")).status).toBe(404);
    expect(await page()).not.toContain("data-sign-in");
    expect(asked).toEqual([]);
    make({ with: [access()] });
    expect(await page()).toContain('data-sign-in="/cdn-cgi/access/logout"');
    expect([fromEnv({}), fromEnv({ ARTIFACTS_ACCESS_TEAM: "", ARTIFACTS_ACCESS_AUD: " " })]).toEqual([undefined, undefined]);
    expect(() => fromEnv({ ARTIFACTS_ACCESS_TEAM: TEAM })).toThrow(/both/); // half of it isn't "no sign-in"
  });
  it("goes on taking passes that the host has signed, and only passes everywhere else", async () => {
    const hosts = await artifacts.passFor({ id: "42", name: "Ann" }), token = await sign(mia(), one);
    expect((await as(hosts, "documents")).status).toBe(200);
    for (const path of ["documents", "types", "logins", "chat"]) expect((await server.fetch(new Request(`${base}/v1/${path}`, { headers: { "cf-access-jwt-assertion": token, cookie: `CF_Authorization=${token}` } }), env as any)).status, path).toBe(401);
    expect((await as(token, "documents")).status).toBe(401); // the proof itself is no pass
    expect((await server.fetch(new Request(`${base}/mcp`, { method: "POST", headers: { "cf-access-jwt-assertion": token } }), env as any)).status).toBe(401);
  });
});

describe("what doesn't count as proof", () => {
  it("nothing, and what is no token", async () => {
    expect(await said()).toEqual([401, "missing"]);
    for (const token of ["x", "a.b", "a.b.c", "..", "a.b.c.d", "é.é.é", `${"a".repeat(9000)}.${"b".repeat(9000)}.c`, await artifacts.passFor({ id: MIA })]) expect((await said(encodeURI(token)))[0], token.slice(0, 20)).toBe(401);
  });
  it("the cookie by itself, because other sites can have a browser send it", async () => {
    expect(await said(undefined, { cookie: `CF_Authorization=${await sign(mia(), one)}` })).toEqual([401, "missing"]);
  });
  it("another key's signature, also one that says it is ours", async () => {
    expect(await said(await sign(mia(), stranger))).toEqual([401, "signature"]);
    expect(await said(await sign(mia(), stranger, { kid: "other" }))).toEqual([401, "signature"]);
    expect((await said(await sign(mia(), stranger, { jwk: stranger.jwk, jku: "https://evil.example/keys", x5u: "https://evil.example" })))).toEqual([401, "signature"]);
    expect(asked.every((url) => url === `${TEAM}/cdn-cgi/access/certs`)).toBe(true);
  });
  it("a token that was changed after it was signed", async () => {
    const [head, , signature] = (await sign(mia(), one)).split(".");
    expect(await said(`${head}.${b64(JSON.stringify(mia({ sub: LEO })))}.${signature}`)).toEqual([401, "signature"]);
  });
  it("no signature, or one made with what everybody may read", async () => {
    const body = b64(JSON.stringify(mia())), head = (h: object) => b64(JSON.stringify({ kid: "one", typ: "JWT", ...h }));
    for (const alg of ["none", "None", "HS256", "RS512", "PS256", "toString", "__proto__", 5, null]) expect((await said(`${head({ alg })}.${body}.${b64("x")}`))[1], String(alg)).toBe("malformed");
    expect((await said(`${head({ alg: "none" })}.${body}.`))[0]).toBe(401);
    const shared = await crypto.subtle.importKey("raw", new TextEncoder().encode(JSON.stringify(one.jwk)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const text = `${head({ alg: "HS256" })}.${body}`;
    expect((await said(`${text}.${b64(await crypto.subtle.sign("HMAC", shared, new TextEncoder().encode(text)))}`))[0]).toBe(401);
    expect(await said(await sign(mia(), one, { alg: "ES256" }))).toEqual([401, "signature"]); // the key is for something else
    expect((await said(await sign(mia(), one, { crit: ["x"] })))[1]).toBe("malformed");
    expect((await said(await sign(mia(), one, { kid: undefined })))[1]).toBe("malformed");
  });
  it("a key that is too short, or meant for something else", async () => {
    const weak = await newKey("weak", { ...RSA, modulusLength: 1024 }), sealed = await newKey("sealed", RSA, { use: "enc" });
    publish(one, weak, sealed);
    expect([await said(await sign(mia(), weak)), await said(await sign(mia(), sealed))]).toEqual([[401, "signature"], [401, "signature"]]);
  });
  it("one from another team, for another application, or for Cloudflare itself", async () => {
    for (const iss of ["https://other.cloudflareaccess.com", `${TEAM}/`, `${TEAM}.evil.example`, TEAM.toUpperCase(), undefined, [TEAM]]) expect((await said(await sign(mia({ iss }), one)))[1], String(iss)).toBe("issuer");
    for (const aud of [["another"], "another", [], undefined, `${AUD}2`, [`${AUD} `], { 0: AUD }, [[AUD]]]) expect((await said(await sign(mia({ aud }), one)))[1], JSON.stringify(aud)).toBe("audience");
    expect((await said(await sign(mia({ type: "org" }), one)))[1]).toBe("malformed");
    expect(await said(await sign(mia({ aud: ["another", AUD] }), one))).toEqual([200, "a pass"]);
    expect(await said(await sign(mia({ aud: AUD }), one))).toEqual([200, "a pass"]);
  });
  it("one that has run out, that isn't good yet, or that never says", async () => {
    for (const exp of [now() - 1, now(), 0, undefined, "9999999999", null, 1e400]) expect((await said(await sign(mia({ exp }), one)))[1], String(exp)).toBe("expired");
    expect((await said(await sign(mia({ nbf: now() + 300 }), one)))[1]).toBe("too_early");
    expect((await said(await sign(mia({ iat: now() + 300 }), one)))[1]).toBe("too_early");
    expect((await said(await sign(mia({ nbf: now() + 10 }), one)))[1]).toBe("a pass"); // clocks differ a little
  });
  it("a program's own token, which is nobody", async () => {
    for (const sub of ["", "  ", undefined, 7, { id: MIA }]) expect((await said(await sign(mia({ sub, email: undefined, common_name: "e367826f.access" }), one)))[1], String(sub)).toBe("nobody");
  });
});

describe("another site's page", () => {
  it("gets nothing, whatever the browser sends along", async () => {
    const token = await sign(mia(), one);
    for (const headers of [{ origin: "https://evil.example" } as Record<string, string>, { origin: "null" }, { origin: "http://localhost:8800" }, { origin: "https://localhost:8799.evil.example" }, { origin: base, "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
      const r = await post(token, headers);
      expect([r.status, r.headers.get("access-control-allow-origin")], JSON.stringify(headers)).toEqual([403, null]);
      expect(await r.text()).not.toContain("eyJ");
    }
    expect(await said(token, { origin: base, "sec-fetch-site": "same-origin" })).toEqual([200, "a pass"]);
    expect(await said(token, { origin: "https://localhost:8799" })).toEqual([200, "a pass"]); // behind a tunnel, this server hears http
    expect((await server.fetch(new Request(`${base}/v1/sign-in`, { method: "OPTIONS", headers: { origin: "https://evil.example" } }), env as any)).status).toBe(405);
  });
});

describe("the keys", () => {
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
  it("are asked for once, and again when a new one comes", async () => {
    for (let i = 0; i < 3; i++) expect((await said(await sign(mia(), one)))[0]).toBe(200);
    expect(asked.length).toBe(1);
    publish(two, one); // right after the last look
    expect((await said(await sign(mia(), two)))[0]).toBe(200);
    expect((await said(await sign(mia(), one)))[0]).toBe(200); // the one before still counts
    expect(asked.length).toBe(2);
  });
  it("that are taken away stop counting within the hour", async () => {
    expect((await said(await sign(mia(), one)))[0]).toBe(200);
    publish(two);
    later(61 * 60_000);
    expect(await said(await sign(mia(), one))).toEqual([401, "signature"]);
  });
  it("aren't asked for again and again by made-up tokens", async () => {
    for (let i = 0; i < 20; i++) expect((await said(await sign(mia(), stranger, { kid: `made-up-${i}` })))[1]).toBe("signature");
    expect(asked.length).toBe(2);
  });
  it("that can't be had: what is known goes on for a day, and without any nobody gets in", async () => {
    published = () => new Response("no", { status: 500 });
    expect(await said(await sign(mia(), one))).toEqual([503, "no_keys"]);
    publish(one);
    later(31_000);
    expect((await said(await sign(mia(), one)))[0]).toBe(200);
    published = () => { throw new Error("no network"); };
    later(5 * 3600_000);
    expect((await said(await sign(mia(), one)))[0]).toBe(200);
    later(20 * 3600_000);
    expect(await said(await sign(mia(), one))).toEqual([503, "no_keys"]);
  });
  it("come from that address and from nowhere it leads to, and nonsense is no key", async () => {
    for (const answer of [() => Response.redirect("https://evil.example/keys", 302), () => new Response("<html>"), () => Response.json({ keys: "one" }), () => Response.json(null)]) {
      make({ with: [access()] });
      published = answer;
      expect(await said(await sign(mia(), one))).toEqual([503, "no_keys"]);
    }
    make({ with: [access()] });
    published = () => Response.json({ keys: [null, 5, {}, { kid: "one" }, { kid: "one", kty: "RSA", n: "!", e: "AQAB" }] });
    expect(await said(await sign(mia(), one))).toEqual([401, "signature"]);
  });
});

describe("a plugin", () => {
  const plugin = (issuer: string, login: unknown): IdentityPlugin => ({ issuer, who: () => { if (login instanceof Error) throw login; return login as never; } });
  const idFrom = async (login: object) => { make({ with: [plugin("x", login)] }); const r = await post(); return r.ok ? claimsIn((await r.json() as { pass: string }).pass).sub : (await r.json() as { code: string }).code; };
  it("is asked in turn, until one finds proof or refuses it", async () => {
    make({ with: [plugin("a", null), plugin("b", { id: "1" }), plugin("c", { id: "2" })] });
    expect(claimsIn((await (await post()).json() as { pass: string }).pass).sub).toBe("b:1");
    make({ with: [plugin("a", new SignInError("bad", "No.")), plugin("b", { id: "1" })] });
    expect(await said()).toEqual([401, "bad"]);
    make({ with: [plugin("a", new Error("a mistake in the plugin")), plugin("b", { id: "1" })] });
    await expect(post()).rejects.toThrow("a mistake"); // and nobody gets in
  });
  it("can't make two people one, or somebody out of nobody", async () => {
    expect(await idFrom({ id: "auth0|a b/c" })).toBe("x:auth0|a%20b%2Fc");
    expect(await idFrom({ id: "auth0|a%20b%2Fc" })).toBe("x:auth0|a%2520b%252Fc");
    expect(await idFrom({ id: "me" })).toBe("x:me"); // never the one person at a computer
    expect(await idFrom({ id: "é".repeat(300) })).toBe("too_long");
    for (const id of ["", " ", undefined, null, 5]) expect(await idFrom({ id })).toBe("nobody");
    expect(await idFrom({ id: "1", until: Date.now() - 1 })).toBe("expired");
    // The same ID from two issuers is two people.
    make({ with: [plugin("a", { id: "42" })] });
    const a = claimsIn((await (await post()).json() as { pass: string }).pass).sub;
    make({ with: [plugin("b", { id: "42" })] });
    expect(claimsIn((await (await post()).json() as { pass: string }).pass).sub).not.toBe(a);
  });
  it("puts people into groups of its own, which are never the host's", async () => {
    make({ with: [plugin("x", { id: "1", groups: ["board", "a b"] })] });
    expect(claimsIn((await (await post()).json() as { pass: string }).pass).groups).toEqual(["x:board", "x:a%20b"]);
  });
  it("with a mistake in how it is set up is refused when the server starts", () => {
    for (const team of ["team", "http://team.cloudflareaccess.com", "https://team.cloudflareaccess.com/path", "", "javascript:x"]) expect(() => cloudflareAccess({ team, audience: AUD }), team).toThrow(/team/);
    for (const audience of ["", [], ["x", ""]]) expect(() => cloudflareAccess({ team: TEAM, audience })).toThrow(/Audience/);
    expect(() => make({ with: [] })).toThrow(/plugin/);
    expect(() => make({ with: [plugin("A:b", null)] })).toThrow(/issuer/);
    for (const signOut of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:x", ""]) expect(() => make({ with: [{ ...plugin("x", null), signOut }] }), signOut).toThrow(/signOut/);
    expect(() => make({ with: [access(), access()] })).toThrow(/same issuer/);
  });
});

describe("linking logins by hand", () => {
  const soon = () => new Promise((r) => setTimeout(r, 1100)); // passes are ended by the second
  const hers = `access:${MIA}`, other = `access:${LEO}`, signed = (sub = MIA) => passOf(mia({ sub }));
  const create = (pass: string, name: string) => as(pass, "documents", { method: "POST", body: JSON.stringify({ name, type: "html", title: name }) });

  it("documents from before there was a sign-in stay whose they were, and go to the login that is linked to that person", async () => {
    // As they are today: made by "me" and by user 42, with a history.
    const me = artifacts.as({ id: "me", name: "Me" }), chain = async () => (await artifacts.changes("plan")).map((c) => [c.who, c.hash]);
    await me.create({ name: "plan", type: "html", title: "Plan" });
    await artifacts.create({ name: "theirs", type: "html", title: "Theirs", access: { members: { "user:42": "manage" } } });
    const before = await chain();
    expect(await sees(await signed())).toEqual([]); // a stranger, until somebody says who it is
    await artifacts.linkLogin(hers, "me");
    await soon();
    const pass = await signed();
    expect(claimsIn(pass).sub).toBe("me");
    expect(await sees(pass)).toEqual(["plan: manage"]);
    expect(await chain()).toEqual(before);
    expect(await artifacts.verify("plan")).toMatchObject({ ok: true });
    expect(await artifacts.as({ id: "42" }).list()).toHaveLength(1);
    expect((await me.list()).map((d) => d.name)).toEqual(["plan"]); // the pass of before counts as well
  });
  it("what a login had already goes over, with the higher role of the two, and the history stays true", async () => {
    const pass = await signed(LEO);
    await create(pass, "own");
    await artifacts.create({ name: "both", type: "html", title: "Both", access: { members: { [`user:${hers}`]: "view", [`user:${other}`]: "edit" } } });
    await artifacts.create({ name: "more", type: "html", title: "More", access: { members: { [`user:${hers}`]: "manage", [`user:${other}`]: "view", "user:42": "edit" } } });
    await artifacts.create({ name: "binned", type: "html", title: "Binned", access: { members: { [`user:${other}`]: "edit" } } });
    await artifacts.delete("binned");
    const done = await artifacts.linkLogin(other, hers);
    expect(done).toEqual({ person: hers, carried: 3, left: ["binned"] });
    expect((await as(pass, "documents")).status).toBe(401); // a pass from before says the wrong person
    await soon();
    expect(await sees(await signed(LEO))).toEqual(["both: edit", "more: manage", "own: manage"]);
    expect(await sees(await signed())).toEqual(["both: edit", "more: manage", "own: manage"]);
    expect((await artifacts.get("more"))!.access!.members).toEqual({ [`user:${hers}`]: "manage", "user:42": "edit" });
    expect((await artifacts.changes("own"))[0]!.who).toBe(`user/${other}`);
    expect(await artifacts.verify("own")).toMatchObject({ ok: true });
    expect(await artifacts.linkLogin(other, hers)).toMatchObject({ carried: 0 }); // twice does no harm
  });
  it("more of them than one call takes", async () => {
    await Promise.all(Array.from({ length: 120 }, (_, i) => artifacts.create({ name: `n${i}`, type: "html", title: "N", access: { members: { [`user:${other}`]: "edit" } } })));
    expect(await artifacts.linkLogin(other, "someone")).toMatchObject({ carried: 120, left: [] });
  });
  it("leads to one person in one step, in whatever order, and never in a circle", async () => {
    await artifacts.linkLogin("access:a", "access:b");
    await artifacts.linkLogin("access:b", "access:c");
    const of = async (login: string) => (await artifacts.logins()).find((l) => l.login === login)?.person;
    expect([await of("access:a"), await of("access:b")]).toEqual(["access:c", "access:c"]);
    await expect(artifacts.linkLogin("access:c", "access:a")).rejects.toThrow(/already/);
    await expect(artifacts.linkLogin("access:c", "access:c")).rejects.toThrow(/same/);
    await artifacts.linkLogin("access:d", "access:a");
    expect(await of("access:d")).toBe("access:c");
  });
  it("can be taken back, and then the login is a stranger again", async () => {
    await artifacts.create({ name: "secret", type: "html", title: "S", access: { members: { "user:boss": "manage" } } });
    await artifacts.linkLogin(other, "boss");
    await soon();
    const wrong = await signed(LEO);
    expect(await sees(wrong)).toEqual(["secret: manage"]);
    await artifacts.unlinkLogin(other);
    expect((await as(wrong, "documents")).status).toBe(401);
    await soon();
    expect(await sees(await signed(LEO))).toEqual([]);
    await expect(artifacts.unlinkLogin(other)).rejects.toThrow(/isn't linked/);
  });
  it("is only for whoever holds the secret, and nobody is linked because an address is the same", async () => {
    const pass = await passOf(mia({ sub: "mallory", email: "mia@example.com" }));
    expect(claimsIn(pass).sub).toBe("access:mallory");
    for (const method of ["GET", "POST", "DELETE"]) expect((await as(pass, "logins", { method, ...(method !== "GET" && { body: JSON.stringify({ login: "access:mallory", person: hers }) }) })).status, method).toBe(403);
    const agent = await artifacts.passFor({ agent: "claude", for: { id: "me" } }, { max: "manage" });
    expect((await as(agent, "logins")).status).toBe(403);
    await expect(artifacts.space("another").linkLogin("access:mallory", hers)).rejects.toMatchObject({ status: 403 }); // who runs one space has no say in the others
    for (const [login, person] of [["me", "x"], ["access:a b", "x"], ["access:", "x"], ["access:a", "x y"], ["access:a", ""]]) await expect(artifacts.linkLogin(login!, person!), `${login} ${person}`).rejects.toMatchObject({ status: 400 });
  });
  it("the list says who has been here, without an address", async () => {
    await passOf(mia({ custom: { name: "Mia Jansen" } }));
    const known = (await artifacts.logins()).find((l) => l.login === hers)!;
    expect(known).toMatchObject({ name: "Mia Jansen" });
    expect(known.last).toBeGreaterThan(0);
    expect(JSON.stringify(await artifacts.logins())).not.toContain("@");
  });
});
