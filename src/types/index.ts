// The types that come with the package. Each is made with src/contract.ts and nothing else, like one from outside.
// To add one: a file like these, a line here, and skills/artifact-<name>/SKILL.md for its guide.
import type { DocType } from "../contract";
import { app } from "./app";
import { diagram } from "./diagram";
import { html } from "./html";
import { sheet } from "./sheet";
import { slides } from "./slides";

export const builtInTypes: DocType[] = [html, slides, sheet, diagram, app];
