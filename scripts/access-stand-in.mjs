// A stand-in for Cloudflare Access on this machine, for trying the sign-in and for its tests. It does what Access does as far
// as artifacts can tell: it stands in front of a server, has a browser sign in before it lets it through to one address,
// adds a signed token to what it lets through, and publishes the public keys. Whoever signs in only says who they are.
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer, request as ask } from "node:http";

const AUDIENCE = "stand-in-application";
const b64 = (value) => Buffer.from(value).toString("base64url");
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** people: [{ sub, email, name }]. guarded: the addresses that take a sign-in. Everything else goes through as it is. */
export async function standIn({ server, port = 0, people, guarded = ["/v1/sign-in"], seconds = 24 * 3600 }) {
  let keys = [];
  /** A new key signs from now on. The one before it still counts, and the one before that no longer. */
  const turn = () => { const kid = randomUUID(), { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 }); keys = [{ kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" } }, ...keys.slice(0, 1)]; };
  turn();
  const token = (claims = {}, { kid, privateKey } = keys[0]) => {
    const now = Math.floor(Date.now() / 1000);
    const text = `${b64(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }))}.${b64(JSON.stringify({ aud: [AUDIENCE], iss: team, type: "app", iat: now, nbf: now, exp: now + seconds, identity_nonce: "n", country: "ZA", ...claims }))}`;
    return `${text}.${sign("sha256", Buffer.from(text), privateKey).toString("base64url")}`;
  };
  const claimsOf = ({ sub, email, name }) => ({ sub, email, ...(name && { custom: { name } }) });
  const listen = (handler, at) => new Promise((done) => { const s = createServer(handler); s.listen(at, "127.0.0.1", () => done(s)); });

  // The team's own domain: the keys, and the page to sign in on.
  const home = await listen((request, response) => {
    const url = new URL(request.url, team);
    if (url.pathname === "/cdn-cgi/access/certs") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: keys.map((k) => k.jwk) }));
    if (url.pathname !== "/login") return response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Sign in</title><style>body{font:16px system-ui;max-width:22rem;margin:20vh auto;padding:0 1rem}a{display:block;margin:.5rem 0;padding:.7rem 1rem;border:1px solid #8888;border-radius:8px;color:inherit;text-decoration:none}</style><h1>Who are you?</h1><p>A stand-in for Cloudflare Access. There you would sign in with your company, Google or a code by mail.</p>${people.map((p, i) => `<a href="${app}/cdn-cgi/access/authorized?as=${i}&to=${encodeURIComponent(url.searchParams.get("to") ?? "/")}">${escape(p.name ?? p.email)}<br><small>${escape(p.email)}</small></a>`).join("")}`);
  });
  const team = `http://localhost:${home.address().port}`;

  // In front of the server.
  const cookieOf = (request) => /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
  const signedIn = new Map(); // what a cookie holds, and whose it is
  const through = (request, more = {}) => {
    const headers = { ...request.headers, ...more };
    if (!more["cf-access-jwt-assertion"]) delete headers["cf-access-jwt-assertion"]; // nobody brings their own
    return { host: "127.0.0.1", port: new URL(server).port, method: request.method, path: request.url, headers };
  };
  const front = await listen((request, response) => {
    const url = new URL(request.url, app);
    if (url.pathname === "/cdn-cgi/access/authorized") {
      const who = people[Number(url.searchParams.get("as"))], session = randomUUID(), to = url.searchParams.get("to") ?? "/";
      if (who) signedIn.set(session, token(claimsOf(who)));
      return response.writeHead(302, { location: /^\/(?!\/)/.test(to) ? to : "/", "set-cookie": `CF_Authorization=${session}; Path=/; HttpOnly` }).end();
    }
    if (url.pathname === "/cdn-cgi/access/logout") { signedIn.delete(cookieOf(request)); return response.writeHead(302, { location: "/", "set-cookie": "CF_Authorization=; Path=/; Max-Age=0" }).end(); }
    let more = {};
    if (guarded.some((path) => url.pathname === path || url.pathname.startsWith(`${path}/`))) {
      const known = signedIn.get(cookieOf(request));
      if (!known) return request.headers["x-requested-with"] === "XMLHttpRequest" ? response.writeHead(401).end() : response.writeHead(302, { location: `${team}/login?to=${encodeURIComponent(request.url)}` }).end();
      more = { "cf-access-jwt-assertion": known };
    }
    const on = ask(through(request, more), (answer) => { response.writeHead(answer.statusCode, answer.headers); answer.pipe(response); });
    on.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end("The server behind it doesn't answer."); });
    response.on("close", () => on.destroy());
    request.pipe(on);
  }, port);
  front.on("upgrade", (request, socket, head) => {
    const on = ask(through(request));
    on.on("upgrade", (answer, other, first) => {
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(answer.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
      if (first.length) socket.write(first);
      if (head.length) other.write(head);
      socket.pipe(other).pipe(socket);
      for (const [one, two] of [[socket, other], [other, socket]]) { one.on("error", () => two.destroy()); one.on("close", () => two.destroy()); }
    });
    on.on("response", (answer) => { socket.end(`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\nconnection: close\r\n\r\n`); });
    on.on("error", () => socket.destroy());
    on.end();
  });
  const app = `http://localhost:${front.address().port}`;
  return { team, audience: AUDIENCE, app, token, turn, claimsOf, keys: () => keys, stop: () => { for (const s of [home, front]) { s.closeAllConnections(); s.close(); } } };
}
