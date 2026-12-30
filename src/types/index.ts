// Every document type there is. To add one: a file like these, a line here, and skills/artifact-<name>/SKILL.md.
import { app } from "./app";
import { diagram } from "./diagram";
import { html } from "./html";
import { sheet } from "./sheet";
import { slides } from "./slides";
import type { DocType } from "./type";

export const TYPES: Record<string, DocType> = Object.fromEntries([html, slides, sheet, diagram, app].map((type) => [type.name, type]));
