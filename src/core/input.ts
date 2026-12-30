// What a command takes, written in JSON Schema: the form that model APIs and MCP take as it is, and plain data, so a
// type can be defined with any copy of any library, or with none.
//
// It is a part of JSON Schema. A keyword that isn't checked here is refused when the type is registered, so that nobody
// relies on a rule that nothing enforces.
import { EditError } from "./types";

type Name = "string" | "number" | "integer" | "boolean" | "null" | "array" | "object";
export interface Input {
  type?: Name | readonly Name[];
  description?: string;
  title?: string;
  enum?: readonly (string | number | boolean | null)[];
  /** Any one of these. */
  anyOf?: readonly Input[];
  properties?: Readonly<Record<string, Input>>;
  required?: readonly string[];
  /** Left out: a property that isn't listed is dropped. false: it is refused. An Input: any name may be used, and this is what it holds. */
  additionalProperties?: boolean | Input;
  items?: Input;
  minItems?: number; maxItems?: number;
  minLength?: number; maxLength?: number;
  pattern?: string;
  minimum?: number; maximum?: number;
}
const KEYWORDS = new Set(["type", "description", "title", "enum", "anyOf", "properties", "required", "additionalProperties", "items", "minItems", "maxItems", "minLength", "maxLength", "pattern", "minimum", "maximum"]);
const NAMES = new Set(["string", "number", "integer", "boolean", "null", "array", "object"]);

const count = (v: unknown) => Number.isInteger(v) && (v as number) >= 0, limit = (v: unknown) => typeof v === "number" && !Number.isNaN(v), texts = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
const map = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
const VALUES: Record<string, (v: unknown) => boolean> = {
  description: (v) => typeof v === "string", title: (v) => typeof v === "string", enum: (v) => Array.isArray(v) && v.length > 0 && v.every((x) => x === null || typeof x !== "object"), anyOf: (v) => Array.isArray(v) && v.length > 0,
  properties: map, required: texts, additionalProperties: (v) => typeof v === "boolean" || map(v), items: map, minItems: count, maxItems: count, minLength: count, maxLength: count, pattern: (v) => typeof v === "string", minimum: limit, maximum: limit,
};

/** The TypeScript type of what an Input lets through. */
export type FromInput<S> = S extends { anyOf: readonly (infer A)[] } ? FromInput<A>
  : S extends { enum: readonly (infer E)[] } ? E
  : S extends { type: readonly (infer T)[] } ? (T extends Name ? FromInput<Omit<S, "type"> & { type: T }> : never)
  : S extends { type: "string" } ? string
  : S extends { type: "number" | "integer" } ? number
  : S extends { type: "boolean" } ? boolean
  : S extends { type: "null" } ? null
  : S extends { type: "array" } ? (S extends { items: infer I } ? FromInput<I>[] : unknown[])
  : S extends { type: "object" } ? FromObject<S>
  : unknown;
type FromObject<S> = S extends { properties: infer P }
  ? { [K in keyof P as K extends Needed<S> ? K : never]: FromInput<P[K]> } & { [K in keyof P as K extends Needed<S> ? never : K]?: FromInput<P[K]> }
  : S extends { additionalProperties: infer V } ? (V extends Input ? Record<string, FromInput<V>> : Record<string, unknown>) : Record<string, unknown>;
type Needed<S> = S extends { required: readonly (infer R)[] } ? R : never;

/** Why this can't be used as an Input, or null when it can. */
export function inputProblem(schema: unknown, at = "input"): string | null {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return `${at} is not a JSON Schema object`;
  const s = schema as Input & Record<string, unknown>;
  for (const key of Object.keys(s)) if (!KEYWORDS.has(key)) return `${at} uses "${key}", which is not checked here (possible: ${[...KEYWORDS].join(", ")})`;
  for (const name of namesOf(s)) if (!NAMES.has(name)) return `${at} has the type "${name}", which JSON Schema doesn't have`;
  // Anything beside anyOf would have to hold as well. Nothing here checks that, so it goes into each of the choices.
  if (s.anyOf) { const beside = Object.keys(s).find((key) => !["anyOf", "title", "description"].includes(key)); if (beside) return `${at} has "${beside}" beside anyOf. Put it into each of the choices`; }
  for (const [key, fits] of Object.entries(VALUES)) if (s[key] !== undefined && !fits(s[key])) return `${at} has a value for "${key}" that JSON Schema doesn't allow`;
  if (s.pattern !== undefined) try { new RegExp(s.pattern, "u"); } catch { return `${at} has a pattern that is not a regular expression`; }
  for (const name of s.required ?? []) if (!s.properties || !Object.hasOwn(s.properties, name)) return `${at} requires "${name}", which is not among its properties`;
  const inner: [string, unknown][] = [...Object.entries(s.properties ?? {}).map(([k, v]) => [`${at}.${k}`, v] as [string, unknown]), ...(s.anyOf ?? []).map((v, i) => [`${at}.anyOf[${i}]`, v] as [string, unknown]),
    ...(s.items === undefined ? [] : [[`${at}[]`, s.items] as [string, unknown]]), ...(typeof s.additionalProperties === "object" ? [[`${at}.*`, s.additionalProperties] as [string, unknown]] : [])];
  for (const [where, each] of inner) { const problem = inputProblem(each, where); if (problem) return problem; }
  return null;
}

const namesOf = ({ type }: Input): readonly Name[] => (type === undefined ? [] : Array.isArray(type) ? type as readonly Name[] : [type as Name]);
const is: Record<Name, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string", number: (v) => typeof v === "number" && Number.isFinite(v), integer: (v) => Number.isInteger(v), boolean: (v) => typeof v === "boolean",
  null: (v) => v === null, array: Array.isArray, object: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
};

/** What came from outside, checked, and without what the schema doesn't name. Refuses it with a reason that a model can act on. */
export function readInput(schema: Input, value: unknown, at = "input"): unknown {
  const wrong = (why: string) => new EditError("bad_input", `${at} ${why}`);
  if (schema.anyOf) {
    const why: string[] = [];
    for (const each of schema.anyOf) try { return readInput(each, value, at); } catch (e) { if (!(e instanceof EditError)) throw e; why.push(e.message); }
    throw new EditError("bad_input", [...new Set(why)].slice(0, 3).join(", or "));
  }
  const names = namesOf(schema);
  if (names.length && !names.some((name) => is[name](value))) throw wrong(value === undefined ? "is missing" : `must be ${names.map((n) => (n === "null" ? n : `${/^[aio]/.test(n) ? "an" : "a"} ${n}`)).join(" or ")}`);
  if (schema.enum && !schema.enum.includes(value as string)) throw wrong(`must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`);
  if (typeof value === "string") {
    if (value.length < (schema.minLength ?? 0)) throw wrong(value === "" ? "must not be empty" : `must have at least ${schema.minLength} characters`);
    if (value.length > (schema.maxLength ?? Infinity)) throw wrong(`must have at most ${schema.maxLength} characters`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) throw wrong(`doesn't fit the pattern ${schema.pattern}`);
  } else if (typeof value === "number") {
    if (value < (schema.minimum ?? -Infinity)) throw wrong(`must be at least ${schema.minimum}`);
    if (value > (schema.maximum ?? Infinity)) throw wrong(`must be at most ${schema.maximum}`);
  } else if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0)) throw wrong(`must hold at least ${schema.minItems}`);
    if (value.length > (schema.maxItems ?? Infinity)) throw wrong(`must hold at most ${schema.maxItems}`);
    return schema.items ? value.map((each, i) => readInput(schema.items!, each, `${at}[${i}]`)) : value;
  } else if (is.object(value) && (schema.properties || schema.additionalProperties !== undefined)) {
    const { properties = {}, required = [], additionalProperties } = schema;
    const given = value as Record<string, unknown>;
    for (const name of required) if (!Object.hasOwn(given, name)) throw new EditError("bad_input", `${at}.${name} is missing`);
    const kept: [string, unknown][] = [];
    for (const [name, each] of Object.entries(given)) {
      if (each === undefined) continue;
      if (Object.hasOwn(properties, name)) kept.push([name, readInput(properties[name]!, each, `${at}.${name}`)]);
      else if (typeof additionalProperties === "object" && name !== "__proto__") kept.push([name, readInput(additionalProperties, each, `${at}.${name.slice(0, 40)}`)]);
      else if (additionalProperties === true) kept.push([name, each]);
      else if (additionalProperties !== undefined) throw wrong(`may not hold "${name.slice(0, 40)}"`);
    }
    return Object.fromEntries(kept);
  }
  return value;
}
