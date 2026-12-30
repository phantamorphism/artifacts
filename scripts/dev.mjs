// The local server's address and secret, for the scripts here. Your own code has its own way to these two.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Artifacts } from "../dist/client.js";

const file = new URL("../.dev.vars", import.meta.url);
if (!existsSync(file)) writeFileSync(file, `ARTIFACTS_SECRET=${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
export const secret = /^ARTIFACTS_SECRET\s*=\s*"?([^"\n]+)/m.exec(readFileSync(file, "utf8"))[1];
export const base = process.env.ARTIFACTS_URL ?? "http://localhost:8799";
export const artifacts = new Artifacts({ url: base, secret });
/** Whoever sits at this machine. */
export const me = { id: "me", name: process.env.USER ?? "Me" };
