// The three encodings under test. gzip and brotli are applied on top of each one in src/bench.ts.
import { Packr } from "msgpackr";
import type { ActionKind, Entity, SyncAction } from "./generate.ts";
import { schemaHash, type FieldSpec, type ModelSpec } from "./schema.ts";

export type Codec = { name: string; encode(actions: SyncAction[]): Uint8Array; decode(bytes: Uint8Array): SyncAction[] };

const utf8 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("utf8");

export const jsonCodec = (): Codec => ({ name: "json", encode: (a) => Buffer.from(JSON.stringify(a)), decode: (b) => JSON.parse(utf8(b)) });

/** msgpackr with its record extension: each distinct key list is written once per message and then referenced. */
export const msgpackCodec = (): Codec => {
  const packr = new Packr({ useRecords: true });
  return { name: "msgpack", encode: (actions) => packr.pack(actions), decode: (bytes) => packr.unpack(bytes) };
};

const ACTIONS: ActionKind[] = ["create", "update", "remove"];
const COMPACT = 1;
const JSON_FALLBACK = 2;
const DAY = 86_400_000;

/**
 * Schema-derived codec. Frame: [format u8][schema hash u32][body].
 *
 * Compact body: a per-batch string table (each distinct string once, as UTF-16 lengths plus one UTF-8
 * blob), then each action as varints, its data as (field index * 2 + isNull) followed by a value typed
 * from the schema. Field indexes are positions in the sorted field list, so they shift when the schema
 * changes. Drift policy: when the peer's schema hash differs, encode() falls back to a JSON body and
 * decode() keeps only the fields its own schema knows. A compact frame with a foreign hash is rejected.
 */
export class SchemaCodec implements Codec {
  readonly name = "schema";
  readonly hash: number;
  private readonly modelIndex: Map<string, number>;
  private readonly fieldIndex: Map<string, number>[];

  constructor(private readonly models: ModelSpec[], private readonly peerHash?: number) {
    this.hash = schemaHash(models);
    this.modelIndex = new Map(models.map((m, i) => [m.name, i]));
    this.fieldIndex = models.map((m) => new Map(m.fields.map((f, i) => [f.name, i])));
  }

  encode(actions: SyncAction[]): Uint8Array {
    const head = new Writer();
    if (this.peerHash !== undefined && this.peerHash !== this.hash) {
      head.byte(JSON_FALLBACK);
      head.u32(this.hash);
      return Buffer.concat([head.bytes(), Buffer.from(JSON.stringify(actions))]);
    }
    const body = new Writer();
    const strings = new Map<string, number>(); // string -> index in the per-batch table
    const str = (s: string) => body.uint(strings.get(s) ?? strings.set(s, strings.size).size - 1);
    body.uint(actions.length);
    let prevId = 0;
    for (const a of actions) {
      const m = this.modelIndex.get(a.modelName);
      if (m === undefined || a.id < prevId) throw new Error(`cannot encode sync action ${a.id} (${a.modelName})`);
      body.uint(a.id - prevId); // ordered ids, so store the gap
      body.uint(m);
      body.uint(ACTIONS.indexOf(a.action));
      str(a.modelId);
      str(a.routing);
      prevId = a.id;
      const keys = Object.keys(a.data);
      body.uint(keys.length);
      for (const k of keys) {
        const i = this.fieldIndex[m].get(k), v = a.data[k];
        if (i === undefined) throw new Error(`${a.modelName}.${k} is not in this schema`);
        body.uint(i * 2 + (v === null ? 1 : 0));
        if (v === null) continue;
        const f = this.models[m].fields[i];
        if (!f.list) writeValue(body, f, v, str);
        else {
          body.uint((v as unknown[]).length);
          for (const x of v as unknown[]) writeValue(body, f, x, str);
        }
      }
    }
    const table = [...strings.keys()];
    const blob = Buffer.from(table.join(""));
    head.byte(COMPACT);
    head.u32(this.hash);
    head.uint(table.length);
    for (const s of table) head.uint(s.length);
    head.uint(blob.length);
    return Buffer.concat([head.bytes(), blob, body.bytes()]);
  }

  decode(bytes: Uint8Array): SyncAction[] {
    const r = new Reader(bytes);
    const format = r.byte(), hash = r.u32();
    if (format === JSON_FALLBACK) return (JSON.parse(utf8(bytes.subarray(r.pos))) as SyncAction[]).map((a) => this.knownFields(a));
    if (format !== COMPACT || hash !== this.hash) {
      throw new Error(`frame schema hash ${hash.toString(16)} != local ${this.hash.toString(16)}; the sender should fall back to JSON`);
    }
    const lengths = Array.from({ length: r.uint() }, () => r.uint());
    const blob = r.utf8(r.uint());
    const strings = new Array<string>(lengths.length);
    for (let i = 0, off = 0; i < lengths.length; off += lengths[i++]) strings[i] = blob.slice(off, off + lengths[i]);
    const str = () => strings[r.uint()];

    const actions = new Array<SyncAction>(r.uint());
    let id = 0;
    for (let n = 0; n < actions.length; n++) {
      id += r.uint();
      const model = this.models[r.uint()], action = ACTIONS[r.uint()], modelId = str(), routing = str();
      const data: Entity = {};
      for (let k = r.uint(); k > 0; k--) {
        const key = r.uint(), f = model.fields[key >> 1];
        if (key & 1) data[f.name] = null;
        else if (!f.list) data[f.name] = readValue(r, f, str);
        else data[f.name] = Array.from({ length: r.uint() }, () => readValue(r, f, str));
      }
      actions[n] = { id, modelName: model.name, modelId, action, routing, data };
    }
    return actions;
  }

  private knownFields(a: SyncAction): SyncAction {
    const known = this.fieldIndex[this.modelIndex.get(a.modelName) ?? -1];
    return known ? { ...a, data: Object.fromEntries(Object.entries(a.data).filter(([k]) => known.has(k))) } : a;
  }
}

function writeValue(w: Writer, f: FieldSpec, v: unknown, str: (s: string) => void): void {
  switch (f.kind) {
    case "string": return str(v as string);
    case "json": return str(JSON.stringify(v));
    case "int": return w.zigzag(v as number);
    case "bool": return w.byte(v ? 1 : 0);
    case "enum": {
      const i = f.enumValues!.indexOf(v as string);
      if (i < 0) throw new Error(`${String(v)} is not a value of ${f.gqlType}`);
      return w.uint(i);
    }
    case "float": { // tag 0 + varint for whole numbers, tag 1 + float64 otherwise
      const n = v as number, whole = Number.isInteger(n) && Math.abs(n) < 2 ** 31 && !Object.is(n, -0);
      w.byte(whole ? 0 : 1);
      return whole ? w.zigzag(n) : w.f64(n);
    }
    case "datetime": { // epoch milliseconds; only the canonical toISOString() form round-trips exactly
      const ms = Date.parse(v as string);
      if (new Date(ms).toISOString() !== v) throw new Error(`DateTime ${String(v)} is not in toISOString() form`);
      return w.zigzag(ms);
    }
    case "date": { // days since 1970-01-01
      const days = Date.parse(`${v}T00:00:00.000Z`) / DAY;
      if (!Number.isInteger(days) || new Date(days * DAY).toISOString().slice(0, 10) !== v) throw new Error(`bad TimelessDate ${String(v)}`);
      return w.zigzag(days);
    }
  }
}

function readValue(r: Reader, f: FieldSpec, str: () => string): unknown {
  switch (f.kind) {
    case "string": return str();
    case "json": return JSON.parse(str());
    case "int": return r.zigzag();
    case "bool": return r.byte() === 1;
    case "enum": return f.enumValues![r.uint()];
    case "float": return r.byte() === 0 ? r.zigzag() : r.f64();
    case "datetime": return new Date(r.zigzag()).toISOString();
    case "date": return new Date(r.zigzag() * DAY).toISOString().slice(0, 10);
  }
}

class Writer {
  private buf = new Uint8Array(256);
  private view = new DataView(this.buf.buffer);
  private pos = 0;
  private ensure(n: number) {
    if (this.pos + n <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.pos + n));
    next.set(this.buf);
    [this.buf, this.view] = [next, new DataView(next.buffer)];
  }
  byte(b: number) { this.ensure(1); this.buf[this.pos++] = b; }
  /** Unsigned LEB128 varint for any non-negative safe integer. */
  uint(n: number) {
    this.ensure(8);
    for (; n >= 0x80; n = Math.floor(n / 0x80)) this.buf[this.pos++] = (n % 0x80) | 0x80;
    this.buf[this.pos++] = n;
  }
  zigzag(n: number) { this.uint(n >= 0 ? n * 2 : -n * 2 - 1); }
  u32(n: number) { this.ensure(4); this.view.setUint32(this.pos, n); this.pos += 4; }
  f64(n: number) { this.ensure(8); this.view.setFloat64(this.pos, n, true); this.pos += 8; }
  bytes() { return this.buf.subarray(0, this.pos); }
}

class Reader {
  pos = 0;
  private view: DataView;
  constructor(private buf: Uint8Array) { this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  byte() { return this.buf[this.pos++]; }
  uint() {
    let n = 0, mul = 1, b: number;
    do { b = this.buf[this.pos++]; n += (b & 0x7f) * mul; mul *= 0x80; } while (b & 0x80);
    return n;
  }
  zigzag() { const n = this.uint(); return n % 2 ? -(n + 1) / 2 : n / 2; }
  u32() { this.pos += 4; return this.view.getUint32(this.pos - 4); }
  f64() { this.pos += 8; return this.view.getFloat64(this.pos - 8, true); }
  utf8(length: number) { this.pos += length; return utf8(this.buf.subarray(this.pos - length, this.pos)); }
}
