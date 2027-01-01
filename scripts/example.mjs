// Puts the package as it is now into the example, as anybody would install it.
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../example/", import.meta.url));
// Under a name without the version, so that the example asks for the same file after every release.
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
copyFileSync(new URL(`../artifacts-${version}.tgz`, import.meta.url), `${cwd}artifacts.tgz`);
for (const old of ["artifacts", ".package-lock.json"]) rmSync(`${cwd}node_modules/${old}`, { recursive: true, force: true });
execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], { cwd, stdio: "inherit", shell: process.platform === "win32" });
await import("../example/secret.mjs");
