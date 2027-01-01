// The local server's address and secret, for the scripts here. Your own code has its own way to these two.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Artifacts } from "../dist/client.js";

const file = new URL("../.dev.vars", import.meta.url);
if (!existsSync(file)) writeFileSync(file, `ARTIFACTS_SECRET=${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
export const secret = /^ARTIFACTS_SECRET\s*=\s*"?([^"\n]+)/m.exec(readFileSync(file, "utf8"))[1];
export const base = process.env.ARTIFACTS_URL ?? "http://localhost:8799";
export const artifacts = new Artifacts({ url: base, secret });
const account = () => { try { return execFileSync(fileURLToPath(new URL("account-name.sh", import.meta.url)), { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
/** Whoever sits at this machine. The ID never changes, whatever the account is called: what they made is under it. */
export const me = { id: "me", name: account() || "Me" };
