// Copies the documents of a server that wrangler runs into an app in Cell, with their history, drafts and pictures.
//
//   node scripts/bring-over.mjs <the server's state folder> <the app's folder> [--replace]
//
// The two use the same engine, and it keeps each document in a file of its own, whose name comes from the document's name
// and from what its class is filed under. So it is a copy of files, when app.json files the classes under the same as
// wrangler does: "objects": { "Artifact": { "storageKey": "<the Worker's name in wrangler.jsonc>-Artifact" } }, and the
// same for ArtifactIndex. Classes without a storageKey are left alone.
//
// The server's folder is only read, and the server may be running. The app may not. Where the app has documents already
// nothing happens, unless --replace says so. Then those are put aside, in the app's own folder of data, and not deleted.
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Where Cell keeps the data of its apps: crates/core/src/lib.rs and settings.rs in its repository. */
export function cellApps(env = process.env) {
  const data = env.CELL_DATA ? resolve(env.CELL_DATA) : join(process.platform === "darwin" ? join(homedir(), "Library/Application Support") : env.XDG_DATA_HOME || join(homedir(), ".local/share"), "cell");
  // Cell brings over what it kept under an earlier name when it first starts. It wouldn't any more if this made the folder.
  if (!existsSync(data)) throw new Error(`Cell hasn't run here yet: there is no ${data}. Open it once, then do this again.`);
  const settings = join(data, "settings.json");
  return (existsSync(settings) && JSON.parse(readFileSync(settings, "utf8")).storage) || join(data, "apps");
}

const files = (folder) => (existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith(".sqlite")) : []);
const print = (file) => (existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null);
const running = async (data) => {
  const port = existsSync(join(data, "port")) && readFileSync(join(data, "port"), "utf8").trim();
  return !!port && fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status === 403, () => false);
};

/** One database as it is at one moment, also while its server writes: with its log, and again if either changed meanwhile. */
function copy(from, to) {
  for (let i = 0; i < 20; i++) {
    const before = [print(from), print(`${from}-wal`)];
    for (const end of ["", "-wal"]) { rmSync(to + end, { force: true }); if (existsSync(from + end)) copyFileSync(from + end, to + end); }
    if ([from, `${from}-wal`].every((f, n) => print(f) === before[n]) && ["", "-wal"].every((end, n) => print(to + end) === before[n])) return;
  }
  throw new Error(`${from} keeps changing. Stop the server it belongs to, then do this again.`);
}

export async function bringOver({ from, app: folder, replace = false, apps = cellApps() }) {
  const { DatabaseSync } = await import("node:sqlite").catch(() => { throw new Error("This needs Node 22.13 or later."); });
  const app = JSON.parse(readFileSync(join(folder, "app.json"), "utf8")), objects = Object.values(app.workers).flatMap((w) => Object.entries(w.objects ?? {}));
  const keys = objects.flatMap(([, o]) => o.storageKey ?? []), index = objects.find(([name]) => name === "ArtifactIndex")?.[1].storageKey;
  if (!keys.length || !index) throw new Error(`${join(folder, "app.json")} doesn't say what its documents are filed under, see the start of this file.`);
  const source = join(resolve(from), "v3/do"), data = join(apps, app.id), there = (key) => files(join(data, "objects", key)).filter((f) => f !== "metadata.sqlite"); // that one is there from the first start
  if (!files(join(source, index)).length) throw new Error(`There are no documents of ${app.name} in ${resolve(from)}.`);
  if (await running(data)) throw new Error(`${app.name} is running in Cell. Stop it there, then do this again.`);
  const had = keys.filter((key) => there(key).length);
  if (had.length && !replace) throw new Error(`${app.name} has documents in Cell already. Nothing was changed. With --replace they are put aside first.`);

  // Everything is copied and looked at before the app's own folder gets any of it.
  const staging = join(data, `bringing-over-${randomUUID().slice(0, 8)}`);
  const count = { documents: 0, deleted: 0 };
  try {
    for (const key of keys) {
      mkdirSync(join(staging, key), { recursive: true });
      for (const name of files(join(source, key))) {
        const file = join(staging, key, name);
        copy(join(source, key, name), file);
        const db = new DatabaseSync(file);
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
          const said = Object.values(db.prepare("PRAGMA quick_check").get())[0];
          if (said !== "ok") throw new Error(`${join(source, key, name)} is damaged: ${said}`);
          if (key === index && db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'docs'").get()) for (const { deleted } of db.prepare("SELECT deleted FROM docs").all()) count[deleted === null ? "documents" : "deleted"]++;
        } finally { db.close(); }
      }
    }
    let aside = null;
    if (had.length) {
      aside = join(data, "put-aside", new Date().toISOString().replace(/[:.]/g, "-"));
      mkdirSync(aside, { recursive: true });
      for (const key of had) renameSync(join(data, "objects", key), join(aside, key));
    }
    mkdirSync(join(data, "objects"), { recursive: true });
    for (const key of keys) {
      rmSync(join(data, "objects", key), { recursive: true, force: true }); // no documents in it, or it was put aside
      renameSync(join(staging, key), join(data, "objects", key));
    }
    return { name: app.name, ...count, to: join(data, "objects"), aside };
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), [from, app] = args.filter((a) => !a.startsWith("--"));
  if (!from || !app) { console.error("node scripts/bring-over.mjs <the server's state folder> <the app's folder> [--replace]"); process.exit(2); }
  await bringOver({ from, app, replace: args.includes("--replace") }).then(
    ({ name, documents, deleted, to, aside }) => console.log(`${name} has ${documents} document${documents === 1 ? "" : "s"} now${deleted ? `, and ${deleted} deleted ones that can be brought back` : ""}.\n  They are in ${to}\n  The ones of the server are where they were, and as they were.${aside ? `\n  What the app had before is in ${aside}` : ""}`),
    (e) => { console.error(e.message); process.exit(1); },
  );
}
