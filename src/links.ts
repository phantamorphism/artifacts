// The chain of hashes in the tables. What a hash is made of is in core/chain.ts.
import { callHash, linkHash } from "./core/chain";
import type { Link } from "./core/chain";
import { MAIN } from "./core/types";

/** The hash of the last change of main or a draft, or of the last one before a given change. */
export function headBefore(sql: SqlStorage, draft: string, seq = Number.MAX_SAFE_INTEGER): string | null {
  const own = sql.exec<{ hash: string }>("SELECT hash FROM commands WHERE draft = ? AND seq < ? ORDER BY seq DESC LIMIT 1", draft, seq).toArray()[0];
  if (own || draft === MAIN) return own?.hash ?? null;
  const left = sql.exec<{ forked: number }>("SELECT forked FROM drafts WHERE name = ?", draft).toArray()[0];
  return left ? headBefore(sql, MAIN, left.forked + 1) : null;
}

/** All changes of main and all drafts in their order, or those of one. One at a time, because each can hold a large script twice. */
export function* links(sql: SqlStorage, after = 0, draft?: string): Generator<Link> {
  for (let from = after; ;) {
    const row = sql.exec(`SELECT seq, draft, id, who, name, acting_for "for", kind, ts, tool, summary, ops, request, read, detail, parents, hash FROM commands WHERE seq > ?${draft === undefined ? "" : " AND draft = ?"} ORDER BY seq LIMIT 1`, ...(draft === undefined ? [from] : [from, draft])).toArray()[0];
    if (!row) return;
    const { request, read, detail, ops, parents, ...rest } = row as Record<string, string>;
    yield { ...rest, ops: JSON.parse(ops!), parents: JSON.parse(parents!), call: callHash(request!, read!, detail!) } as unknown as Link;
    from = row.seq as number;
  }
}

/** Gives every change its hash, for documents from before there were any. */
export function chainAll(sql: SqlStorage): void {
  for (const link of links(sql)) {
    const parents = [headBefore(sql, link.draft, link.seq)];
    if (link.tool === "artifact_merge") {
      const { detail, request } = sql.exec<{ detail: string; request: string }>("SELECT detail, request FROM commands WHERE seq = ?", link.seq).one();
      const draft = JSON.parse(detail).draft ?? JSON.parse(request).draft;
      if (sql.exec("SELECT 1 FROM commands WHERE draft = ? AND seq < ? LIMIT 1", draft ?? "", link.seq).toArray().length) parents.push(headBefore(sql, draft, link.seq));
    }
    const known = parents.filter((hash) => hash !== null);
    sql.exec("UPDATE commands SET parents = ?, hash = ? WHERE seq = ?", JSON.stringify(known), linkHash({ ...link, parents: known }), link.seq);
  }
}
