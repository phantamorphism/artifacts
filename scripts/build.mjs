// Makes dist/: three files that need nothing else installed.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import "./web.mjs";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
rmSync(at("dist"), { recursive: true, force: true });
mkdirSync(at("dist"));
const shared = { bundle: true, format: "esm", target: "es2022", legalComments: "none", logLevel: "warning" };
await build({ ...shared, entryPoints: [at("src/worker.ts")], outfile: at("dist/worker.js"), external: ["cloudflare:*", "node:*"], conditions: ["workerd", "worker", "import"], minifySyntax: true, minifyWhitespace: true });
await build({ ...shared, entryPoints: [at("src/client.ts")], outfile: at("dist/client.js") });
copyFileSync(at("src/web/embed.js"), at("dist/embed.js"));
for (const name of ["worker", "embed"]) copyFileSync(at(`types/${name}.d.ts`), at(`dist/${name}.d.ts`));
execFileSync(process.execPath, [at("node_modules/typescript/bin/tsc"), "--declaration", "--emitDeclarationOnly", "--ignoreConfig", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", "--lib", "es2022,dom", "--types", "", "--strict", "--rootDir", at("src"), "--outDir", at("dist"), at("src/client.ts")], { stdio: "inherit" });
writeFileSync(at("dist/client.d.ts"), readFileSync(at("dist/client.d.ts"), "utf8").replaceAll('"./pass"', '"./pass.js"')); // for projects that resolve modules as Node does
console.log(["worker", "client", "embed"].map((name) => `dist/${name}.js  ${Math.round(statSync(at(`dist/${name}.js`)).size / 1000)} KB`).join("\n"));
