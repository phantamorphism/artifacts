// Puts the package as it is now into the example, as anybody would install it.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../example/", import.meta.url));
for (const old of ["artifacts", ".package-lock.json"]) rmSync(`${cwd}node_modules/${old}`, { recursive: true, force: true });
execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], { cwd, stdio: "inherit", shell: process.platform === "win32" });
await import("../example/secret.mjs");
