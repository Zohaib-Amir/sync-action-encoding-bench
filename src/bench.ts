// pnpm bench: sizes and median encode/decode times per codec and scenario. `--save` also rewrites the table in RESULTS.md.
import { readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform } from "node:os";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { jsonCodec, msgpackCodec, SchemaCodec, type Codec } from "./codecs.ts";
import { config, type Scenario } from "./config.ts";
import { Generator } from "./generate.ts";
import { loadModels, pin } from "./schema.ts";

const started = performance.now();
const models = loadModels();
const codecs: Codec[] = [jsonCodec(), msgpackCodec(), new SchemaCodec(models)];
const { gzipLevel, brotliQuality } = config.compression;
const gzipAsync = promisify(gzip), brotliAsync = promisify(brotliCompress);
// Compressed sizes only; zlib's async API runs these on the libuv thread pool, in parallel, after timing is done.
const compressedSizes = (b: Uint8Array) =>
  Promise.all([
    gzipAsync(b, { level: gzipLevel }),
    brotliAsync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: brotliQuality, [constants.BROTLI_PARAM_SIZE_HINT]: b.length } }),
  ]).then((out) => out.map((c) => c.length));
const gc = (globalThis as { gc?: () => void }).gc ?? (() => {});

/** Median milliseconds per call over `sc.samples` timed samples of `sc.inner` calls each, after `sc.warmup` untimed samples. */
function median<T>(fn: () => T, sc: Scenario): { ms: number; result: T } {
  gc();
  for (let i = 0; i < sc.warmup * sc.inner; i++) fn();
  let result!: T;
  const times: number[] = [];
  for (let s = 0; s < sc.samples; s++) {
    const t0 = performance.now();
    for (let i = 0; i < sc.inner; i++) result = fn();
    times.push((performance.now() - t0) / sc.inner);
  }
  return { ms: times.sort((a, b) => a - b)[sc.samples >> 1], result };
}

const ms = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toPrecision(2));
const num = (n: number) => n.toLocaleString("en-US");

const out = [
  `- Node ${process.version}, ${platform()}-${arch()}, ${cpus()[0]?.model.trim()} (${cpus().length} logical cores)`,
  `- Schema: ${pin.repo}@${pin.commit.slice(0, 12)} ${pin.path}; ${models.map((m) => `${m.name} ${m.fields.length} fields`).join(", ")}`,
  `- Simulated data, seed ${config.seed} (src/config.ts). gzip level ${gzipLevel}, brotli quality ${brotliQuality}.`,
  `- Times are medians of ${config.scenarios.map((s) => `${s.samples} (${s.name})`).join(", ")} timed runs.`,
  "",
  "| scenario | update data | codec | raw bytes | gzip bytes | brotli bytes | encode ms | decode ms |",
  "|---|---|---|--:|--:|--:|--:|--:|",
];
for (const sc of config.scenarios) {
  const batches = new Generator(models).batch(sc.actions, sc.modelMix, sc.actionMix);
  for (const variant of ["changed", "full"] as const) {
    const actions = batches[variant];
    const rows = codecs.map((codec) => {
      const enc = median(() => codec.encode(actions), sc);
      const bytes = new Uint8Array(enc.result); // copy: msgpackr may reuse its output buffer
      const dec = median(() => codec.decode(bytes), sc);
      if (dec.result.length !== actions.length) throw new Error(`${codec.name} decoded ${dec.result.length} of ${actions.length} actions`);
      return { codec: codec.name, bytes, enc: enc.ms, dec: dec.ms };
    });
    const sizes = await Promise.all(rows.map((r) => compressedSizes(r.bytes)));
    rows.forEach((r, i) => {
      const label = variant === "full" ? "full entity" : "changed fields";
      out.push(`| ${sc.name} | ${label} | ${r.codec} | ${num(r.bytes.length)} | ${num(sizes[i][0])} | ${num(sizes[i][1])} | ${ms(r.enc)} | ${ms(r.dec)} |`);
    });
  }
}

out.push("", `Whole run, including data generation: ${((performance.now() - started) / 1000).toFixed(1)} s.`);
const table = out.join("\n");
console.log(table);
if (process.argv.includes("--save")) {
  const file = new URL("../RESULTS.md", import.meta.url), md = readFileSync(file, "utf8"), start = "<!-- bench:start -->";
  writeFileSync(file, `${md.slice(0, md.indexOf(start) + start.length)}\n${table}\n${md.slice(md.indexOf("<!-- bench:end -->"))}`);
}
