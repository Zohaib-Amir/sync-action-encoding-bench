# Results

Output of `pnpm bench:save` (the same run as `pnpm bench`, written into this file). All sync actions are simulated; see `src/config.ts`.

<!-- bench:start -->
- Node v22.17.0, win32-x64, Intel(R) Core(TM) i9-14900 (32 logical cores)
- Schema: linear/linear@c63e12e087db packages/sdk/src/schema.graphql; Issue 58 fields, Comment 23 fields
- Simulated data, seed 20261215 (src/config.ts). gzip level 6, brotli quality 5.
- Times are medians of 31 (live (1 update)), 21 (catch-up 1k), 3 (catch-up 100k) timed runs.

| scenario | update data | codec | raw bytes | gzip bytes | brotli bytes | encode ms | decode ms |
|---|---|---|--:|--:|--:|--:|--:|
| live (1 update) | changed fields | json | 252 | 205 | 184 | 0.0012 | 0.0022 |
| live (1 update) | changed fields | msgpack | 225 | 217 | 192 | 0.0023 | 0.0027 |
| live (1 update) | changed fields | schema | 138 | 144 | 122 | 0.0073 | 0.0049 |
| live (1 update) | full entity | json | 2,103 | 1,162 | 1,111 | 0.0079 | 0.0049 |
| live (1 update) | full entity | msgpack | 1,829 | 1,241 | 1,189 | 0.015 | 0.0081 |
| live (1 update) | full entity | schema | 833 | 728 | 687 | 0.017 | 0.015 |
| catch-up 1k | changed fields | json | 503,373 | 135,169 | 118,695 | 2.9 | 1.5 |
| catch-up 1k | changed fields | msgpack | 333,869 | 130,212 | 114,756 | 3.3 | 2.3 |
| catch-up 1k | changed fields | schema | 175,260 | 101,501 | 100,898 | 4.0 | 2.6 |
| catch-up 1k | full entity | json | 1,886,561 | 551,698 | 383,719 | 9.3 | 5.5 |
| catch-up 1k | full entity | msgpack | 1,115,121 | 490,230 | 350,830 | 13.9 | 3.0 |
| catch-up 1k | full entity | schema | 644,007 | 353,427 | 336,109 | 18.8 | 11.7 |
| catch-up 100k | changed fields | json | 53,440,699 | 14,455,934 | 9,872,621 | 324 | 291 |
| catch-up 100k | changed fields | msgpack | 35,387,393 | 13,886,428 | 9,440,603 | 643 | 255 |
| catch-up 100k | changed fields | schema | 12,267,644 | 6,589,886 | 6,109,259 | 635 | 379 |
| catch-up 100k | full entity | json | 190,599,828 | 55,689,133 | 32,695,498 | 1088 | 842 |
| catch-up 100k | full entity | msgpack | 112,992,883 | 49,489,079 | 29,359,648 | 1789 | 504 |
| catch-up 100k | full entity | schema | 27,955,493 | 17,611,450 | 13,602,563 | 2020 | 1236 |

Whole run, including data generation: 44.6 s.
<!-- bench:end -->

## Conclusion

1. Live push: plain JSON is enough. One changed-fields update is 252 B as JSON and 138 B with the schema codec, every codec handles it in well under 0.1 ms, and per-message gzip makes the schema frame larger (144 B).
2. Catch-up: the schema codec plus compression. For 100k changed-field actions it is 6.1 MB with brotli against 9.9 MB for JSON and 9.4 MB for MessagePack, and 6.6 MB against 14.5 MB with gzip.
3. Why: compression already removes repeated keys, which is most of what msgpackr records save (a third fewer raw bytes, about 4% fewer after brotli); the schema codec also drops most per-value type tags and stores dates as epoch ms and enums as ordinals, and that saving survives compression.
4. Sending only changed fields matters more than the codec: 100k changed-field actions as JSON + brotli (9.9 MB) are smaller than full entities through the schema codec + brotli (13.6 MB).
5. Limits: the schema codec is plain TypeScript and decodes 100k full entities slower than `JSON.parse`, partly because it rebuilds ISO date strings so its output matches JSON exactly; the data is simulated and timings come from Node on one machine, so none of this predicts Linear's own payloads.
