/**
 * Generator and benchmark parameters.
 *
 * ALL DATA IN THIS PROJECT IS SIMULATED. Field names and GraphQL types come from the pinned
 * schema.graphql (see src/schema.ts). Every value (ids, text, dates, numbers, the action mix and
 * batch sizes) is invented by src/generate.ts from the numbers below. None of it is measured from,
 * or claims to describe, Linear's production data or wire format.
 */

type Range = { median: number; sigma: number; max: number };
type Mix = Record<string, number>;

/**
 * One encoded message holding `actions` sync actions. Timing: `warmup` untimed samples, then `samples` timed
 * samples (the median is reported), each making `inner` calls so that sub-microsecond work is measurable.
 */
export type Scenario = { name: string; actions: number; modelMix?: Mix; actionMix?: Mix; warmup: number; samples: number; inner: number };

export const config = {
  seed: 20261215,
  models: ["Issue", "Comment"],

  scenarios: [
    { name: "live (1 update)", actions: 1, modelMix: { Issue: 1 }, actionMix: { update: 1 }, warmup: 10, samples: 31, inner: 200 },
    { name: "catch-up 1k", actions: 1_000, warmup: 5, samples: 21, inner: 1 },
    // No warm-up: the 1k scenario has already run the same code paths, and each run takes seconds.
    { name: "catch-up 100k", actions: 100_000, warmup: 0, samples: 3, inner: 1 },
  ] as Scenario[],

  /** Which model and which change type each simulated action gets (webhook action names). */
  modelMix: { Issue: 0.6, Comment: 0.4 } as Mix,
  actionMix: { create: 0.15, update: 0.8, remove: 0.05 } as Mix,
  /** Entities that exist before a batch starts; updates and removes pick from these. */
  population: { Issue: 5_000, Comment: 10_000 } as Record<string, number>,

  /** Fields changed per update, as [count, weight]. The changed-fields variant sends only these plus updatedAt. */
  fieldsChangedPerUpdate: [[1, 0.55], [2, 0.25], [3, 0.12], [5, 0.08]] as [number, number][],
  /** Probability that a nullable field is null. */
  nullRatio: 0.4,

  /** Text length in characters: log-normal around `median`, clipped to [1, max]. Unlisted string fields use `default`. */
  textLength: {
    description: { median: 240, sigma: 1.2, max: 8_000 },
    body: { median: 120, sigma: 1.0, max: 4_000 },
    title: { median: 40, sigma: 0.4, max: 200 },
    default: { median: 14, sigma: 0.5, max: 80 },
  } as Record<string, Range>,
  /** Text is pseudo-words from a fixed random vocabulary, drawn with a Zipf distribution. */
  vocabulary: { size: 5_000, zipf: 1.1 },

  /** Distinct ids per referenced type (or per `...Ids` list field). References to Issue/Comment use `population`. */
  idPools: { Team: 8, User: 200, WorkflowState: 48, Project: 60, Cycle: 40, labelIds: 80, default: 500 } as Record<string, number>,
  maxListLength: 4,
  /** Float fields as [min, max, decimals]; unlisted Float fields use `default`. */
  floats: { number: [1, 5_000, 0], priority: [0, 4, 0], estimate: [0, 8, 0], default: [-10_000, 10_000, 2] } as Record<string, [number, number, number]>,
  intMax: 50,
  /** Share of JSONObject values (reactionData) that are `{}`. The others get a small invented object. */
  emptyJsonRatio: 0.8,

  startTime: Date.parse("2026-11-01T00:00:00.000Z"),
  /** Simulated sync ids start here and grow by a random gap in [min, max]. */
  syncIdStart: 1_000_000_000,
  syncIdGap: [1, 20] as [number, number],

  compression: { gzipLevel: 6, brotliQuality: 5 },
};
