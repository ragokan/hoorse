// usage: bun scripts/pool-host.ts [--outfile <path>] [--mode aot|aot-trim|jit]
// Compiles the pool host (pool-host-entry.ts) with cc-proxy's own build, so it has the same compile
// options and checks as cc-proxy's host. aot needs Bun 1.5; jit builds on any Bun from 1.4 and is
// the way back.
import { BUILD_MODES, buildCli, DEFAULT_MODE } from "cc-proxy/build";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    outfile: { type: "string", default: join(import.meta.dir, "../dist/cc-proxy-host") },
    mode: { type: "string", default: DEFAULT_MODE },
  },
});
const mode = BUILD_MODES.find((name) => name === values.mode);
if (!mode) throw new Error(`--mode takes one of ${BUILD_MODES.join(", ")}`);
// The build label `--version` prints: which commit of this repository composed the host.
const head = Bun.spawnSync(["git", "rev-parse", "--short=12", "HEAD"], {
  cwd: import.meta.dir,
  stderr: "inherit",
});
await buildCli(
  values.outfile!,
  `hoorse ${head.stdout.toString().trim()}`,
  mode,
  join(import.meta.dir, "pool-host-entry.ts"),
);
console.log(`built ${values.outfile} (${mode})`);
