// A document that behaves like an application: markup, styles and scripts, plus collections of records.
//
// The code and the data are separate nodes. Records change only through commands, whether an agent, a person or
// the app's own script asks for it, so everyone looking at the app sees the same data. The script gets the data
// handed to it and asks for changes; it never owns any state that others should see.
import { z } from "zod";
import { only, required } from "../core/schema";
import type { Edit } from "../core/ops";
import { escapeAttr } from "../core/text";
import { EditError } from "../core/types";
import type { Doc, Node } from "../core/types";
import type { Data, DocType } from "./type";

const NAME = /^[a-zA-Z]\w{0,39}$/;
const FIELDS = /^\s*[a-zA-Z]\w{0,39}:(text|number|yesno)(\s+[a-zA-Z]\w{0,39}:(text|number|yesno))*\s*$/;
const MAX_VALUE = 20_000;
type Scalar = string | number | boolean;

export interface DataChange {
  put?: { collection: string; id?: string; fields: Record<string, Scalar | null> }[];
  add?: { id: string; field: string; by: number }[];
  remove?: string[];
}

const scalar = z.union([z.string(), z.number(), z.boolean()]);
export const dataInput = {
  put: z.array(z.object({
    collection: z.string(), id: z.string().optional().describe("Id of a record to change. Leave out to add one"),
    fields: z.record(z.string(), scalar.nullable()).describe("Only the fields to set. null clears one"),
  })).optional(),
  add: z.array(z.object({ id: z.string(), field: z.string(), by: z.number() })).optional().describe("Add to a number, such as a vote count. Safe when others do the same"),
  remove: z.array(z.string()).optional().describe("Ids of records to delete"),
};

export const app: DocType = {
  name: "app",
  about: "An HTML page with its own script and shared data: a board, a poll, a tracker, a calculator, a dashboard.",
  schema: {
    root: "app",
    elements: {
      app: { children: ["collection", "markup", "style", "script"], attribute: only({ title: null }) },
      collection: { children: ["record"], attribute: only({ name: NAME, fields: FIELDS }) },
      record: { attribute: (name) => (NAME.test(name) ? null : `"${name}" can't be the name of a field`) },
      markup: { text: "raw" }, style: { text: "raw" }, script: { text: "raw" },
    },
  },
  title: (doc) => doc.nodes.get(doc.root)?.props.title ?? "",
  start: (title) => `<app title="${escapeAttr(title)}"></app>`,

  check(doc) {
    const names = new Set<string>();
    for (const node of doc.nodes.values()) {
      if (node.kind === "collection") {
        required(node, "name", "fields");
        if (names.has(node.props.name!)) return `two collections are called "${node.props.name}"`;
        names.add(node.props.name!);
        if (fieldsOf(node).has("id")) return `every record already has an id, so "${node.props.name}" can't have a field called id`;
      }
      if (node.kind === "record") {
        const fields = fieldsOf(doc.nodes.get(node.parent!)!);
        for (const [name, value] of Object.entries(node.props)) {
          const kind = fields.get(name.toLowerCase());
          const problem = !kind ? `there is no field "${name}" in "${doc.nodes.get(node.parent!)!.props.name}" (fields: ${doc.nodes.get(node.parent!)!.props.fields})`
            : kind.type === "number" && !Number.isFinite(Number(value || "x")) ? `"${name}" must be a number`
            : kind.type === "yesno" && !/^(true|false)$/.test(value) ? `"${name}" must be true or false`
            : value.length > MAX_VALUE ? `"${name}" is longer than ${MAX_VALUE} characters` : null;
          if (problem) return `record ${node.id}: ${problem}`;
        }
      }
    }
    return null;
  },

  tool: {
    name: "artifact_app_data",
    description: `Change the records of an app document: add, change or remove them, all as one change. Everyone who has the app open sees it at once, without a reload. Records live in collections, whose names and fields you see with artifact_read. To change the app's code or its collections, use artifact_edit.`,
    input: dataInput,
    run: (edit, input) => changeData(edit, input),
  },

  view(doc) {
    const parts = (kind: string) => doc.nodes.get(doc.root)!.children.map((id) => doc.nodes.get(id)!).filter((n) => n.kind === kind).map((n) => n.props["#text"] ?? "");
    return [...parts("style").map((s) => `<style>\n${s}\n</style>`), ...parts("markup"), ...parts("script").map((s) => `<script>\n${s}\n</script>`)].join("\n");
  },
  css: "",

  data(doc) {
    const data: Data = {};
    for (const node of doc.nodes.values()) {
      if (node.kind !== "collection") continue;
      const fields = fieldsOf(node);
      data[node.props.name!] = node.children.map((id) => {
        const { props } = doc.nodes.get(id)!;
        const record: Record<string, Scalar | null> = { id };
        for (const [key, { name, type }] of fields) {
          const value = props[key];
          record[name] = value === undefined ? null : type === "number" ? Number(value) : type === "yesno" ? value === "true" : value;
        }
        return record;
      });
    }
    return data;
  },
};

/** Field names as written, looked up in lower case, because attribute names have no case. */
const fieldsOf = (collection: Node) => new Map((collection.props.fields ?? "").trim().split(/\s+/).map((f) => {
  const [name, type] = f.split(":") as [string, string];
  return [name.toLowerCase(), { name, type }] as const;
}));

export function changeData(edit: Edit, input: DataChange): string[] {
  const record = (id: string) => {
    const node = edit.node(id);
    if (node?.kind !== "record") throw new EditError("no_such_node", `there is no record ${id}`);
    return node;
  };
  const added: string[] = [];
  for (const { collection, id, fields } of input.put ?? []) {
    const home = [...edit.doc.nodes.values()].find((n) => n.kind === "collection" && n.props.name === collection);
    if (!home) throw new EditError("no_such_node", `there is no collection "${collection}"`);
    const known = fieldsOf(home);
    for (const name of Object.keys(fields)) if (!known.has(name.toLowerCase())) throw new EditError("schema", `there is no field "${name}" in "${collection}" (fields: ${home.props.fields})`);
    const values = Object.entries(fields).map(([name, value]) => [name.toLowerCase(), value === null ? null : String(value)] as const);
    if (id === undefined) {
      added.push(edit.insert(edit.last(home.id), "record", Object.fromEntries(values.filter(([, v]) => v !== null)) as Record<string, string>));
    } else {
      if (record(id).parent !== home.id) throw new EditError("no_such_node", `${id} is not in "${collection}"`);
      for (const [name, value] of values) edit.set(id, name, value);
    }
  }
  for (const { id, field, by } of input.add ?? []) {
    const name = field.toLowerCase();
    if (fieldsOf(edit.node(record(id).parent!)!).get(name)?.type !== "number") throw new EditError("schema", `"${field}" is not a number field`);
    if (!edit.ops.some((op) => op.id === id)) edit.unchecked.add(id);
    edit.set(id, name, String(Number(record(id).props[name] ?? 0) + by));
  }
  for (const id of input.remove ?? []) { record(id); edit.remove(id); }
  return added.length ? [`New records: ${added.join(", ")}.`] : [];
}
