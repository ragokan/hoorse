// Trustme's daemon (INTERFACES.md §9): the Hoorse daemon process with Trustme's extension installed. Same flags as the
// Hoorse daemon process. HOORSE_HOME must name Trustme's daemon home (<root>/daemon); the root is its parent unless
// TRUSTME_ROOT says otherwise. Run from packages/server, whose bunfig preloads ArkType's precompiler:
//   cd <checkout>/packages/server && HOORSE_HOME=~/.trustme/daemon bun ../../trustme/daemon/main.ts
import { basename, dirname, resolve } from "node:path";
import { installDaemonExtension } from "../../packages/server/src/server/extension";
import { createTrustmeExtension } from "./extension";

const home = process.env.HOORSE_HOME;
if (!home || basename(resolve(home)) !== "daemon") {
  // Without it the daemon would take the Hoorse daemon's own home.
  process.stderr.write("Trustme's daemon needs HOORSE_HOME=<Trustme root>/daemon\n");
  process.exit(2);
}
installDaemonExtension(
  createTrustmeExtension({ root: resolve(process.env.TRUSTME_ROOT ?? dirname(resolve(home))) }),
);
await import("../../packages/server/src/server/daemon-process");
