// Reads Issue and Comment field lists from the pinned linear/linear schema.graphql with graphql-js.
import { existsSync, readFileSync } from "node:fs";
import { buildSchema, getNamedType, isEnumType, isListType, isNonNullType, isObjectType, isScalarType, type GraphQLSchema } from "graphql";
import { config } from "./config.ts";

export interface FieldSpec {
  name: string;
  kind: "string" | "int" | "float" | "bool" | "datetime" | "date" | "json" | "enum";
  nullable: boolean;
  list: boolean;
  gqlType: string;
  enumValues?: string[];
  /** Referenced type for id fields derived from a relation (assigneeId -> User). */
  ref?: string;
}

/** `fields` is sorted by name; a field's position is its index in the schema codec. */
export type ModelSpec = { name: string; fields: FieldSpec[] };

export const pin = JSON.parse(readFileSync(new URL("../schema/pin.json", import.meta.url), "utf8"));

const SCALARS: Record<string, FieldSpec["kind"]> = {
  ID: "string", String: "string", Int: "int", Float: "float", Boolean: "bool",
  DateTime: "datetime", TimelessDate: "date", JSONObject: "json", JSON: "json",
};

/** `extraSdl` is appended to the pinned schema; the drift test uses it to simulate a newer schema. */
export function loadModels(extraSdl = ""): ModelSpec[] {
  const file = new URL("../schema/schema.graphql", import.meta.url);
  if (!existsSync(file)) throw new Error("schema/schema.graphql is missing. Run `pnpm install`, which fetches the pinned copy.");
  const schema = buildSchema(readFileSync(file, "utf8") + extraSdl);
  return config.models.map((m) => modelSpec(schema, m));
}

/**
 * The fields of a model's entity as a webhook `data` object carries them ("the format of the payload
 * body reflects that of the corresponding GraphQL entity"): scalar and enum fields that take no
 * arguments, plus `<name>Id` for each single relation to a Node type (`assignee: User` -> `assigneeId`),
 * unless the schema already has that id field. Connections, other object fields and deprecated fields are skipped.
 */
function modelSpec(schema: GraphQLSchema, name: string): ModelSpec {
  const type = schema.getType(name);
  if (!isObjectType(type)) throw new Error(`${name} is not an object type in schema.graphql`);
  const all = type.getFields();
  const fields: FieldSpec[] = [];
  const refs = new Map<string, string>();
  for (const f of Object.values(all)) {
    if (f.args.length > 0 || f.deprecationReason) continue;
    const nullable = !isNonNullType(f.type);
    const list = isListType(isNonNullType(f.type) ? f.type.ofType : f.type);
    const named = getNamedType(f.type);
    const base = { name: f.name, nullable, list, gqlType: String(f.type) };
    if (isScalarType(named)) fields.push({ ...base, kind: SCALARS[named.name] ?? "json" });
    else if (isEnumType(named)) fields.push({ ...base, kind: "enum", enumValues: named.getValues().map((v) => v.name) });
    else if (!list && isObjectType(named) && named.getInterfaces().some((i) => i.name === "Node")) {
      refs.set(`${f.name}Id`, named.name);
      if (!(`${f.name}Id` in all)) fields.push({ name: `${f.name}Id`, kind: "string", nullable, list: false, gqlType: nullable ? "ID" : "ID!" });
    }
  }
  for (const f of fields) f.ref = f.name === "id" ? name : refs.get(f.name);
  fields.sort((a, b) => (a.name < b.name ? -1 : 1));
  return { name, fields };
}

/** FNV-1a over every field name, GraphQL type and enum value list, so any field or enum change alters it. */
export function schemaHash(models: ModelSpec[]): number {
  const text = models
    .map((m) => `${m.name}{${m.fields.map((f) => `${f.name}:${f.gqlType}${f.enumValues ? `(${f.enumValues.join("|")})` : ""}`).join(",")}}`)
    .join(";");
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
