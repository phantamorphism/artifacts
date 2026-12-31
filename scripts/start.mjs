// Starts the server on this machine only, and puts in the examples the first time.
// Everything is kept in .wrangler/state. Extra arguments go to wrangler, such as --port 9000.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import "./build.mjs";

const args = process.argv.slice(2);
const port = args.includes("--port") ? args[args.indexOf("--port") + 1] : "8799";
process.env.ARTIFACTS_URL = `http://localhost:${port}`;
const { base, me, artifacts, secret } = await import("./dev.mjs");
const { leashed, startHelper } = await import("../dist/helper.js");
// No look-up of this machine's location, and none of wrangler's own debugging pages.
const env = { ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", X_LOCAL_EXPLORER: "false", X_LOCAL_OBSERVABILITY: "false" };
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
// It runs Claude Code or Codex for the chat, because a Worker can't. It lives in this process. The server is on a leash
// from here, so however this process ends, neither of them stays behind.
const helper = await startHelper({ secret });
const server = leashed(process.execPath, [wrangler, "dev", "--show-interactive-dev-session=false", "--log-level", "warn", "--var", `ARTIFACTS_CHAT_HELPER:${helper.address}`, ...args], { env, cwd: fileURLToPath(new URL("..", import.meta.url)) });
server.on("exit", (code) => helper.stop().then(() => process.exit(code ?? 0)));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => server.stdin.end());

for (let i = 0; i < 120; i++) {
  await new Promise((r) => setTimeout(r, 500));
  if (!(await fetch(`${base}/view`).then((r) => r.ok, () => false))) continue;
  const seed = spawnSync(process.execPath, [fileURLToPath(new URL("./seed.mjs", import.meta.url)), "--if-empty"], { env, encoding: "utf8" });
  if (seed.status !== 0) console.error(seed.stderr);
  const day = 24 * 3600;
  const { url, headers } = await artifacts.mcp({ agent: "claude-code", name: "Claude", for: me }, { share: "manage", max: "manage" });
  const pass = await artifacts.passFor(me, { seconds: 7 * day, share: "manage" });
  const chat = await fetch(`${base}/v1/chat`, { headers: { authorization: `Bearer ${pass}` } }).then((r) => (r.ok ? r.json() : null), () => null);
  console.log(`
  Viewer, good for a week:
  ${base}/#pass=${pass}

  ${chat?.problem ? `The chat can't answer. ${chat.problem}` : chat?.name ? `${chat.name} answers in the chat.` : `Nothing answers in the chat yet. Install Claude Code or Codex and sign in, or put an API key in .dev.vars, see README.md.`}

  Claude Code, as an agent of ${me.name}, good for 90 days:
  claude mcp add --scope user --transport http artifacts ${url} --header "Authorization: ${headers.Authorization}"
`);
  break;
}
