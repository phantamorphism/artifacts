// Makes the secret for this machine, once.
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const file = new URL(".dev.vars", import.meta.url);
if (!existsSync(file)) writeFileSync(file, `ARTIFACTS_SECRET=${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
console.log("http://localhost:8787");
