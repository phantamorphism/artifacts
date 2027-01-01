// Who has signed in on a server, and linking two logins of one person by hand.
//
//   npm run people
//   npm run people -- link access:7335d417 me
//   npm run people -- unlink access:7335d417
//
// It asks the local server, unless ARTIFACTS_URL and ARTIFACTS_SECRET name another one.
import { existsSync } from "node:fs";
if (!existsSync(new URL("../dist/client.js", import.meta.url))) await import("./build.mjs");
const { Artifacts } = await import("../dist/client.js");
const local = process.env.ARTIFACTS_SECRET ? null : await import("./dev.mjs");
const artifacts = local?.artifacts ?? new Artifacts({ url: process.env.ARTIFACTS_URL, secret: process.env.ARTIFACTS_SECRET });

const [what = "list", login, person] = process.argv.slice(2);
const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : "never");
try {
  if (what === "list") {
    const logins = await artifacts.logins();
    for (const l of logins) console.log(`${l.login}  ${l.name ?? ""}${l.person === l.login ? "" : `  is ${l.person}`}  (last here ${day(l.last)})`);
    if (!logins.length) console.log("Nobody has signed in yet.");
  } else if (what === "link" && login && person) {
    const done = await artifacts.linkLogin(login, person);
    console.log(`${login} is ${done.person} now. ${done.carried} of its documents went over.${done.left.length ? ` Not these, which are deleted: ${done.left.join(", ")}.` : ""} Whoever has it open needs to reload the page.`);
  } else if (what === "unlink" && login) {
    await artifacts.unlinkLogin(login);
    console.log(`${login} is somebody of its own again.`);
  } else console.log("npm run people -- [link <login> <person> | unlink <login>]");
} catch (e) { console.error(e.code === "not_found" ? "Nobody signs in on this server. It has no plugin for that." : e.message); process.exitCode = 1; }
