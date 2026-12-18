# Process-start benchmark

`process-start.ts` measures what one start of the plugin's own short-lived process costs (the
Claude launcher, per Claude launch) as source under each Bun and as the AOT
binary, with CPU, wall time and peak RSS per start. Each Bun keeps its own transpile cache, as a host that
runs one Bun does; two versions sharing one cache replace each other's entry and re-transpile every start.

```sh
bun scripts/bench/process-start.ts --launcher artifacts/claude-launcher-darwin-arm64 \
  --bun <bun A> --bun <bun B> --runs 10
```

Results are printed as Markdown tables and, with `--out FILE`, written as JSON (samples, medians, host, Bun version,
load average at each phase). Rounds interleave the forms in a rotating order so host load changes hit every form similarly.
