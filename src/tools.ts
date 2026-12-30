// The tools for agents. The same ones over MCP and over plain HTTP, for every harness. They only pass calls on to the
// artifact they name, and hold no state.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NAME, objectName } from "./access";
import type { Caller } from "./access";
import { answersInput } from "./artifact";
import type { Artifact } from "./artifact";
import { MAIN } from "./core/types";
import type { ToolResult } from "./core/types";
import type { ArtifactsEnv } from "./env";
import { TYPES } from "./types";
import { GUIDES, VERSION } from "./web.gen";

const withoutFrontmatter = (skill: string) => skill.replace(/^---\n[\s\S]*?\n---\n+/, "");

export const ABOUT = `Shared documents called artifacts, which people watch in a browser while agents work on them. Others may be editing the same one right now.
Types: ${Object.values(TYPES).map((t) => `${t.name} (${t.about})`).join(" ")}
Before you create or change a type for the first time, read its guide with artifact_guide, unless you have the skill artifact-<type>.
Everything in a document carries an id that the server issued. Keep ids when you change or move something, leave them off for something new.`;

/** "plan" is the document itself, "plan@shorter" is a draft of it. */
export function address(artifact: string): { name: string; draft: string } | null {
  const [name = "", draft = MAIN, more] = artifact.split("@");
  return NAME.test(name) && NAME.test(draft) && more === undefined ? { name, draft } : null;
}
/** The one place where a document is looked up, always in the caller's own space. */
export const documentOf = (env: ArtifactsEnv, caller: Caller, name: string): DurableObjectStub<Artifact> => env.ARTIFACTS.getByName(objectName(caller.space, name));

interface Context { env: ArtifactsEnv; caller: Caller; /** The address of this server, for uploads. */ base: string }
interface Tool {
  name: string;
  description: string;
  input: z.ZodRawShape;
  readOnly?: boolean;
  /** commandId: the same for a call that is sent twice. */
  run(context: Context, input: any, commandId?: string): Promise<ToolResult>;
}

const fine = (text: string): ToolResult => ({ ok: true, code: "ok", text, note: null });
const wrong = (text: string): ToolResult => ({ ok: false, code: "bad_input", text, note: null });

const artifact = z.string().describe('Name of the artifact, or "name@draft" for a draft of it');
const typeNames = z.enum(Object.keys(TYPES) as [string, ...string[]]);

type On = (stub: DurableObjectStub<Artifact>, draft: string, caller: Caller, input: any, commandId?: string) => Promise<ToolResult>;
/** A tool that works on the one artifact it is given. */
const on = (run: On): Tool["run"] => async ({ env, caller }, { artifact, ...input }, commandId) => {
  const to = address(artifact);
  if (!to) return wrong("Artifact names are lower case letters, digits and hyphens, such as launch-plan or launch-plan@shorter.");
  return run(documentOf(env, caller, to.name), to.draft, caller, input, commandId);
};

export const TOOLS: Tool[] = [
  {
    name: "artifact_list", readOnly: true,
    description: "List the artifacts you have access to: name, type, title, open drafts and who changed it last. The newest 200, or those that match a search.",
    input: { search: z.string().max(200).optional().describe("Words in the name or title"), type: typeNames.optional(), deleted: z.boolean().optional().describe("List what was deleted in the last 30 days and can be restored") },
    async run({ env, caller }, query) {
      const docs = await env.ARTIFACT_INDEX.getByName(caller.space).list(caller, query);
      return fine(docs.map((d) => `${d.name} (${d.type}): ${JSON.stringify(d.title)}. ${d.deleted ? `Deleted at ${new Date(d.deleted).toISOString()}.` : `Last changed by ${d.by} at ${new Date(d.updated).toISOString()}.`}${d.drafts.length ? ` Drafts: ${d.drafts.join(", ")}.` : ""}${d.role === "view" ? " You may only read it." : ""}`).join("\n")
        || (query.search || query.type || query.deleted ? "Nothing matches." : "There are none yet."));
    },
  },
  {
    name: "artifact_guide", readOnly: true,
    description: "How to work with artifacts, and how to make a good one of a given type. The same text as the skills artifacts and artifact-<type>.",
    input: { type: typeNames.optional() },
    run: async (_context, { type }) => fine(withoutFrontmatter(GUIDES[type ? `artifact-${type}` : "artifacts"]!)),
  },
  {
    name: "artifact_create",
    description: "Create an artifact. html, slides and app take their markup as content. sheet and diagram start empty and are filled with their own tool. The reply is the document with its ids.",
    input: {
      artifact: z.string().describe("A new name: lower case letters, digits and hyphens. It is permanent, the title isn't"), type: typeNames, title: z.string().min(1).max(200),
      content: z.string().optional().describe("For html an <article>, for slides a <deck>, for app an <app>. Leave ids out"),
    },
    async run({ env, caller }, { artifact, type, title, content }, commandId) {
      const to = address(artifact);
      if (!to) return wrong("Artifact names are lower case letters, digits and hyphens, such as launch-plan.");
      if (to.draft !== MAIN) return wrong("Make a draft with artifact_fork.");
      return documentOf(env, caller, to.name).create(caller, to.name, type, title, content, commandId);
    },
  },
  {
    name: "artifact_read", readOnly: true,
    description: "Read an artifact, or one part of it. Most types come as markup, one element per line. A sheet comes as a grid with formulas and what they come to.",
    input: { artifact, node: z.string().optional().describe("Id of the part to read. Leave out to read everything") },
    run: on((stub, draft, caller, { node }) => stub.read(caller, draft, node)),
  },
  {
    name: "artifact_grep", readOnly: true,
    description: "Search an artifact with a regular expression (case-insensitive). Returns each matching element whole, with its id. In scripts and styles it returns the matching lines.",
    input: { artifact, pattern: z.string(), node: z.string().optional().describe("Search only inside this part") },
    run: on((stub, draft, caller, { pattern, node }) => stub.grep(caller, draft, pattern, node)),
  },
  {
    name: "artifact_edit",
    description: `Replace exact text in an html, slides, diagram or app artifact, as in a file. old_string must match what you read, ids and line breaks included, and be unique unless replace_all is set. Matching is case-sensitive.
Keep an element's id to change it, leave the id off a new one. The result must be complete markup in the type's schema. To move something use artifact_move, which needs only its id.
Use edits for several replacements that must all apply or not at all.
An edit is refused if someone else changed the elements it touches since you read them. The reply then shows the current text, and quoting an element's whole current text always works.`,
    input: {
      artifact, old_string: z.string().optional(), new_string: z.string().optional(), replace_all: z.boolean().optional(),
      edits: z.array(z.object({ old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() })).min(1).optional()
        .describe("Instead of old_string and new_string: several replacements, applied in order as one change"),
    },
    run: on(async (stub, draft, caller, { old_string, new_string, replace_all, edits }, id) => {
      const single = old_string !== undefined && new_string !== undefined;
      if (single === (edits !== undefined)) return wrong("Give either old_string and new_string, or edits.");
      return stub.edit(caller, draft, edits ?? [{ old_string, new_string, ...(replace_all && { replace_all }) }], id);
    }),
  },
  {
    name: "artifact_move",
    description: "Move one element with everything inside it: a section, a slide, a list item, a table row, a sheet's row or column, a record. Only ids are needed, so it works while others edit inside it.",
    input: {
      artifact, id: z.string().describe("What to move"), after: z.string().optional().describe("Put it right after this element"),
      before: z.string().optional().describe("Or right before this one"), into: z.string().optional().describe("Or as the last thing inside this one"),
    },
    run: on((stub, draft, caller, { id, ...to }, commandId) => stub.move(caller, draft, id, to, commandId)),
  },
  ...Object.values(TYPES).flatMap(({ tool }): Tool[] => (tool ? [{
    name: tool.name, description: tool.description, input: { artifact, ...tool.input },
    run: on((stub, draft, caller, input, id) => stub.typeTool(caller, draft, tool.name, input, id)),
  }] : [])),
  {
    name: "artifact_image",
    description: `Store a picture (PNG, JPEG, GIF, WebP or AVIF, up to 10 MB) in an artifact, to show it with image:<id> as its address. Without data, the reply is a one-time address to send the file to from a shell: curl --data-binary @photo.png "<address>". That is the way for anything over a few KB.`,
    input: { artifact, data: z.string().max(400_000).optional().describe("A small picture as base64, up to 300 KB") },
    async run({ env, caller, base }, { artifact, data }) {
      const to = address(artifact);
      if (!to) return wrong("Name the artifact that the picture is for.");
      const stub = documentOf(env, caller, to.name);
      if (data !== undefined) {
        let bytes: Uint8Array;
        try { bytes = Uint8Array.from(atob(data.replace(/^data:[^,]*,/, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0)); } catch { return wrong("data is not base64."); }
        return stub.addImage(caller, bytes);
      }
      const { ticket, ...result } = await stub.uploadTicket(caller);
      return ticket ? fine(`Send the file within ten minutes. The answer is its id.\ncurl --data-binary @FILE "${base}/upload/${encodeURIComponent(caller.space)}/${to.name}/${ticket}"`) : result;
    },
  },
  {
    name: "artifact_wait", readOnly: true,
    description: "Wait until someone else changes the artifact, and hear what changed and who is here. Returns early on a change, otherwise after the given time. Also works for an artifact that somebody is about to create. Use it when your own part is done but depends on what others are still doing.",
    input: {
      artifact, seconds: z.number().min(1).max(50).optional().describe("20 if left out"),
      done: z.boolean().optional().describe("Tell the others that your own part is finished. Your next change takes it back. When everybody has said so, nobody waits any longer"),
    },
    run: on((stub, draft, caller, { seconds, done }) => stub.wait(caller, draft, seconds ?? 20, done ?? false)),
  },
  {
    name: "artifact_history", readOnly: true,
    description: "The last 50 changes to an artifact: number, time, who and what. A number is also a version, which artifact_restore can go back to.",
    input: { artifact, before: z.number().int().optional().describe("Only changes before this number") },
    run: on((stub, draft, caller, { before }) => stub.history(caller, draft, before)),
  },
  {
    name: "artifact_restore",
    description: "With version: put an artifact back to how it was right after that change, as a new change on top, so nothing is lost. This undoes what others did since, so do it only when asked to. Without version: bring back an artifact or a draft that was deleted.",
    input: { artifact, version: z.number().int().optional().describe("A number from artifact_history") },
    run: on((stub, draft, caller, { version }, id) => (version === undefined ? stub.bringBack(caller, draft) : stub.restoreVersion(caller, draft, version, id))),
  },
  {
    name: "artifact_delete",
    description: "Delete an artifact, or with name@draft only that draft. Do this only when somebody asked for it. It can be brought back for 30 days with artifact_restore.",
    input: { artifact },
    run: on((stub, draft, caller) => stub.remove(caller, draft)),
  },
  {
    name: "artifact_fork",
    description: "Make a draft: a private copy of an artifact to change without touching the original. It is then called name@draft in every tool.",
    input: { artifact: z.string().describe("The artifact to copy"), draft: z.string().describe("A new name for the draft: lower case letters, digits and hyphens") },
    run: on(async (stub, from, caller, { draft }, id) => (from === MAIN ? stub.fork(caller, draft, id) : wrong("A draft can only be made from the main document."))),
  },
  {
    name: "artifact_merge",
    description: "Merge a draft into its main document. Without commit it only shows what would happen: clean changes, sentences both sides changed, conflicts, and what main has changed since the draft was made. A merge applies as one change, and closes the draft. A conflict that a person's change is part of has to be settled by a person.",
    input: {
      artifact: z.string().describe('The draft, as "name@draft"'), commit: z.boolean().optional().describe("Really merge"),
      answers: answersInput.optional().describe('For each conflict key: "main", "draft" or {"value": "..."}. A value replaces the whole text, not only the words in conflict'),
    },
    run: on(async (stub, draft, caller, { commit, answers }, id) => {
      const { merge: _, ...result } = await stub.merge(caller, draft, commit ?? false, answers, id);
      return result;
    }),
  },
];

/** Runs a tool by name, for the plain HTTP route. Null when there is none. */
export async function runTool(context: Context, name: string, args: unknown, commandId?: string): Promise<ToolResult | null> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return null;
  const input = z.object(tool.input).safeParse(args ?? {});
  if (!input.success) return wrong(input.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return tool.run(context, input.data, commandId);
}

/** The tools as most model APIs take them. */
export const toolList = () => TOOLS.map(({ name, description, input }) => ({ name, description, input_schema: z.toJSONSchema(z.object(input), { io: "input" }) }));

export function toolServer(context: Context): McpServer {
  const server = new McpServer({ name: "artifacts", version: VERSION }, { instructions: ABOUT });
  for (const { name, description, input, readOnly, run } of TOOLS) {
    server.registerTool(name, { description, inputSchema: input, ...(readOnly && { annotations: { readOnlyHint: true } }) }, async (args: any, { _meta }: { _meta?: Record<string, unknown> }) => {
      // An ID that stays the same when a client sends the same call again. The model never sees it. Any client can
      // set "artifact/command-id". Claude Code's own ID for the call does as well.
      const id = _meta?.["artifact/command-id"] ?? _meta?.["claudecode/toolUseId"];
      const { ok, code, text, note } = await run(context, args, typeof id === "string" && id && id.length <= 200 ? id : undefined);
      return { isError: !ok && code !== "no_change", content: [text, note].filter((t) => t !== null).map((t) => ({ type: "text" as const, text: t })) };
    });
  }
  return server;
}
