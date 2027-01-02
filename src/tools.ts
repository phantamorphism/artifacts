// The tools for agents. The same ones over MCP and over plain HTTP, for every harness. They only pass calls on to the
// artifact they name, and hold no state.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { NAME, objectName } from "./access";
import type { Caller } from "./access";
import { answersInput } from "./artifact";
import type { Artifact } from "./artifact";
import type { Command } from "./contract";
import { MAIN } from "./core/types";
import type { ToolResult } from "./core/types";
import { EditError } from "./core/types";
import type { ArtifactsEnv } from "./env";
import { folderPath, isUnder } from "./folders";
import type { Allowance } from "./limits";
import type { Types } from "./registry";
import { GUIDES, VERSION } from "./web.gen";

const withoutFrontmatter = (skill: string) => skill.replace(/^---\n[\s\S]*?\n---\n+/, "");

const about = (types: Types) => `Shared documents called artifacts, which people watch in a browser while agents work on them. Others may be editing the same one right now.
Types: ${types.list.map((t) => `${t.name} (${t.about})`).join(" ")}
Before you create or change a type for the first time, read its guide with artifact_guide, unless you have the skill artifact-<type>.
Everything in a document carries an id that the server issued. Keep ids when you change or move something, leave them off for something new.
An artifact can stand in a folder, such as "Clients/Acme". Its name stays the same wherever it is, and the tools take only the name.`;

/** "plan" is the document itself, "plan@shorter" is a draft of it. */
export function address(artifact: string): { name: string; draft: string } | null {
  const [name = "", draft = MAIN, more] = artifact.split("@");
  return NAME.test(name) && NAME.test(draft) && more === undefined ? { name, draft } : null;
}
/** The one place where a document is looked up, always in the caller's own space. */
export const documentOf = (env: ArtifactsEnv, caller: Caller, name: string): DurableObjectStub<Artifact> => env.ARTIFACTS.getByName(objectName(caller.space, name));

interface Context { env: ArtifactsEnv; caller: Caller; /** The address of this server, for uploads. */ base: string; /** What the caller may still ask for. */ may: Allowance }
/** commandId: the same for a call that is sent twice. */
type Run = (context: Context, input: any, commandId?: string) => Promise<ToolResult>;
/** One of the tools that every type shares. */
interface Shared { name: string; description: string; input: z.ZodRawShape; readOnly?: boolean; run: Run }
/** Any tool, as it is offered and called. */
interface Tool { name: string; description: string; readOnly: boolean; /** JSON Schema. */ schema: Record<string, unknown>; call: Run }

const fine = (text: string): ToolResult => ({ ok: true, code: "ok", text, note: null });
const wrong = (text: string): ToolResult => ({ ok: false, code: "bad_input", text, note: null });

const artifact = z.string().describe('Name of the artifact, or "name@draft" for a draft of it');

type On = (stub: DurableObjectStub<Artifact>, draft: string, caller: Caller, input: any, commandId: string | undefined, may: Allowance) => Promise<ToolResult>;
/** A tool that works on the one artifact it is given. */
const on = (run: On): Run => async ({ env, caller, may }, { artifact, ...input }, commandId) => {
  const to = address(artifact);
  if (!to) return wrong("Artifact names are lower case letters, digits and hyphens, such as launch-plan or launch-plan@shorter.");
  return run(documentOf(env, caller, to.name), to.draft, caller, input, commandId, may);
};

const names = (types: { name: string }[]) => types.map((t) => t.name).join(", ").replace(/, ([^,]*)$/, " and $1");

function sharedTools(types: Types): Shared[] {
  const typeName = z.enum(types.names as [string, ...string[]]);
  const markup = types.list.filter((t) => t.start), others = types.list.filter((t) => !t.start), text = types.list.filter((t) => !t.read);
  return [
    {
      name: "artifact_list", readOnly: true,
      description: "List the artifacts you have access to: name, type, title, folder, open drafts and who changed it last. The newest 200, or those that match a search. Without a search it also lists the folders.",
      input: { search: z.string().max(200).optional().describe("Words in the name, title or folder"), folder: z.string().max(1000).optional().describe('Only what is in this folder and the ones inside it, such as "Clients/Acme"'), type: z.string().max(20).optional().describe("Only this type"), deleted: z.boolean().optional().describe("List what was deleted in the last 30 days and can be restored") },
      async run({ env, caller }, { folder, ...query }) {
        const index = env.ARTIFACT_INDEX.getByName(caller.space);
        let under = "";
        try { under = folderPath(folder ?? ""); } catch (e) { if (e instanceof EditError) return wrong(e.message); throw e; }
        const docs = await index.list(caller, { ...query, ...(under && { folder: under, nested: true }) });
        const folders = query.search || query.type || query.deleted ? [] : (await index.folders(caller)).filter((f) => f.path && isUnder(f.path, under));
        const listed = folders.slice(0, 200).map((f) => `${JSON.stringify(f.path)} (${f.documents})`).join(", ") + (folders.length > 200 ? ` and ${folders.length - 200} more` : "");
        return fine((listed && `Folders, with how many are in each: ${listed}\n`) + docs.map((d) => `${d.name} (${d.type}): ${JSON.stringify(d.title)}${d.folder && ` in ${JSON.stringify(d.folder)}`}. ${d.deleted ? `Deleted${d.deletedBy ? ` by ${d.deletedBy}` : ""} at ${new Date(d.deleted).toISOString()}.` : `Last changed by ${d.by} at ${new Date(d.updated).toISOString()}.`}${d.drafts.length ? ` Drafts: ${d.drafts.join(", ")}.` : ""}${d.role === "view" ? " You may only read it." : ""}`).join("\n")
          || (query.search || query.type || query.deleted || under ? "Nothing matches." : "There are none yet."));
      },
    },
    {
      name: "artifact_guide", readOnly: true,
      description: "How to work with artifacts, and how to make a good one of a given type. The same text as the skills artifacts and artifact-<type>.",
      input: { type: typeName.optional() },
      run: async (_context, { type }) => fine(withoutFrontmatter(type ? types.get(type)!.guide : `${GUIDES.artifacts!.trimEnd()}\n\n## The types here\n\n${types.list.map((t) => `- ${t.name}: ${t.about}`).join("\n")}\n`)),
    },
    {
      name: "artifact_create",
      description: `Create an artifact.${markup.length ? ` ${names(markup)} take${markup.length > 1 ? "" : "s"} markup as content.` : ""}${others.length ? ` ${names(others)} ${others.length > 1 ? "start" : "starts"} empty and ${others.length > 1 ? "are" : "is"} filled with ${others.length > 1 ? "their" : "its"} own tool.` : ""} The reply is the document with its ids.`,
      input: {
        artifact: z.string().describe("A new name: lower case letters, digits and hyphens. It is permanent, the title isn't"), type: typeName, title: z.string().min(1).max(200),
        content: z.string().optional().describe(`The markup to start with. ${markup.map((t) => `For ${t.name} a <${t.schema.root}>.`).join(" ")} Leave ids out. Without content it starts empty`),
        folder: z.string().max(1000).optional().describe('Where to put it, such as "Clients/Acme". A folder is there as soon as something is in it. Left out: the top level'),
      },
      async run({ env, caller, may }, { artifact, type, title, content, folder }, commandId) {
        const to = address(artifact);
        if (!to) return wrong("Artifact names are lower case letters, digits and hyphens, such as launch-plan.");
        if (to.draft !== MAIN) return wrong("Make a draft with artifact_fork.");
        return may.making(async () => documentOf(env, caller, to.name).create(caller, to.name, type, title, content, commandId, undefined, folder));
      },
    },
    {
      name: "artifact_read", readOnly: true,
      description: "Read an artifact, or one part of it. Most types come as markup, one element per line. A type with a text form of its own comes as that, such as a sheet as a grid with formulas and what they come to.",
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
      description: `Replace exact text in an artifact, as in a file. For ${names(text)}. old_string must match what you read, ids and line breaks included, and be unique unless replace_all is set. Matching is case-sensitive.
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
    {
      name: "artifact_folder",
      description: "Put an artifact into another folder. That is where everybody finds it from then on. Its name, its content and who has access stay as they are.",
      input: { artifact, folder: z.string().max(1000).describe('The whole path, such as "Clients/Acme". It need not exist yet. "" is the top level') },
      async run({ env, caller }, { artifact, folder }) {
        const to = address(artifact);
        if (!to) return wrong("Name the artifact to put into the folder.");
        if (to.draft !== MAIN) return wrong("A draft is where its document is. Give the document's name.");
        return documentOf(env, caller, to.name).place(caller, folder);
      },
    },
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
      name: "artifact_undo",
      description: "Take back your own last change to an artifact, or an earlier one of yours by its number. What others have changed since stays as it is, and the reply says so. Call it again to go further back. It never touches anybody else's changes: for that there is artifact_restore.",
      input: { artifact, change: z.number().int().optional().describe("The number of one of your changes, from artifact_history") },
      run: on((stub, draft, caller, { change }, id) => stub.undo(caller, draft, change, id)),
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
      run: on(async (stub, from, caller, { draft }, id, may) => (from === MAIN ? may.making(async () => stub.fork(caller, draft, id)) : wrong("A draft can only be made from the main document."))),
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
}

/** What agents get from a server that knows these types: the shared tools, and one for each command and each query of each type. */
export class Toolbox {
  readonly tools: Tool[];
  constructor(private readonly types: Types) {
    const shared = sharedTools(types).map(({ name, description, input, readOnly = false, run }): Tool => {
      const shape = z.object(input);
      const { $schema: _, ...schema } = z.toJSONSchema(shape, { io: "input" });
      return { name, description, readOnly, schema, async call(context, args, commandId) {
        const read = shape.safeParse(args);
        return read.success ? run(context, read.data, commandId) : wrong(read.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
      } };
    });
    type Call = (stub: DurableObjectStub<Artifact>, draft: string, caller: Caller, input: unknown, commandId?: string) => Promise<ToolResult>;
    const ownTool = (tool: string, { description, input }: Pick<Command, "description" | "input">, readOnly: boolean, run: Call): Tool => ({
      name: tool, description, readOnly,
      schema: { ...input, properties: { artifact: { type: "string", description: artifact.description }, ...input.properties }, required: ["artifact", ...(input.required ?? [])] },
      // The document checks the rest, because it is what knows the contract that holds for it.
      call: async (context, args, commandId) => (typeof args.artifact === "string" ? on(run)(context, args, commandId) : wrong(`artifact: name the document to ${readOnly ? "ask about" : "change"}`)),
    });
    const own = [
      ...types.queries.map(({ tool, query }) => ownTool(tool, query, true, async (stub, draft, caller, input) => stub.ask(caller, draft, tool, input))),
      ...types.commands.map(({ tool, command }) => ownTool(tool, command, false, async (stub, draft, caller, input, id) => stub.typeTool(caller, draft, tool, input, id))),
    ];
    const at = shared.findIndex((t) => t.name === "artifact_move") + 1;
    this.tools = [...shared.slice(0, at), ...own, ...shared.slice(at)];
  }

  /** Runs a tool by name. Null when there is none. */
  async run(context: Context, name: string, args: unknown, commandId?: string): Promise<ToolResult | null> {
    const tool = this.tools.find((t) => t.name === name);
    if (!tool) return null;
    return tool.call(context, args && typeof args === "object" ? args : {}, commandId);
  }

  /** The tools as most model APIs take them. */
  list = () => this.tools.map(({ name, description, schema }) => ({ name, description, input_schema: schema }));
  /** The names of those that change nothing. Not in the list, because model APIs refuse what they don't know. */
  get reads(): string[] { return this.tools.filter((t) => t.readOnly).map((t) => t.name); }

  /** The same over MCP. */
  server(context: Context): Server {
    const server = new Server({ name: "artifacts", version: VERSION }, { capabilities: { tools: {} }, instructions: about(this.types) });
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: this.tools.map(({ name, description, schema, readOnly }) => ({ name, description, inputSchema: schema as { type: "object" }, ...(readOnly && { annotations: { readOnlyHint: true } }) })) }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args, _meta } }) => {
      // An ID that stays the same when a client sends the same call again. The model never sees it. Any client can
      // set "artifact/command-id". Claude Code's own ID for the call does as well.
      const id = _meta?.["artifact/command-id"] ?? _meta?.["claudecode/toolUseId"];
      // Each call by itself, because one message can hold many.
      const { ok, code, text, note } = context.may.call() ?? await this.run(context, name, args, typeof id === "string" && id && id.length <= 200 ? id : undefined) ?? wrong(`There is no tool called ${name}.`);
      return { isError: !ok && code !== "no_change", content: [text, note].filter((t) => t !== null).map((t) => ({ type: "text" as const, text: t })) };
    });
    return server;
  }
}
