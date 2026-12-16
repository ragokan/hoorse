# AOT benchmark harness

Measures Bun builds of the long-lived programs (daemon, Trustme daemon, mcp-supervise) under the
same conditions: startup to ready, idle RSS after 60 s, idle CPU over 120 s, and peak RSS plus
latency percentiles under a small load. Uses only Bun APIs; runs on 1.4.5 or 1.5.

```sh
bun scripts/bench/aot.ts daemon --config bench-daemon.json \
  --runs 5 --startup 10 --idle 60 --cpu 120 --clients 8 --lists 4 --burst 20 --out daemon-result.json
bun scripts/bench/aot.ts trustme --config bench-trustme.json \
  --runs 5 --startup 10 --idle 60 --cpu 120 --clients 8 --requests 80 --out trustme-result.json
bun scripts/bench/aot.ts mcp-supervise --config bench-mcp-supervise.json \
  --runs 5 --startup 10 --idle 60 --cpu 120 --clients 8 --requests 80 --out mcp-result.json
```

The config is a JSON `{ "builds": [{ "label", "command", "cwd?", "env?", "binary?" }] }`; command is
the argv to launch (a compiled binary, or a Bun binary plus entry). `binary` is only for the size
column when command[0] is an interpreter.

- **daemon**: scratch home per instance with an external OpenCode pointing at a fake local HTTP
  API; 8 WebSocket clients do hello, session list, and a prompt burst. `--rounds N` repeats that
  list+burst workload N times per load run for a longer, steadier CPU sample.
- **trustme**: scratch Trustme root (people.json, tunnel hostname, web shell); HTTP checks on
  loopback and on the tunnel host without an Access assertion (403), 8 concurrent clients.
- **mcp-supervise**: supervisor wrapping `mcp-fixture.ts` (compile it with stable Bun:
  `bun build --compile scripts/bench/mcp-fixture.ts --outfile fixture`); initialize is ready,
  pipelined tools/call echo is load. Do not pass an interpreter as the supervised command: each
  call would spawn it and measure spawn time.

Results are printed as Markdown tables and written as JSON (samples, medians, host, Bun version,
load average at each phase). Startup rounds and load runs interleave builds round-robin so host
load changes hit every build similarly. The load table's CPU µs/request column is the program
process's own user+system CPU time during a load run divided by the run's requests (read from
`proc_pid_rusage` on macOS; `ps` elsewhere), so it shows CPU cost even when host scheduling
noise moves the wall-clock percentiles. A build is ready only if its tests pass and its idle RSS
and CPU are lower without latency worse than +10%.
