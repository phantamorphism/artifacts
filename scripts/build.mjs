// Makes dist/: files that need nothing else installed.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import "./web.mjs";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
rmSync(at("dist"), { recursive: true, force: true });
mkdirSync(at("dist"));
const shared = { bundle: true, format: "esm", target: "es2022", legalComments: "none", logLevel: "warning" };
await build({ ...shared, entryPoints: [at("src/worker.ts")], outfile: at("dist/worker.js"), external: ["cloudflare:*", "node:*"], conditions: ["workerd", "worker", "import"], minifySyntax: true, minifyWhitespace: true });
await build({ ...shared, entryPoints: [at("chat/index.ts")], outfile: at("dist/chat.js"), external: ["cloudflare:*", "node:*"], conditions: ["workerd", "worker", "import"], minifySyntax: true, minifyWhitespace: true });
await build({ ...shared, entryPoints: [at("chats/index.ts")], outfile: at("dist/chats.js"), external: ["cloudflare:*", "node:*"], conditions: ["workerd", "worker", "import"], minifySyntax: true, minifyWhitespace: true });
await build({ ...shared, entryPoints: [at("desktop/index.ts")], outfile: at("dist/desktop.js"), external: ["cloudflare:*", "node:*"], conditions: ["workerd", "worker", "import"], minifySyntax: true, minifyWhitespace: true });
await build({ ...shared, entryPoints: [at("identity/index.ts")], outfile: at("dist/identity.js") });
await build({ ...shared, entryPoints: [at("chat/helper.mjs")], outfile: at("dist/helper.js"), platform: "node", target: "node22" });
await build({ ...shared, entryPoints: [at("src/client.ts")], outfile: at("dist/client.js") });
await build({ ...shared, entryPoints: [at("src/contract.ts")], outfile: at("dist/type.js") });
copyFileSync(at("src/web/embed.js"), at("dist/embed.js"));
// The viewer has Palette in it, with letters, colors and icons by others.
cpSync(at("node_modules/@phantamorphism/palette/dist/licenses"), at("dist/licenses"), { recursive: true });
copyFileSync(at("node_modules/@phantamorphism/palette/LICENSE"), at("dist/licenses/palette.txt"));
for (const name of ["worker", "embed", "agent", "viewer", "chat", "chats", "desktop", "helper", "identity"]) copyFileSync(at(`types/${name}.d.ts`), at(`dist/${name}.d.ts`));
execFileSync(process.execPath, [at("node_modules/typescript/bin/tsc"), "--declaration", "--emitDeclarationOnly", "--ignoreConfig", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", "--lib", "es2022,dom", "--types", "", "--strict", "--rootDir", at("src"), "--outDir", at("dist"), at("src/client.ts"), at("src/contract.ts")], { stdio: "inherit" });
writeFileSync(at("dist/type.d.ts"), 'export * from "./contract";\n');
for (const file of ["client", "contract", "type", "prose", "core/input", "core/schema", "core/text", "core/types"]) { // for projects that resolve modules as Node does
  const path = at(`dist/${file}.d.ts`);
  writeFileSync(path, readFileSync(path, "utf8").replace(/(from |import\()"(\.[^"]*?)(\.js)?"/g, '$1"$2.js"'));
}
console.log(["worker", "client", "type", "embed", "chat", "chats", "desktop", "helper", "identity"].map((name) => `dist/${name}.js  ${Math.round(statSync(at(`dist/${name}.js`)).size / 1000)} KB`).join("\n"));
