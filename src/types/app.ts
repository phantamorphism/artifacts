// A document that behaves like an application: markup, styles and scripts, plus collections of records.
//
// The code and the data are separate nodes. Records change only through commands, whether an agent, a person or
// the app's own script asks for it, so everyone looking at the app sees the same data. The script gets the data
// handed to it and asks for changes; it never owns any state that others should see.
import { command, defineType, EditError, escapeAttr, only, required } from "../contract";
import type { Data, Edit, FromInput, Input, Node } from "../contract";
import { GUIDES } from "../web.gen";
import { COLLECTION, MARKUP, SCRIPT, STYLE } from "./app-start";

const NAME = /^[a-zA-Z]\w{0,39}$/;
const FIELDS = /^\s*[a-zA-Z]\w{0,39}:(text|number|yesno)(\s+[a-zA-Z]\w{0,39}:(text|number|yesno))*\s*$/;
const MAX_VALUE = 20_000;
type Scalar = string | number | boolean;

const input = {
  type: "object",
  properties: {
    put: { type: "array", items: { type: "object", required: ["collection", "fields"], properties: {
      collection: { type: "string" }, id: { type: "string", description: "Id of a record to change. Leave out to add one" },
      fields: { type: "object", additionalProperties: { type: ["string", "number", "boolean", "null"] }, description: "Only the fields to set. null clears one" },
    } } },
    add: { type: "array", description: "Add to a number, such as a vote count. Safe when others do the same", items: { type: "object", required: ["id", "field", "by"], properties: { id: { type: "string" }, field: { type: "string" }, by: { type: "number" } } } },
    remove: { type: "array", items: { type: "string" }, description: "Ids of records to delete" },
  },
} as const satisfies Input;

export const app = defineType({
  name: "app",
  label: "App",
  about: "An HTML page with its own script and shared data: a board, a poll, a tracker, a calculator, a dashboard.",
  guide: GUIDES["artifact-app"]!,
  icon: "M5.7 2.85h2.1a2.85 2.85 0 0 1 2.85 2.85v2.1a2.85 2.85 0 0 1-2.85 2.85h-4.95v-4.95a2.85 2.85 0 0 1 2.85-2.85zM16.2 2.85h2.1a2.85 2.85 0 0 1 2.85 2.85v2.1a2.85 2.85 0 0 1-2.85 2.85h-4.95v-4.95a2.85 2.85 0 0 1 2.85-2.85zM5.7 13.35h2.1a2.85 2.85 0 0 1 2.85 2.85v2.1a2.85 2.85 0 0 1-2.85 2.85h-4.95v-4.95a2.85 2.85 0 0 1 2.85-2.85zM16.2 13.35h2.1a2.85 2.85 0 0 1 2.85 2.85v2.1a2.85 2.85 0 0 1-2.85 2.85h-4.95v-4.95a2.85 2.85 0 0 1 2.85-2.85z",
  preview: [
    { as: "heading", d: "M16 18h40" },
    { as: "ink", d: "M122 11h20a7 7 0 0 1 0 14h-20a7 7 0 0 1 0-14z" },
    { as: "panel", d: "M12 34h84v56h-84zM104 34h44v24h-44zM104 66h44v24h-44z" },
    { as: "ink", d: "M24 66h10v16h-10zM42 56h10v26h-10zM60 62h10v20h-10zM78 46h10v36h-10z" },
    { as: "heading", d: "M114 46h14" },
    { as: "text", d: "M114 78h24" },
  ],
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
  starter: {
    label: "Start with a list", about: "a list that everybody can add to and tick off",
    fill(edit) {
      const put = (kind: string, props: Record<string, string>) => edit.insert(edit.last(edit.doc.root), kind, props);
      put("collection", COLLECTION); put("style", { "#text": STYLE }); put("markup", { "#text": MARKUP }); put("script", { "#text": SCRIPT });
    },
  },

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

  commands: {
    data: command({
      description: `Change the records of an app document: add, change or remove them, all as one change. Everyone who has the app open sees it at once, without a reload. Records live in collections, whose names and fields you see with artifact_read. To change the app's code or its collections, use artifact_edit.`,
      input,
      inView: true, // the document's own script asks for this, in the name of whoever uses the app
      run: (edit, input) => changeData(edit, input),
    }),
  },

  /** A record by the first words in it, in the order of its fields. */
  named(doc, id) {
    const { kind, parent, props } = doc.nodes.get(id)!;
    if (kind === "collection") return `the collection ${props.name}`;
    if (kind !== "record") return undefined;
    const words = [...fieldsOf(doc.nodes.get(parent!)!)].filter(([, { type }]) => type === "text").map(([key]) => props[key]?.trim()).find(Boolean);
    return words ? `“${words}”` : undefined;
  },

  view(doc) {
    const parts = (kind: string) => doc.nodes.get(doc.root)!.children.map((id) => doc.nodes.get(id)!).filter((n) => n.kind === kind).map((n) => n.props["#text"] ?? "");
    return [...parts("style").map((s) => `<style>\n${s}\n</style>`), ...parts("markup"), ...parts("script").map((s) => `<script>\n${s}\n</script>`)].join("\n");
  },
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
});

/** Field names as written, looked up in lower case, because attribute names have no case. */
const fieldsOf = (collection: Node) => new Map((collection.props.fields ?? "").trim().split(/\s+/).map((f) => {
  const [name, type] = f.split(":") as [string, string];
  return [name.toLowerCase(), { name, type }] as const;
}));

function changeData(edit: Edit, change: FromInput<typeof input>): string[] {
  const record = (id: string) => {
    const node = edit.node(id);
    if (node?.kind !== "record") throw new EditError("no_such_node", `there is no record ${id}`);
    return node;
  };
  const added: string[] = [];
  for (const { collection, id, fields } of change.put ?? []) {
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
  for (const { id, field, by } of change.add ?? []) {
    const name = field.toLowerCase();
    if (fieldsOf(edit.node(record(id).parent!)!).get(name)?.type !== "number") throw new EditError("schema", `"${field}" is not a number field`);
    edit.add(id, name, by);
  }
  for (const id of change.remove ?? []) { record(id); edit.remove(id); }
  return added.length ? [`New records: ${added.join(", ")}.`] : [];
}
