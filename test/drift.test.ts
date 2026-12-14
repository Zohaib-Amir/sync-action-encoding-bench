// Schema drift: a server on a newer schema (one extra Issue field) sending to a client built from the pinned schema.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SchemaCodec } from "../src/codecs.ts";
import { Generator } from "../src/generate.ts";
import { loadModels } from "../src/schema.ts";

// Hypothetical field, not in Linear's schema. It sorts between `documentContentId` and `dueDate`,
// so every Issue field index after it shifts by one in the newer schema.
const NEW_FIELD = "driftTestField";
const older = loadModels();
const newer = loadModels(`\nextend type Issue { ${NEW_FIELD}: String }\n`);
const { full } = new Generator(newer).batch(1_000);
const knownToOlder = full.map((a) => {
  const { [NEW_FIELD]: _dropped, ...data } = a.data;
  return { ...a, data };
});

test("the newer schema adds the field, shifts indexes and changes the hash", () => {
  const dueDateIndex = (models: typeof older) => models.find((m) => m.name === "Issue")!.fields.findIndex((f) => f.name === "dueDate");
  assert.ok(full.some((a) => typeof a.data[NEW_FIELD] === "string"));
  assert.equal(dueDateIndex(newer), dueDateIndex(older) + 1);
  assert.notEqual(new SchemaCodec(newer).hash, new SchemaCodec(older).hash);
});

test("newer encoder falls back to JSON for an older peer, and the older decoder keeps every known field", () => {
  const client = new SchemaCodec(older);
  const server = new SchemaCodec(newer, client.hash);
  const frame = server.encode(full);
  assert.equal(frame[0], 2); // JSON fallback frame
  assert.deepStrictEqual(client.decode(frame), knownToOlder);
});

test("older decoder rejects a compact frame from the newer schema instead of misreading shifted indexes", () => {
  assert.throws(() => new SchemaCodec(older).decode(new SchemaCodec(newer).encode(full)), /schema hash/);
});

test("peers on the same schema get the compact frame", () => {
  const client = new SchemaCodec(older);
  const frame = new SchemaCodec(older, client.hash).encode(knownToOlder);
  assert.equal(frame[0], 1);
  assert.deepStrictEqual(client.decode(frame), knownToOlder);
});
