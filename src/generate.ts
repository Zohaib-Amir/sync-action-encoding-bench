// Simulated sync actions. Shapes come from the schema; every value is generated from src/config.ts.
import { config } from "./config.ts";
import type { FieldSpec, ModelSpec } from "./schema.ts";

export type ActionKind = "create" | "update" | "remove";
export type Entity = Record<string, unknown>;

/** Modelled on the delta-sync post: an ordered id, the model, the type of change, routing metadata and the data to apply. */
export interface SyncAction {
  id: number;
  modelName: string;
  modelId: string;
  action: ActionKind;
  /** Simulated stand-in for routing metadata (a team id); the post does not describe its contents. */
  routing: string;
  /** Webhook-style entity data: the full entity, or only the changed fields of an update. */
  data: Entity;
}

/** The same simulated change stream rendered two ways: updates carrying only changed fields, or the full entity. */
export type Batches = Record<"changed" | "full", SyncAction[]>;

const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;

export class Generator {
  private state: number;
  private words: string[] = [];
  private zipfCdf: Float64Array;
  private pools = new Map<string, string[]>();
  private entities = new Map<string, Map<string, Entity>>();
  private syncId = config.syncIdStart;
  private now = config.startTime;

  constructor(private readonly models: ModelSpec[], seed = config.seed) {
    this.state = seed >>> 0;
    const { size, zipf } = config.vocabulary;
    for (let i = 0; i < size; i++) this.words.push(Array.from({ length: this.int(2, 9) }, () => "abcdefghijklmnopqrstuvwxyz"[this.int(0, 25)]).join(""));
    this.zipfCdf = new Float64Array(size);
    for (let i = 0, sum = 0; i < size; i++) this.zipfCdf[i] = sum += 1 / (i + 1) ** zipf;
    for (const m of models) {
      this.pools.set(m.name, Array.from({ length: config.population[m.name] ?? 0 }, () => this.uuid()));
      this.entities.set(m.name, new Map());
    }
  }

  /** mulberry32 */
  private rng(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  private int(lo: number, hi: number): number { return lo + Math.floor(this.rng() * (hi - lo + 1)); }
  private pick<T>(items: readonly T[]): T { return items[Math.floor(this.rng() * items.length)]; }
  private weighted<T>(entries: [T, number][]): T {
    let u = this.rng() * entries.reduce((s, [, w]) => s + w, 0);
    for (const [v, w] of entries) if ((u -= w) < 0) return v;
    return entries[entries.length - 1][0];
  }
  private uuid(): string {
    const hex = Array.from({ length: 4 }, () => ((this.rng() * 2 ** 32) >>> 0).toString(16).padStart(8, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${"89ab"[this.int(0, 3)]}${hex.slice(17, 20)}-${hex.slice(20)}`;
  }
  private pool(key: string): string[] {
    let ids = this.pools.get(key);
    if (!ids) this.pools.set(key, (ids = Array.from({ length: config.idPools[key] ?? config.idPools.default }, () => this.uuid())));
    return ids;
  }
  /** Pseudo-words drawn by Zipf rank, cut to a log-normal length. */
  private text(field: string): string {
    const { median, sigma, max } = config.textLength[field] ?? config.textLength.default;
    const gauss = Math.sqrt(-2 * Math.log(1 - this.rng())) * Math.cos(2 * Math.PI * this.rng());
    const length = Math.min(max, Math.max(1, Math.round(median * Math.exp(sigma * gauss))));
    const cdf = this.zipfCdf, parts: string[] = [];
    for (let n = 0; n < length; ) {
      const u = this.rng() * cdf[cdf.length - 1];
      let lo = 0, hi = cdf.length - 1; // binary search: first rank whose cumulative weight reaches u
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cdf[mid] < u) lo = mid + 1;
        else hi = mid;
      }
      parts.push(this.words[lo]);
      n += this.words[lo].length + 1;
    }
    return parts.join(" ").slice(0, length);
  }

  private value(f: FieldSpec): unknown {
    if (f.nullable && this.rng() < config.nullRatio) return null;
    if (f.list) return Array.from({ length: this.int(0, config.maxListLength) }, () => this.scalar(f));
    return this.scalar(f);
  }
  private scalar(f: FieldSpec): unknown {
    switch (f.kind) {
      case "string": return f.ref || /Ids?$/.test(f.name) ? this.pick(this.pool(f.ref ?? f.name)) : this.text(f.name);
      case "int": return this.int(0, config.intMax);
      case "bool": return this.rng() < 0.5;
      case "enum": return this.pick(f.enumValues!);
      case "datetime": return iso(config.startTime + this.int(-60 * DAY, 60 * DAY));
      case "date": return iso(config.startTime + this.int(-30, 90) * DAY).slice(0, 10);
      case "json": // invented shape: only the JSONObject type comes from the schema
        return this.rng() < config.emptyJsonRatio ? {} : { [this.pick(this.words)]: [this.pick(this.pool("User"))] };
      case "float": {
        const [lo, hi, decimals] = config.floats[f.name] ?? config.floats.default;
        return Math.round((lo + this.rng() * (hi - lo)) * 10 ** decimals) / 10 ** decimals || 0; // `|| 0` drops -0
      }
    }
  }
  private entity(model: ModelSpec, id: string): Entity {
    const e: Entity = {};
    for (const f of model.fields) e[f.name] = f.name === "id" ? id : this.value(f);
    return e;
  }

  batch(size: number, modelMix = config.modelMix, actionMix = config.actionMix): Batches {
    const out: Batches = { changed: [], full: [] };
    const models = Object.entries(modelMix).map(([name, w]): [ModelSpec, number] => [this.models.find((m) => m.name === name)!, w]);
    for (let i = 0; i < size; i++) {
      const model = this.weighted(models), ids = this.pool(model.name), store = this.entities.get(model.name)!;
      const action = ids.length === 0 ? "create" : (this.weighted(Object.entries(actionMix)) as ActionKind);
      this.syncId += this.int(...config.syncIdGap);
      this.now += this.int(0, 2_000);
      const at = this.int(0, ids.length - 1), modelId = action === "create" ? this.uuid() : ids[at];
      const head = { id: this.syncId, modelName: model.name, modelId, action, routing: this.pick(this.pool("Team")) };
      let changed: Entity, full: Entity;
      if (action === "create") {
        changed = full = { ...this.entity(model, modelId), createdAt: iso(this.now), updatedAt: iso(this.now) };
        ids.push(modelId);
        store.set(modelId, full);
      } else if (action === "remove") {
        changed = full = { id: modelId };
        ids[at] = ids[ids.length - 1];
        ids.pop();
        store.delete(modelId);
      } else {
        const editable = model.fields.filter((f) => !["id", "createdAt", "updatedAt"].includes(f.name));
        const n = this.weighted(config.fieldsChangedPerUpdate);
        changed = {};
        while (Object.keys(changed).length < n) {
          const f = this.pick(editable);
          changed[f.name] = this.value(f);
        }
        changed.updatedAt = iso(this.now);
        full = { ...(store.get(modelId) ?? this.entity(model, modelId)), ...changed };
        store.set(modelId, full);
      }
      out.changed.push({ ...head, data: changed });
      out.full.push({ ...head, data: full });
    }
    return out;
  }
}
