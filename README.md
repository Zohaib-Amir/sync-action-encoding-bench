# sync-action-encoding-bench

Measures bytes and encode/decode time for batches of simulated sync actions in three encodings: plain JSON, MessagePack (msgpackr with its record extension) and a small schema-derived codec (field indexes plus a per-batch string table).

Built on:

- `packages/sdk/src/schema.graphql` from [linear/linear](https://github.com/linear/linear) (MIT), pinned to commit `c63e12e087dbdb34deb75bda112d2afbea0e94fe`. `pnpm install` downloads it and checks its git blob hash. Issue and Comment fields are read from it with graphql-js `buildSchema`.
- The sync action fields named in [Rebuilding Linear's delta sync read path](https://linear.app/now/rebuilding-delta-sync-read-path) and the entity-shaped `data` of [webhook payloads](https://linear.app/developers/webhooks).

All values are simulated; every generator parameter is in `src/config.ts`. Linear's wire format and payload sizes are not public, so this shows codec behaviour on schema-shaped data, not savings for Linear.

## Run

```sh
pnpm install
pnpm bench
pnpm test
pnpm bench:save
```

Needs Node 22 or newer (tested on 22.17). No credentials; after install it runs offline.

## Output

For each scenario (one live update, 1k and 100k catch-up batches) and update shape (changed fields or full entity): raw, gzip and brotli bytes and median encode/decode ms per codec. `pnpm bench:save` writes it into RESULTS.md (Node version, CPU, conclusion).

## Schema drift

Adding a field shifts field indexes. Each frame carries a schema hash; if the peer's hash differs, the encoder falls back to JSON and the older decoder keeps the fields it knows. A compact frame with an unknown hash is rejected.

## Rough edges and next steps

- Node timings on one machine; clients decode in browsers.
- Text is Zipf-distributed pseudo-words, so real text compresses differently.
- Compression is per message, with no shared dictionary.
- With real access: replay sampled sync actions, and try stable field numbers so old clients skip unknown fields instead of getting JSON.
