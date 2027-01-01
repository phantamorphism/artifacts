// The types that one server knows. Made once, when the Worker starts, and used by the routes and by the documents alike.
import { defineType, toolName, versionOf } from "./contract";
import type { Command, DocType, Element, PreviewPart, Query } from "./contract";
import { Edit } from "./core/ops";
import { sum } from "./core/patch";
import { EditError } from "./core/types";
import type { Doc } from "./core/types";
import { builtInTypes } from "./types";

/** What anybody may know about a type: for the viewer, and for a page or an agent around it. */
export interface TypeInfo {
  name: string; label: string; about: string; icon?: string; preview?: PreviewPart[]; version: number;
  /** The outermost element of its markup. */
  root: string;
  /** Whether a new one can be made from markup, and an existing one changed as markup. */
  markup: { create: boolean; edit: boolean };
  presents: boolean;
  /** Whether it can be shown what a draft changes. */
  compares: boolean;
  /** Whether people can add a picture. */
  pictures: boolean;
  /** What people can begin an empty one with, where they can't just type. */
  starter?: { label: string; about: string };
  enter?: Record<string, string>;
  commands: { name: string; tool: string; description: string; input: object; inView: boolean }[];
  queries: { name: string; tool: string; description: string; input: object }[];
}

export class Types {
  private readonly all = new Map<string, DocType>();
  private readonly tools = new Map<string, { type: DocType; name: string; command: Command }>();
  private readonly asks = new Map<string, { type: DocType; name: string; query: Query }>();

  constructor(list: DocType[]) {
    if (!Array.isArray(list) || !list.length) throw new Error("types must be a list with at least one document type");
    for (const each of list) {
      const type = contained(defineType(each));
      if (this.all.has(type.name)) throw new Error(`Two document types are called "${type.name}".`);
      this.all.set(type.name, type);
      for (const [name, command] of Object.entries(type.commands ?? {})) this.tools.set(toolName(type, name), { type, name, command });
      for (const [name, query] of Object.entries(type.queries ?? {})) this.asks.set(toolName(type, name), { type, name, query });
    }
  }

  get names(): string[] { return [...this.all.keys()]; }
  get list(): DocType[] { return [...this.all.values()]; }
  get(name: string): DocType | null { return this.all.get(name) ?? null; }
  /** The command behind a tool's name. */
  command(tool: string) { return this.tools.get(tool) ?? null; }
  /** The query behind a tool's name. */
  query(tool: string) { return this.asks.get(tool) ?? null; }
  get queries() { return [...this.asks].map(([tool, { type, name, query }]) => ({ tool, type, name, query })); }
  get commands() { return [...this.tools].map(([tool, { type, name, command }]) => ({ tool, type, name, command })); }

  readonly info = (): TypeInfo[] => this.list.map((type) => ({
    name: type.name, label: type.label, about: type.about, ...(type.icon && { icon: type.icon }), ...(type.preview && { preview: type.preview }), version: versionOf(type), root: type.schema.root,
    markup: { create: !!type.start, edit: !type.read }, presents: type.presents === true, compares: (type.viewer ?? type).compares === true, pictures: Object.hasOwn(type.schema.elements, "img"),
    ...(type.starter && { starter: { label: type.starter.label, about: type.starter.about } }),
    ...(type.enter && { enter: type.enter }),
    commands: Object.entries(type.commands ?? {}).map(([name, { description, input, inView }]) => ({ name, tool: toolName(type, name), description, input, inView: inView === true })),
    queries: Object.entries(type.queries ?? {}).map(([name, { description, input }]) => ({ name, tool: toolName(type, name), description, input })),
  }));
}

export const builtIn = new Types(builtInTypes);

/**
 * A type whose mistakes stay its own. When its code throws something it didn't mean to, the call is refused like any
 * other, nothing is written, and the error is in the server's log. Otherwise one bad document could end a live
 * connection, or leave a viewer waiting for an answer.
 */
function contained(type: DocType): DocType {
  const guard = <F extends (...args: any[]) => any>(what: string, fn: F, self: object): F => ((...args: unknown[]) => {
    try { return fn.apply(self, args); } catch (e) {
      if (e instanceof EditError) throw e;
      console.error(`The document type "${type.name}" failed in ${what}:`, e);
      throw new EditError("type_failed", `the document type "${type.name}" failed in ${what}: ${String((e as Error)?.message ?? e).slice(0, 300)}. Nothing was changed.`);
    }
  }) as F;
  const guards = (what: string, all: Record<string, (...args: any[]) => any>) => Object.fromEntries(Object.entries(all).map(([name, fn]) => [name, guard(`${what} ${name}`, fn, all)]));
  const own = Object.fromEntries((["title", "start", "build", "check", "follow", "read", "view", "data", "edit", "named", "retitle", "page"] as const).flatMap((key) => (type[key] ? [[key, guard(key, type[key] as (...args: any[]) => any, type)]] : [])));
  // The schema's own checks run on whatever anybody writes, so they are held in the same way.
  const elements = <E extends Element>(all: Record<string, E>) => Object.fromEntries(Object.entries(all).map(([kind, element]) => [kind, element.attribute ? { ...element, attribute: guard(`the attributes of <${kind}>`, element.attribute, element) } : element]));
  return {
    ...type, ...own, ...(type.starter && { starter: { ...type.starter, fill: guard("its starter", type.starter.fill, type.starter) } }), ...(type.viewer && { viewer: { ...type.viewer, data: guard("the data for its viewer", type.viewer.data, type.viewer) } }), schema: { ...type.schema, elements: elements(type.schema.elements), ...(type.schema.inline && { inline: elements(type.schema.inline) }) },
    ...(type.upgrades && { upgrades: guards("the upgrade to version", type.upgrades) }),
    ...(type.commands && { commands: Object.fromEntries(Object.entries(type.commands).map(([name, command]) => [name, { ...command, run: guard(`the command ${name}`, command.run, command) }])) }),
    ...(type.queries && { queries: Object.fromEntries(Object.entries(type.queries).map(([name, query]) => [name, { ...query, run: guard(`the query ${name}`, query.run, query) }])) }),
  };
}

/**
 * Takes a document from one version of its type to the present one. The same document always gets the same IDs for what
 * a step puts in. So a draft and the main document, which take the steps apart from each other, still agree on what is
 * the same thing, and so does an earlier version that is looked at later.
 *
 * That works only for something there is one of. "The second row" is another row in a draft where one was added above
 * it, and a merge would then put one side's change on the other side's thing. So a second one has to be named.
 */
export function upgraded(type: DocType, doc: Doc, from: number): Edit {
  let step = from;
  const placed = new Set<string>();
  const edit = new Edit(doc, (parent, kind) => {
    const place = `${step}/${parent}/${kind}`;
    if (placed.has(place)) throw new EditError("type_failed", `the step to version ${step} puts in more than one <${kind}> in the same place. Give each an ID that comes from what it belongs to, so that drafts agree on which is which.`);
    placed.add(place);
    return `u${letters(sum(place))}${letters(sum(`${place}/again`))}`;
  });
  while (step < versionOf(type)) type.upgrades![++step]!(edit);
  return edit;
}
const letters = (n: number) => Array.from({ length: 7 }, (_, i) => "abcdefghjkmnpqrstuvwxyz234567892"[Math.floor(n / 32 ** i) % 32]).join("");
