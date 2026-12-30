// What a document type has to provide. Everything else (storage, read checks, notes, live view,
// drafts, merging, history) is shared and never needs to know which type it is handling.
import type { z } from "zod";
import type { Schema } from "../core/schema";
import type { Edit } from "../core/ops";
import type { Doc } from "../core/types";

/** The records of an app, by collection. */
export type Data = Record<string, Record<string, string | number | boolean | null>[]>;

export interface DocType {
  name: string;
  /** One line for agents choosing a type. */
  about: string;
  schema: Schema;
  title(doc: Doc): string;

  /**
   * The document as HTML, for the body of the sandboxed frame. Elements with data-id light up when they change.
   * Elements with data-edit can be typed into by a person, see edit below.
   */
  view(doc: Doc): string;
  css: string;
  /**
   * Types whose documents run their own scripts return their data here. The view then only holds code, so a change
   * of data is handed to the running scripts, and a change of code reloads the frame.
   */
  data?(doc: Doc): Data;

  /** The source of an empty document, in the type's own markup. IDs are ignored. */
  start?(title: string): string;
  /** For types that choose their own IDs instead: builds the empty document. */
  build?(edit: Edit, title: string): void;

  /** Rules about the document as a whole. Throws an EditError, or returns why it is not valid. */
  check?(doc: Doc): string | null;
  /** Changes the type itself makes after any command, to keep the document consistent. Not subject to read checks. Returns what the author should know. */
  follow?(before: Doc, edit: Edit, merging?: boolean): string[] | void;

  /** What agents read instead of markup. A type with this can't be changed with artifact_edit. */
  read?(doc: Doc, id: string): string;
  /** The type's own editing tool. */
  tool?: TypeTool;
  /** A person typed `value` into the element with data-edit="id". Without this, it replaces the node's text. */
  edit?(edit: Edit, id: string, value: string): void;
}

export interface TypeTool {
  name: string;
  description: string;
  input: z.ZodRawShape;
  /** Changes edit.doc. Returns extra lines for the reply, such as computed values. */
  run(edit: Edit, input: any, issued: (id: string) => boolean): string[];
}
