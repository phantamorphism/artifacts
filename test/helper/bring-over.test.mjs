// scripts/bring-over.mjs: the documents of a server into an app in Cell. With databases made here, one of them open and
// with its last changes still in its log, as a running server has them. The apps that are made this way do it with real ones.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { bringOver, cellApps } from "../../scripts/bring-over.mjs";

const temp = mkdtempSync(join(tmpdir(), "bring-over-")), open = [];
after(() => { for (const db of open) db.close(); rmSync(temp, { recursive: true, force: true }); });
const database = (file, sql, keep = false) => {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
  db.exec(sql);
  if (keep) open.push(db); else db.close();
};
const read = (file) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare("SELECT * FROM t").all().map((r) => r.v); } finally { db.close(); } };
/** Every file under a folder with what is in it. */
const all = (folder) => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => [join(f.parentPath, f.name), readFileSync(join(f.parentPath, f.name)).toString("base64")]));

let n = 0;
/** A server's state folder, an app and a place for Cell's apps. */
function setting() {
  const at = join(temp, String(n++)), from = join(at, "state"), app = join(at, "app"), apps = join(at, "apps");
  for (const d of ["v3/do/mine-Artifact", "v3/do/mine-ArtifactIndex", "v3/do/mine-Other"]) mkdirSync(join(from, d), { recursive: true });
  database(join(from, "v3/do/mine-Artifact/a1.sqlite"), "CREATE TABLE t (v); INSERT INTO t VALUES ('one')", true);
  database(join(from, "v3/do/mine-Artifact/metadata.sqlite"), "CREATE TABLE t (v)");
  database(join(from, "v3/do/mine-ArtifactIndex/i1.sqlite"), "CREATE TABLE docs (name, deleted); INSERT INTO docs VALUES ('a', NULL), ('b', NULL), ('c', 5)", true);
  mkdirSync(app); mkdirSync(apps);
  writeFileSync(join(app, "app.json"), JSON.stringify({ id: "dev.example.mine", name: "Mine", workers: { web: { main: "x.js", objects: { Artifact: { storageKey: "mine-Artifact" }, ArtifactIndex: { storageKey: "mine-ArtifactIndex" }, Desk: {} } } } }));
  return { from, app, apps, data: join(apps, "dev.example.mine") };
}

describe("bringing documents over into Cell", () => {
  it("copies them as they are at this moment, and leaves the server's own as they were", async () => {
    const { from, app, apps, data } = setting(), before = all(from);
    assert.ok(readFileSync(join(from, "v3/do/mine-Artifact/a1.sqlite-wal")).length > 0, "the last changes are only in the log");
    const done = await bringOver({ from, app, apps });
    assert.deepEqual([done.documents, done.deleted, done.aside], [2, 1, null]);
    assert.deepEqual(read(join(data, "objects/mine-Artifact/a1.sqlite")), ["one"]);
    assert.deepEqual(readdirSync(join(data, "objects")).sort(), ["mine-Artifact", "mine-ArtifactIndex"]);
    assert.deepEqual(readdirSync(data), ["objects"]);
    assert.deepEqual(all(from), before);
  });

  it("doesn't touch documents that the app has, and puts them aside when told to", async () => {
    const { from, app, apps, data } = setting(), own = join(data, "objects/mine-Artifact"), desk = join(data, "objects/web.Desk");
    for (const d of [own, desk]) mkdirSync(d, { recursive: true });
    database(join(own, "a1.sqlite"), "CREATE TABLE t (v); INSERT INTO t VALUES ('mine')");
    writeFileSync(join(desk, "d.sqlite"), "kept");
    const before = all(apps);
    await assert.rejects(bringOver({ from, app, apps }), /has documents in Cell already\. Nothing was changed/);
    assert.deepEqual(all(apps), before);
    const { aside } = await bringOver({ from, app, apps, replace: true });
    assert.deepEqual(read(join(data, "objects/mine-Artifact/a1.sqlite")), ["one"]);
    assert.deepEqual(read(join(aside, "mine-Artifact/a1.sqlite")), ["mine"]);
    assert.equal(readFileSync(join(desk, "d.sqlite"), "utf8"), "kept");
  });

  it("changes nothing when the app runs, when there is nothing to bring, or when a document is damaged", async () => {
    const { from, app, apps, data } = setting();
    const gate = createServer((_, r) => { r.statusCode = 403; r.end(); });
    await new Promise((r) => gate.listen(0, "127.0.0.1", r));
    mkdirSync(data); writeFileSync(join(data, "port"), String(gate.address().port));
    await assert.rejects(bringOver({ from, app, apps, replace: true }), /is running in Cell/);
    await new Promise((r) => { gate.closeAllConnections(); gate.close(r); });
    await assert.rejects(bringOver({ from: join(from, "nowhere"), app, apps }), /There are no documents of Mine/);
    writeFileSync(join(from, "v3/do/mine-Artifact/bad.sqlite"), "this is no database, however long it goes on. ".repeat(50));
    await assert.rejects(bringOver({ from, app, apps }));
    assert.deepEqual(readdirSync(data), ["port"]);
  });

  it("takes an app that has started and holds nothing for one without documents", async () => {
    const { from, app, apps, data } = setting();
    mkdirSync(join(data, "objects/mine-Artifact"), { recursive: true });
    database(join(data, "objects/mine-Artifact/metadata.sqlite"), "CREATE TABLE t (v)");
    assert.equal((await bringOver({ from, app, apps })).aside, null);
  });

  it("finds where Cell keeps its apps, and never makes that folder", () => {
    const home = join(temp, "cell");
    assert.throws(() => cellApps({ CELL_DATA: home }), /Cell hasn't run here yet/);
    assert.ok(!existsSync(home));
    mkdirSync(home);
    assert.equal(cellApps({ CELL_DATA: home }), join(home, "apps"));
    writeFileSync(join(home, "settings.json"), JSON.stringify({ storage: "/somewhere/else" }));
    assert.equal(cellApps({ CELL_DATA: home }), "/somewhere/else");
  });
});
