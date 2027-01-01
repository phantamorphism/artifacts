// npm start with a sign-in in front of it, on this machine only: who you are, a stand-in for Cloudflare Access asks. Its
// documents are its own and are gone when it ends, so nothing of yours is touched. --copy takes those of npm start along, as a copy.
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { leashed } from "chat-component/helper";
import { standIn } from "./access-stand-in.mjs";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url)), SERVER = 8801, FRONT = 8800;
const state = mkdtempSync(join(tmpdir(), "artifacts-sign-in-"));
if (process.argv.includes("--copy") && existsSync(at(".wrangler/state"))) cpSync(at(".wrangler/state"), state, { recursive: true });
const access = await standIn({ server: `http://127.0.0.1:${SERVER}`, port: FRONT, people: [
  { sub: "7335d417-61da-459d-899c-0a01c76a2f94", email: "mia@example.com", name: "Mia Jansen" },
  { sub: "0c1f7a52-93be-4f0e-8d5a-5b1f6f2f2a10", email: "leo@example.com", name: "Leo Brandt" },
  { sub: "b2c7e7f4-5a44-4b0c-b0b7-3f1f0c9f6c33", email: "mia@home.example" },
] });
const server = leashed(process.execPath, [at("scripts/start.mjs"), "--port", String(SERVER), "--inspector-port", "0", "--persist-to", state, "--var", `ARTIFACTS_ACCESS_TEAM:${access.team}`, "--var", `ARTIFACTS_ACCESS_AUD:${access.audience}`], { cwd: at("."), env: process.env });
server.on("exit", (code) => { access.stop(); rmSync(state, { recursive: true, force: true }); process.exit(code ?? 0); });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => server.stdin.end());
for (let i = 0; i < 240 && !(await fetch(`${access.app}/view`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 500));
console.log(`
  Sign in here: ${access.app}
  There are three logins. Two are Mia's, so link them: ARTIFACTS_URL=http://localhost:${SERVER} npm run people

  Ctrl-C ends all of it. What follows is from npm start, and its link goes past the sign-in.`);
