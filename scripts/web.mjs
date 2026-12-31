// Puts the viewer's files and the skills into modules, so that the package needs no static assets and no bundler rules.
// Every npm script runs this first.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const files = Object.fromEntries(readdirSync(new URL("src/web/", root)).sort().map((name) => [name, read(`src/web/${name}`)]));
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
// The page around the viewer that npm start opens. It isn't part of the package.
save("chat/page.gen.ts", `// Made by scripts/web.mjs from chat. Don't edit.
export const PAGE: Record<string, string> = ${JSON.stringify(Object.fromEntries(["page.html", "page.js", "adapter.js"].map((name) => [name, read(`chat/${name}`)])), null, 1)};
`);
