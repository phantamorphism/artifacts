// Starts a Worker with wrangler, on this machine, with storage of its own, and waits until it answers.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** kept: a folder for its storage that stays when it stops. Without one it gets its own, which goes. */
export async function start(folder, port, path, extra = [], kept) {
  const state = kept ?? mkdtempSync(join(tmpdir(), "artifacts-"));
  const env = { ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", X_LOCAL_EXPLORER: "false", X_LOCAL_OBSERVABILITY: "false" };
  const child = spawn(process.execPath, [join(folder, "node_modules/wrangler/bin/wrangler.js"), "dev", "--show-interactive-dev-session=false", "--log-level", "warn", "--port", String(port), "--inspector-port", "0", "--persist-to", state, ...extra], { cwd: folder, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => { log += d; }); child.stderr.on("data", (d) => { log += d; });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(log);
    if (await fetch(base + path).then((r) => r.status < 500, () => false)) return { base, log: () => log, async stop() { child.kill("SIGTERM"); await new Promise((r) => child.once("exit", r)); if (!kept) rmSync(state, { recursive: true, force: true }); } };
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`the server didn't start:\n${log}`);
}
