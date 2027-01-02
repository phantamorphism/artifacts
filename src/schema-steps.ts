// The tables of the two Durable Objects, and how they change between versions.
//
// Every document carries the number of the last step it has taken, and takes the missing ones when it is next opened.
// So a new version of this package needs no migration run by you, however many documents there are.
//
// To change a table: add a step at the end. Never edit one that has been released, because there are documents that
// have already taken it. A step runs once, in a transaction with everything else that opening the document does.
// It is SQL, or a function where SQL isn't enough.
import { chainAll } from "./links";

export type Step = string | ((sql: SqlStorage) => void);

export const ARTIFACT_STEPS: Step[] = [
  // 1. The proof of concept.
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS drafts (name TEXT PRIMARY KEY, forked INTEGER NOT NULL, by TEXT NOT NULL, merged INTEGER);
   CREATE TABLE IF NOT EXISTS nodes (draft TEXT NOT NULL, id TEXT NOT NULL, parent TEXT, ord INTEGER NOT NULL, kind TEXT NOT NULL, props TEXT NOT NULL,
     version INTEGER NOT NULL, created INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (draft, id)) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS commands (seq INTEGER PRIMARY KEY, draft TEXT NOT NULL, id TEXT NOT NULL UNIQUE, who TEXT NOT NULL, kind TEXT NOT NULL,
     ts INTEGER NOT NULL, tool TEXT NOT NULL, request TEXT NOT NULL, read TEXT NOT NULL, ops TEXT NOT NULL, summary TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS snapshots (draft TEXT NOT NULL, seq INTEGER NOT NULL, doc TEXT NOT NULL, PRIMARY KEY (draft, seq));
   CREATE TABLE IF NOT EXISTS agents (name TEXT NOT NULL, draft TEXT NOT NULL, view TEXT NOT NULL, PRIMARY KEY (name, draft))`,
  // 2. Real identities: who is an ID now, and the name is beside it. Drafts can be deleted. Images.
  `ALTER TABLE commands ADD COLUMN name TEXT NOT NULL DEFAULT '';
   ALTER TABLE commands ADD COLUMN acting_for TEXT;
   ALTER TABLE commands ADD COLUMN detail TEXT NOT NULL DEFAULT '{"what":"","ids":[]}';
   UPDATE commands SET name = who;
   CREATE INDEX commands_by_draft ON commands (draft, seq);
   ALTER TABLE drafts ADD COLUMN by_id TEXT NOT NULL DEFAULT '';
   ALTER TABLE drafts ADD COLUMN deleted INTEGER;
   ALTER TABLE agents ADD COLUMN used INTEGER NOT NULL DEFAULT 0;
   DROP TABLE IF EXISTS calls;
   CREATE TABLE images (id TEXT PRIMARY KEY, type TEXT NOT NULL, bytes INTEGER NOT NULL, by TEXT NOT NULL, ts INTEGER NOT NULL);
   CREATE TABLE image_parts (id TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, n)) WITHOUT ROWID`,
  // 3. Every change has the hash of the one before it. Changes that were there already get theirs now.
  (sql) => {
    sql.exec("ALTER TABLE commands ADD COLUMN parents TEXT NOT NULL DEFAULT '[]'; ALTER TABLE commands ADD COLUMN hash TEXT NOT NULL DEFAULT ''");
    chainAll(sql);
  },
  // 4. Who deleted a draft. A document in which something is deleted tells the list about it once more, which has only now a place for that.
  `ALTER TABLE drafts ADD COLUMN deleted_by TEXT;
   INSERT OR REPLACE INTO meta SELECT 'rev', CAST(COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'rev'), 0) + 1 AS TEXT)
     WHERE EXISTS (SELECT 1 FROM drafts WHERE deleted IS NOT NULL) OR EXISTS (SELECT 1 FROM meta WHERE key = 'deleted');
   INSERT OR REPLACE INTO meta SELECT 'unlisted', '1' WHERE EXISTS (SELECT 1 FROM drafts WHERE deleted IS NOT NULL) OR EXISTS (SELECT 1 FROM meta WHERE key = 'deleted')`,
];

export const INDEX_STEPS: Step[] = [
  `CREATE TABLE docs (name TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL, drafts TEXT NOT NULL, updated INTEGER NOT NULL, by TEXT NOT NULL,
     access TEXT NOT NULL, deleted INTEGER, rev INTEGER NOT NULL);
   CREATE INDEX docs_by_time ON docs (updated);
   CREATE TABLE cut_off (sub TEXT PRIMARY KEY, before INTEGER NOT NULL);
   CREATE TABLE hang_ups (sub TEXT PRIMARY KEY, done_to TEXT NOT NULL)`,
  // 2. Folders. A document keeps its own among its meta values, so its tables stay as they are.
  `ALTER TABLE docs ADD COLUMN folder TEXT NOT NULL DEFAULT '';
   CREATE INDEX docs_by_folder ON docs (folder, updated)`,
  // 3. What can be brought back: who deleted a document, and the drafts of it that were deleted.
  `ALTER TABLE docs ADD COLUMN deletedBy TEXT;
   ALTER TABLE docs ADD COLUMN gone TEXT NOT NULL DEFAULT '[]'`,
];

const exists = (sql: SqlStorage, table: string) => sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray().length > 0;

/** Whether this object has ever held anything. Asking for a document that isn't there must not leave one behind. */
export const isEmpty = (sql: SqlStorage) => !exists(sql, "meta") && !exists(sql, "steps");

export function takeSteps(storage: DurableObjectStorage, steps: Step[]): void {
  const { sql } = storage;
  const taken = exists(sql, "steps") ? sql.exec<{ n: number }>("SELECT n FROM steps").one().n : exists(sql, "meta") ? 1 : 0;
  if (taken === steps.length && exists(sql, "steps")) return;
  if (taken > steps.length) throw new Error(`This was written by a newer version of the artifacts package (step ${taken}, this one knows ${steps.length}).`);
  storage.transactionSync(() => {
    for (const step of steps.slice(taken)) if (typeof step === "string") sql.exec(step); else step(sql);
    sql.exec("CREATE TABLE IF NOT EXISTS steps (n INTEGER NOT NULL); DELETE FROM steps; INSERT INTO steps VALUES (?)", steps.length);
  });
}
