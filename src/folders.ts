// Where a document stands in the list: a path of folders, such as "Clients/Acme/2027". "" is the top level.
//
// The path is a property of the document, like its title. A document is still found by its name, which is permanent, so
// putting it elsewhere breaks no link, no pass and no agent's work. A folder is nothing by itself: it is there as long
// as a document is in it, and somebody sees only those folders in which there is a document they have access to.
import { EditError } from "./core/types";

export const MAX_DEPTH = 10, MAX_FOLDER_NAME = 60;

/** A path as it is stored. Agents read it and people see it, so each part is one short line. */
export function folderPath(text: string): string {
  const parts = text.normalize("NFC").split("/").map((part) => part.replace(/[\s\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069<>]+/g, " ").trim()).filter(Boolean);
  if (parts.length > MAX_DEPTH) throw new EditError("bad_input", `folders can be ${MAX_DEPTH} deep at most`);
  for (const part of parts) {
    if (part === "." || part === "..") throw new EditError("bad_input", 'a folder can\'t be called "." or "..". Write the whole path, from the top.');
    if (part.length > MAX_FOLDER_NAME) throw new EditError("bad_input", `a folder's name may have ${MAX_FOLDER_NAME} characters at most`);
  }
  return parts.join("/");
}

/** Whether a path is this folder or one inside it. Everything is in "". */
export const isUnder = (path: string, folder: string): boolean => folder === "" || path === folder || path.startsWith(`${folder}/`);
