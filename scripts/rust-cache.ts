// The Rust build cache a CI job's cargo runs through: docs/caching.md#the-rust-cache.
//
// mbx (Mr. Boxington, github.com/jdx/mr-boxington) stores Cargo's compiler outputs, build-script runs
// and links by content, under keys that name no checkout or target path. A target directory that is
// new (another slot, a new target key after an nsh.json edit, a fresh host) restores what any earlier
// build compiled. mbx has to see Cargo's calls, and NSH starts `cargo` from PATH, so jobs put a
// `cargo` shim for it first on PATH, the one rb.sh uses on a build host.
import * as fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The store the gate and rb.sh share on a host. Not ~/Library/Caches or ~/.cache: macOS purges them. */
const STORE = join(homedir(), ".local/share/hoorse-build/mbx-cache");

/**
 * The shim directory and variables that route a job's cargo through mbx, or undefined when the host
 * has none. `HOORSE_MBX` names the mbx binary (machine settings: `~/.config/hoorse/devices.env`);
 * `HOORSE_MBX_CACHE` moves the store. Without a binary, jobs compile as before.
 */
export function mbxCache(tmp: string, env: NodeJS.ProcessEnv = process.env) {
  const mbx = env.HOORSE_MBX;
  if (!mbx || !fs.existsSync(mbx)) return undefined;
  const shim = join(tmp, "mbx-shim");
  fs.mkdirSync(shim, { recursive: true });
  // What `mbx setup`'s shim does: mbx runs as Cargo, and skips this file when it looks for the real one. A
  // host's own wrapper (sccache) is dropped, as rb.sh does: with one set mbx is bypassed and a warm store
  // builds in 73 s instead of 4.
  const quoted = `'${mbx.replaceAll("'", `'\\''`)}'`;
  fs.writeFileSync(
    join(shim, "cargo"),
    `#!/bin/sh\nunset RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER\nMBX_CARGO_SHIM_MODE=1\nMBX_CARGO_SHIM_PATH="$0"\nexport MBX_CARGO_SHIM_MODE MBX_CARGO_SHIM_PATH\nexec ${quoted} "$@"\n`,
    { mode: 0o755 },
  );
  return { shim, env: { MBX_CACHE_DIR: env.HOORSE_MBX_CACHE || STORE } };
}
