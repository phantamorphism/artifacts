// Starts the server on this machine only, and puts in the examples the first time.
// Everything is kept in .wrangler/state. Extra arguments go to wrangler, such as --port 9000.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import "./build.mjs";

const args = process.argv.slice(2);
const port = args.includes("--port") ? args[args.indexOf("--port") + 1] : "8799";
process.env.ARTIFACTS_URL = `http://localhost:${port}`;
const { base, me, artifacts } = await import("./dev.mjs");
const { leashed, startHelper } = await import("chat-component/helper");
// No look-up of this machine's location, and none of wrangler's own debugging pages.
const env = { ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", X_LOCAL_EXPLORER: "false", X_LOCAL_OBSERVABILITY: "false" };
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
// It runs Claude Code and Codex for the chat, because a Worker can't. It lives in this process. The server is on a leash
// from here, so however this process ends, neither of them stays behind.
const between = randomBytes(32).toString("hex"), helper = await startHelper({ secret: between });
const server = leashed(process.execPath, [wrangler, "dev", "--show-interactive-dev-session=false", "--log-level", "warn", "--var", `CHAT_HELPER:${helper.address}`, "--var", `CHAT_HELPER_SECRET:${between}`, ...args], { env, cwd: fileURLToPath(new URL("..", import.meta.url)) });
server.on("exit", (code) => helper.stop().then(() => process.exit(code ?? 0)));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => server.stdin.end());

for (let i = 0; i < 120; i++) {
  await new Promise((r) => setTimeout(r, 500));
  if (!(await fetch(`${base}/view`).then((r) => r.ok, () => false))) continue;
  const seed = spawnSync(process.execPath, [fileURLToPath(new URL("./seed.mjs", import.meta.url)), "--if-empty"], { env, encoding: "utf8" });
  if (seed.status !== 0) console.error(seed.stderr);
  const day = 24 * 3600;
  // It can't share or delete a document, as no agent can unless somebody says so, and what it makes is its person's until they share it.
  const { url, headers } = await artifacts.mcp({ agent: "claude-code", name: "Claude", for: me });
  const pass = await artifacts.passFor(me, { seconds: 7 * day, share: "manage" });
  // The chat says who can answer when somebody opens it.
  const answers = await new Promise((resolve) => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/chat/live/main`, ["chat", `pass.${pass}`]);
    socket.onmessage = ({ data }) => { resolve(JSON.parse(data).agents.map((a) => a.label)); socket.close(); };
    socket.onerror = () => resolve([]);
  });
  console.log(`
  Viewer, good for a week:
  ${base}/#pass=${pass}

  ${answers.length ? `${new Intl.ListFormat("en", { type: "disjunction" }).format(answers)} answers in the chat.` : "Nothing answers in the chat yet. Install Claude Code or Codex and sign in, or put an API key in .dev.vars, see README.md."}

  Claude Code, as an agent of ${me.name}, good for 90 days or until you end it under "Connected agents" in the viewer:
  claude mcp add --scope user --transport http artifacts ${url} --header "Authorization: ${headers.Authorization}"
`);
  break;
}
