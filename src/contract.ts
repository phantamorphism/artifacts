// The contract of a document type: what it is made of, what can be done to it, and how it looks. The server serves
// contracts and knows no type by name. The five types that come with it use this file and nothing else, so whatever
// they can do, a type of yours can. It is public as "artifacts/type".
//
//   const checklist = defineType({
//     name: "checklist", label: "Checklist", about: "Things to do, ticked off together.", guide: "…",
//     schema: { root: "checklist", elements: { … } },
//     start: (title) => `<checklist title="${escapeAttr(title)}"></checklist>`,
//     title: (doc) => doc.nodes.get(doc.root)!.props.title ?? "",
//     view: (doc) => `…`,
//     commands: { tick: command({ description: "…", input: { … }, run(edit, { id }) { edit.set(id, "done", "yes"); } }) },
//   });
//
// A document is a tree of nodes, and everything that happens to it is a handful of operations on them: insert, set,
// move, delete. A command says what it wants by calling these on an Edit. That is why a type gets history, drafts,
// merging, live viewers and protection against stale edits without writing any of it.
//
// A type is part of your server and is trusted like the rest of it. The documents of that type are not: anybody who
// may edit one decides what is in it. So escape what you put in a view, and check in schema and check what must hold.
import { inputProblem } from "./core/input";
import type { FromInput, Input } from "./core/input";
import type { Schema } from "./core/schema";
import type { Actor, DocView, NodeView, Op, Place, Props } from "./core/types";

export type { FromInput, Input } from "./core/input";
export type { Element, Schema } from "./core/schema";
export type { Actor, DocView as Doc, NodeView as Node, Op, Place, Props } from "./core/types";
export { only, required } from "./core/schema";
export { escape, escapeAttr, subtree } from "./core/text";
export { EditError } from "./core/types";
export * as prose from "./prose";

/** A document being changed. Every change is checked and stored as a whole, or not at all. */
export interface Edit {
  /** As it is now, with what this edit has done so far. */
  readonly doc: DocView;
  /** What this edit has done so far. */
  readonly ops: readonly Op[];
  node(id: string): NodeView | undefined;
  /** Puts in a node and returns its ID. Leave the ID out, unless your type names things itself, as a sheet does with B5. */
  insert(place: Place, kind: string, props: Props, id?: string): string;
  /** Sets an attribute, or "#text". null takes it away. */
  set(id: string, prop: string, value: string | null): void;
  /** Adds to an attribute that holds a number. Agents may do this without having read it. */
  add(id: string, prop: string, by: number): void;
  /** Makes it another kind of element. It stays the same node, with its ID, its history and what is inside it. */
  rename(id: string, kind: string): void;
  move(id: string, place: Place): void;
  /** Takes out a node with everything inside it. */
  remove(id: string): void;
  /** The place after the last child. */
  last(parent: string): Place;
}

/** The records of a document that runs its own scripts, by collection. */
export type Data = Record<string, Record<string, string | number | boolean | null>[]>;

/** Something that can be done to a document of this type. Agents get it as the tool artifact_<type>_<command>. */
export interface Command<T = any> {
  /** For the model that decides whether to use it. */
  description: string;
  /** JSON Schema. Whatever arrives is checked against it before run is called, whoever sent it. */
  input: Input & { type: "object" };
  /**
   * Also possible from inside the document: a click on an element with data-command, the type's viewer, or the document's own script.
   * That is done in the name of whoever is looking, if they may edit. So allow it only for what is fine to do by one click.
   */
  inView?: boolean;
  /** Makes the change. Throw an EditError to refuse. Returns what the author should hear besides what changed, such as computed values. */
  run(edit: Edit, input: T, context: CommandContext): string[] | void;
}
/**
 * A question to a document of this type, for what reading or searching it doesn't answer: which way leads from one node
 * of a graph to another, or what a plan comes to. Agents get it as the tool artifact_<type>_<query>, marked as one that
 * only reads, so whoever may view the document can ask. A type that has just one calls it query: then the chat says that it
 * is looking into the document, and not that it changes it.
 */
export interface Query<T = any> {
  /** For the model that decides whether to use it. */
  description: string;
  /** JSON Schema, checked like a command's. */
  input: Input & { type: "object" };
  /**
   * The answer, for an agent to read. With read: the nodes that it shows whole, each of which then counts as read, so that
   * the agent may change it. Leave out what the answer only mentions. Throw an EditError when there is no answer.
   */
  run(doc: DocView, input: T): string | { text: string; read?: readonly string[] };
}
/** What a page that people look at is made with, see page. */
export interface OnShow {
  /** Whether this document has ever used an ID, as in CommandContext. */
  issued(id: string): boolean;
}
export interface CommandContext {
  /** Who does it, as their pass says. */
  by: Actor;
  /** Whether this document has ever used an ID, for types that name things themselves. A name that is used again would bring back the old thing's history. */
  issued(id: string): boolean;
}

/**
 * A type's own viewer. It runs in the same sandboxed frame as everything else, so it has no network, no storage and no
 * eval. It is the only script there besides the server's: what a document holds can't run, even if the viewer puts it
 * into the page as it is.
 *
 * The view stays. It is on show where the script doesn't run or fails, and it is the HTML of the HTTP interface.
 * What the script finds in the browser is described in "artifacts/viewer".
 */
export interface Viewer {
  /**
   * The whole script as text, bundled into one file that isn't a module, such as esbuild makes with --format=iife. It
   * calls artifact.viewer(start). Anybody can fetch it without a pass, so it holds no secrets.
   */
  script: string;
  /**
   * What the script gets of a document, as JSON: when it starts, and again after every change. Only the lines of it that
   * changed go over the wire, and every small part has a line of its own. So a list of parts is better than one long text.
   */
  data(doc: DocView): unknown;
  /**
   * It can show two versions at once, and what is different between them. Then people can ask for that: in a draft, to
   * see what merging it would do, and in an earlier version, to see what has changed since. The script gets the version
   * before as now.before, made by the same data. Left out, nobody is offered it.
   */
  compares?: boolean;
}

/** A part of a type's preview. */
export interface PreviewPart {
  /** As in the d of an SVG path, on a sheet 160 wide and 100 high. */
  d: string;
  /**
   * How it is drawn. Three are lines: heading is thick and strong, text is a paler stroke for a line of writing, and line is thin,
   * for edges and arrows. Two are filled: panel is pale, and ink is strong. The colors are the viewer's, so they fit light and dark.
   */
  as: "heading" | "text" | "line" | "panel" | "ink";
}

export interface DocType {
  /** Lower case letters and digits, 20 at most. Permanent: it is stored in every document of this type. */
  name: string;
  /** For people. */
  label: string;
  /** One line, for people and agents who choose a type. */
  about: string;
  /** How to make a good one, in Markdown. Agents get it from artifact_guide. The text of a SKILL.md will do. */
  guide: string;
  /** The path of an icon, as in the d of an SVG path. Drawn as a line in a square of 24. */
  icon?: string;
  /**
   * What one looks like, roughly, for the card that people make a new one from. Drawn in this order, later parts over earlier ones.
   * Left out, the card has the icon, large. So it is only worth it for a type whose looks say more than that.
   */
  preview?: PreviewPart[];

  /** 1 if left out. Raise it when documents that exist wouldn't fit the new contract, and say in upgrades how they get there. */
  version?: number;
  /**
   * How a document gets to a version from the one before. Each document takes the steps it is missing when it is next
   * opened. Never edit a step that has been released.
   *
   * Main and its drafts take a step apart from each other, and have to agree afterwards on what is the same thing. So
   * change nodes where they are, with set and rename, instead of replacing them. What a step puts in gets the same ID
   * everywhere as long as it is the only one of its kind in its place. For more than one, name each after what it
   * belongs to: edit.insert(place, "row", {}, `row-${item.id}`). Without that the step is refused.
   */
  upgrades?: Record<number, (edit: Edit) => void>;

  /** What a document may contain. */
  schema: Schema;
  title(doc: DocView): string;
  /**
   * A person gave it another title. Left out, that sets the attribute title of the outermost element. Where title() then says
   * something else, people aren't offered it, so a type whose title is somewhere else says here how to change it.
   */
  retitle?(edit: Edit, title: string): void;

  /** The source of an empty document, in the type's own markup. One of start and build is needed. */
  start?(title: string): string;
  /** For types that name their nodes themselves: builds the empty document. */
  build?(edit: Edit, title: string): void;
  /**
   * For a type whose documents people can't begin by themselves, such as an app, which is code: something small that works. As long as
   * a document holds nothing but its outermost element, the viewer shows this in its place: a button with the label, and about in the words after
   * "something small that works:".
   */
  starter?: { label: string; about: string; fill(edit: Edit): void };

  /** Rules about the document as a whole. Throws an EditError, or returns why it is not valid. */
  check?(doc: DocView): string | null;
  /** Changes the type itself makes after any command, to keep the document consistent. Not subject to read checks. Returns what the author should know. */
  follow?(before: DocView, edit: Edit, merging?: boolean): string[] | void;

  /** What can be done to a document, besides changing its markup and moving its parts, which every type gets. By name: lower case letters, digits and _. */
  commands?: Record<string, Command>;
  /** What can be asked of a document, besides reading and searching it. By name, like commands, and no name can be both. */
  queries?: Record<string, Query>;
  /** What agents read instead of markup. A type with this is changed only by its commands. */
  read?(doc: DocView, id: string): string;
  /**
   * What people call a part, for the history: "Seed crackers, Price" for a cell. Left out, or when it returns nothing, a part goes by
   * the first words in it. So it is only needed for parts that hold no words of their own.
   */
  named?(doc: DocView, id: string): string | undefined;
  /** With read: the kinds of element that a search looks at, one by one. All that have no children, if left out. */
  searched?: string[];

  /**
   * The document as HTML, for the body of the sandboxed frame. These attributes mean something there:
   *   data-id             the node this shows. It lights up when it changes, and it is what somebody has selected.
   *                       People can also point at it and say in the chat what should change there.
   *   data-called         beside data-id, what people call it when they point at it and it holds no words, such as "the arrow from Oven to Shop".
   *   data-edit           a person can type into it, see edit. With data-plain as plain text. With data-source that is what they edit.
   *   data-stand-in       beside data-edit, and the same words as in the element: they only stand in for ones that nobody has written yet. They are
   *                       pale, and out of the way as soon as somebody goes there to type. Who leaves without a word leaves them as they were.
   *   data-command        a click runs that command, if it is inView. On an <input> it is Enter that does.
   *   data-command-input  what the command gets, as JSON.
   *   data-command-value  on an <input>: the property that gets what was typed.
   *   data-command-pick   on a button: what is still missing, as paths into the input, such as "connect.0.from connect.0.to". After a click on it,
   *                       each click on something with data-command-target gives its data-id to the next of them, and then it runs.
   *                       Meanwhile the outermost element of the page has data-picking, with how many there are.
   *   data-command-then   "type": what the command has put in is ready to be typed into.
   *   data-grid           on a table that people fill in: Enter goes to the cell below.
   *   data-next           in the place of data-id, on something that isn't there yet: the ID it gets when somebody types into it.
   *   data-read           on text that is read from top to bottom, such as an article: beside it is who changed what lately, and where one is among its h2.
   *   data-shrink         on something with a width of its own, such as a drawing: it gets smaller until it fits beside nothing else, down to half its size.
   *   data-slide          with presents: one of the parts that are shown one at a time. data-fit: say so when it holds more than fits.
   */
  view(doc: DocView): string;
  /**
   * The same for the page that people look at now, with what is only good for somebody who is there: something empty to type into,
   * and buttons. Left out, it is the view. An earlier version, a comparison and the HTTP interface always have the view.
   */
  page?(doc: DocView, live: OnShow): string;
  /**
   * What is different between two views can be marked in the newer one: the words that came and went, whole parts that are new,
   * and where something was. Then people can ask for that in a draft, to see what merging it would do, and an earlier version
   * shows what was changed in it. It goes by data-id, so give one to every part that can change by itself. Left out, a draft has
   * no button for it, and an earlier version marks only which parts were changed. A type with a viewer says it there.
   */
  compares?: boolean;
  /** Where the reader may change the document, :root has data-editable. */
  css?: string;
  /** A script of the type's own that draws the document in the browser, for what HTML and CSS can't do. */
  viewer?: Viewer;
  /** People can show it one part at a time on the whole screen. */
  presents?: boolean;
  /**
   * For types whose documents run scripts of their own. They get no network, and only what is returned here. The view
   * then only holds code, so a change of data is handed to the running scripts, and a change of code starts them again.
   * Scripts change data with artifact.run(command, input).
   */
  data?(doc: DocView): Data;
  /**
   * A person typed `value` into the element with data-edit="id". Left out, it replaces the node's text. Returns what they should hear.
   * base: what was there when they began, or null if that isn't known.
   */
  edit?(edit: Edit, id: string, value: string, context: CommandContext & { base: string | null }): string[] | void;
  /**
   * What Enter begins, by the kind of element that a person types in: { h1: "p", p: "p", li: "li" }. What was behind the cursor goes along into
   * the new one, and Backspace in an empty one takes it out again. In anything else Enter ends typing. Not for a type with an edit of its own.
   */
  enter?: Record<string, string>;
}

/** Gives run the type of what its input lets through. */
export function command<const S extends Input & { type: "object" }>(command: Omit<Command, "input" | "run"> & { input: S; run(edit: Edit, input: FromInput<S>, context: CommandContext): string[] | void }): Command<FromInput<S>> {
  return command as unknown as Command<FromInput<S>>;
}

/** The same for a query. */
export function query<const S extends Input & { type: "object" }>(query: Omit<Query, "input" | "run"> & { input: S; run(doc: DocView, input: FromInput<S>): ReturnType<Query["run"]> }): Query<FromInput<S>> {
  return query as unknown as Query<FromInput<S>>;
}

/** Checks a contract and returns it. Throws, with the reason, when it couldn't be served. */
export function defineType(type: DocType): DocType {
  const problem = contractProblem(type);
  if (problem) throw new Error(`The document type "${type?.name}" can't be used: ${problem}.`);
  return type;
}

export const versionOf = (type: DocType): number => type.version ?? 1;
/** The tool that a command or a query is for agents. No other type and command can come to the same, because a type's name has no _. */
export const toolName = (type: DocType, command: string): string => `artifact_${type.name}_${command}`;

function contractProblem(type: DocType): string | null {
  if (!type || typeof type !== "object") return "it is not an object";
  if (!/^[a-z][a-z0-9]{0,19}$/.test(type.name)) return "its name must be lower case letters and digits, 20 at most, and start with a letter";
  for (const key of ["label", "about", "guide"] as const) if (typeof type[key] !== "string" || !type[key].trim()) return `it has no ${key}`;
  if (type.icon !== undefined && !/^[a-zA-Z0-9\s.,-]+$/.test(type.icon)) return "its icon is not the path of an SVG";
  if (type.preview !== undefined && !(Array.isArray(type.preview) && type.preview.length && type.preview.length <= 20 && type.preview.every((part) => ["heading", "text", "line", "panel", "ink"].includes(part?.as) && typeof part.d === "string" && part.d.length <= 2000 && /^[a-zA-Z0-9\s.,-]+$/.test(part.d)))) return "its preview is not a list of 1 to 20 parts, each with the path of an SVG as d, and heading, text, line, panel or ink as as";
  for (const key of ["title", "view"] as const) if (typeof type[key] !== "function") return `it has no ${key}`;
  if (!type.start === !type.build) return "it needs either start or build";
  if (type.starter !== undefined && (typeof type.starter?.fill !== "function" || ![type.starter.label, type.starter.about].every((text) => typeof text === "string" && text.trim()))) return "its starter needs a label, an about and a fill";
  if (/<\/style/i.test(type.css ?? "")) return "its css closes the style element";
  if (type.viewer !== undefined) {
    if (typeof type.viewer?.script !== "string" || !type.viewer.script.trim()) return "its viewer has no script, which is the text of one, not a function or an address";
    if (typeof type.viewer.data !== "function") return "its viewer has no data, which says what the script gets";
    if (type.viewer.compares !== undefined && typeof type.viewer.compares !== "boolean") return "its viewer has a compares that is neither true nor false";
    if (type.data) return "it has both data and a viewer. With data the documents bring scripts, and then the type's own can't be kept apart from them";
    if (type.compares !== undefined) return "it has both compares and a viewer. Then it is the viewer that says whether it can compare";
    if (type.presents) return "it has both presents and a viewer. What is presented are the parts of the view, and the viewer takes its place";
  }

  if (type.compares !== undefined && typeof type.compares !== "boolean") return "it has a compares that is neither true nor false";
  if (type.compares && type.data) return "it has both data and compares. Its documents draw themselves, so nobody else can mark what is different in them";

  const { root, elements, inline = {} } = type.schema ?? {};
  if (!elements || !Object.hasOwn(elements, root)) return "its schema doesn't have the element that it calls root";
  for (const [kind, { children, text }] of Object.entries(elements)) {
    if (!/^[a-z][a-z0-9-]*$/.test(kind)) return `<${kind}> is not a name for an element: lower case letters, digits and hyphens`;
    if (children && text) return `<${kind}> has both children and text`;
    if (Object.hasOwn(inline, kind)) return `<${kind}> is both a block and inline`;
    for (const child of children ?? []) if (!Object.hasOwn(elements, child)) return `<${kind}> may hold <${child}>, which the schema doesn't have`;
  }

  if (type.enter !== undefined) {
    if (type.edit || type.data) return `it has both enter and ${type.edit ? "edit" : "data"}, so Enter would go past it`;
    for (const kind of Object.entries(type.enter ?? {}).flat()) if (!Object.hasOwn(elements, kind) || elements[kind]!.text !== "inline") return `its enter names <${kind}>, which holds no running text`;
  }

  const version = versionOf(type);
  if (!Number.isInteger(version) || version < 1) return "its version must be a whole number from 1 on";
  for (let v = 2; v <= version; v++) if (typeof type.upgrades?.[v] !== "function") return `upgrades has no step to version ${v}`;
  for (const v of Object.keys(type.upgrades ?? {})) if (!(Number(v) >= 2 && Number(v) <= version)) return `upgrades has a step to version ${v}, but the version is ${version}`;

  if (type.read && !Object.keys(type.commands ?? {}).length) return "it has read, so it can't be changed as markup, and it has no commands either";
  for (const [what, all] of [["command", type.commands], ["query", type.queries]] as const) for (const [name, each] of Object.entries(all ?? {})) {
    if (!/^[a-z][a-z0-9_]{0,29}$/.test(name)) return `"${name}" is not a name for a ${what}: lower case letters, digits and _, 30 at most`;
    if (what === "query" && Object.hasOwn(type.commands ?? {}, name)) return `${name} is both a command and a query`;
    if (typeof each.run !== "function") return `the ${what} ${name} has no run`;
    if (typeof each.description !== "string" || !each.description.trim()) return `the ${what} ${name} has no description`;
    if (each.input?.type !== "object") return `the input of the ${what} ${name} must have the type "object"`;
    if (each.input.properties && Object.hasOwn(each.input.properties, "artifact")) return `the ${what} ${name} can't take "artifact": that is where the tool takes the document's name`;
    const wrong = inputProblem(each.input, `the input of the ${what} ${name}`);
    if (wrong) return wrong;
  }
  return null;
}
