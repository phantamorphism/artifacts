// What was deleted and can still be brought back: documents, and drafts of documents that are there.
//
// The list of a space knows of both, so that the viewer can ask for them. One function says what somebody hears of, and it
// lets through only what Artifact.bringBack would do for them too: a document for those who manage it, and a draft for
// those and for whoever made it, as long as they may still change the document.
import { atLeast, roleIn } from "./access";
import type { Access, Caller } from "./access";

export const DAY = 86_400_000;
/** How long something deleted can be brought back. */
export const KEEP_DAYS = 30;

/** A deleted draft, as its document reports it to the list. maker: who made it, by ID. Nobody else is told that. */
export interface GoneDraft { name: string; maker: string; deleted: number; by: string | null }
/** Something that somebody may bring back. */
export interface Gone {
  name: string;
  /** Null when it is the document itself. */
  draft: string | null;
  type: string; title: string; folder: string;
  deleted: number;
  /** Null when that was before it was kept. */
  by: string | null;
  /** Until when it can be brought back. */
  until: number;
}
/** What the list keeps of a document for this. */
export interface Kept { name: string; type: string; title: string; folder: string; access: string; deleted: number | null; deletedBy: string | null; gone: string }

/** What of this document the caller may bring back. While the document is deleted, its drafts wait for it. */
export function goneFor(caller: Caller, { name, type, title, folder, access, deleted, deletedBy, gone }: Kept, now = Date.now()): Gone[] {
  if (deleted === null && gone === "[]") return [];
  const role = roleIn(caller, name, JSON.parse(access) as Access), manages = atLeast(role, "manage");
  if (!atLeast(role, "edit") || (deleted !== null && !manages)) return [];
  const all = deleted !== null ? [{ draft: null, deleted, by: deletedBy }]
    : (JSON.parse(gone) as GoneDraft[]).filter((d) => manages || d.maker === caller.subjects[0]).map((d) => ({ draft: d.name, deleted: d.deleted, by: d.by }));
  return all.map((each) => ({ name, type, title, folder, ...each, until: each.deleted + KEEP_DAYS * DAY })).filter((each) => each.until > now);
}
