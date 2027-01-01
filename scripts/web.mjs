// Puts the viewer's files and the skills into modules, so that the package needs no static assets and no bundler rules.
// Every npm script runs this first.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
export const files = Object.fromEntries(readdirSync(new URL("src/web/", root), { withFileTypes: true }).filter((f) => f.isFile()).map(({ name }) => name).sort().map((name) => [name, read(`src/web/${name}`)]));
// Palette goes into the viewer's own two files, with its letters, so that nothing else has to be served or allowed. package.json says which commit of it.
const palette = "node_modules/@phantamorphism/palette/dist";
files["viewer.css"] = `${read(`${palette}/palette.css`)}\n${files["viewer.css"]}`;
files["viewer.js"] = buildSync({ absWorkingDir: fileURLToPath(root), entryPoints: ["src/web/viewer.js"], bundle: true, write: false, format: "iife", target: "es2022", charset: "utf8", legalComments: "inline", logLevel: "warning", minify: true,
  alias: { "palette-fonts": `./${palette}/fonts` }, loader: { ".woff2": "binary" } }).outputFiles[0].text;
const guides = Object.fromEntries(readdirSync(new URL("skills/", root)).sort().map((name) => [name, read(`skills/${name}/SKILL.md`)]));
const version = `${JSON.parse(read("package.json")).version}-${createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 8)}`;
const text = `// Made by scripts/web.mjs from src/web and skills. Don't edit.
export const VERSION = ${JSON.stringify(version)};
export const FILES: Record<string, string> = ${JSON.stringify(files, null, 1)};
export const GUIDES: Record<string, string> = ${JSON.stringify(guides, null, 1)};
`;
const save = (path, text) => {
  let old = "";
  try { old = read(path); } catch { /* the first time */ }
  if (old !== text) writeFileSync(new URL(path, root), text);
};
save("src/web.gen.ts", text);
