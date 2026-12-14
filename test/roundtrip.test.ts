// Round-trip equality for every codec on every model, using the same generator and codecs as `pnpm bench`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonCodec, msgpackCodec, SchemaCodec, type Codec } from "../src/codecs.ts";
import { config } from "../src/config.ts";
import { Generator } from "../src/generate.ts";
import { loadModels } from "../src/schema.ts";

const models = loadModels();
const batches = new Generator(models).batch(3_000);
const live = new Generator(models).batch(1, { Issue: 1 }, { update: 1 });
const codecs: Record<string, () => Codec> = { json: jsonCodec, msgpack: msgpackCodec, schema: () => new SchemaCodec(models) };

test("field lists are read from schema.graphql", () => {
  const issue = new Map(models.find((m) => m.name === "Issue")!.fields.map((f) => [f.name, f]));
  assert.equal(issue.get("labelIds")?.gqlType, "[String!]!");
  assert.equal(issue.get("dueDate")?.gqlType, "TimelessDate");
  assert.equal(issue.get("reactionData")?.gqlType, "JSONObject!");
  assert.equal(issue.get("teamId")?.ref, "Team"); // derived from `team: Team!`
  assert.ok(!issue.has("comments")); // connection field with arguments
  assert.ok(!issue.has("boardOrder")); // deprecated
});

test("config only names fields that exist in the schema", () => {
  const names = new Set(models.flatMap((m) => m.fields.map((f) => f.name)));
  for (const key of [...Object.keys(config.textLength), ...Object.keys(config.floats)]) {
    if (key !== "default") assert.ok(names.has(key), key);
  }
});

test("the sample covers nulls, DateTime, TimelessDate, labelIds and reactionData", () => {
  const values = (field: string) => batches.full.flatMap((a) => (field in a.data ? [a.data[field]] : []));
  for (const field of ["dueDate", "completedAt", "assigneeId"]) {
    assert.ok(values(field).includes(null), `${field} has nulls`);
    assert.ok(values(field).some((v) => v !== null), `${field} has values`);
  }
  assert.ok(values("dueDate").some((v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v))));
  assert.ok(values("createdAt").every((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(String(v))));
  assert.ok(values("labelIds").some((v) => Array.isArray(v) && v.length > 0));
  assert.ok(values("reactionData").some((v) => Object.keys(v as object).length > 0));
});

for (const [name, make] of Object.entries(codecs)) {
  for (const variant of ["changed", "full"] as const) {
    for (const model of config.models) {
      test(`${name}: ${model} actions round-trip (${variant})`, () => {
        const actions = batches[variant].filter((a) => a.modelName === model);
        assert.ok(actions.length > 500);
        // A reused encoder and a fresh decoder: every message has to stand on its own.
        const encoder = make();
        encoder.encode(actions);
        assert.deepStrictEqual(make().decode(encoder.encode(actions)), actions);
      });
    }
    test(`${name}: single live update round-trips (${variant})`, () => {
      assert.deepStrictEqual(make().decode(make().encode(live[variant])), live[variant]);
    });
  }
}

test("schema codec refuses a DateTime it cannot reproduce exactly", () => {
  const action = { ...live.changed[0], data: { updatedAt: "2026-11-01T00:00:00Z" } };
  assert.throws(() => new SchemaCodec(models).encode([action]), /toISOString/);
});
