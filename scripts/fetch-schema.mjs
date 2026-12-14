// Fetches linear/linear's schema.graphql at the commit in schema/pin.json and checks its git blob hash.
// Runs on `pnpm install`. If a verified copy is already present it does nothing, so later runs are offline.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const pin = JSON.parse(readFileSync(new URL("../schema/pin.json", import.meta.url), "utf8"));
const out = new URL("../schema/schema.graphql", import.meta.url);
const src = `https://raw.githubusercontent.com/${pin.repo}/${pin.commit}/${pin.path}`;
const blobSha1 = (buf) => createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");

if (existsSync(out) && blobSha1(readFileSync(out)) === pin.gitBlobSha1) {
  console.log(`schema/schema.graphql present, matches ${pin.repo}@${pin.commit.slice(0, 12)}`);
} else {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`GET ${src} failed: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sha = blobSha1(buf);
  if (sha !== pin.gitBlobSha1) throw new Error(`blob sha1 ${sha} does not match pinned ${pin.gitBlobSha1}`);
  writeFileSync(out, buf);
  console.log(`fetched schema/schema.graphql from ${pin.repo}@${pin.commit.slice(0, 12)} (${buf.length} bytes)`);
}
