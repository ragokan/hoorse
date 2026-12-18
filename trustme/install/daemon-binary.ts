// Trustme's compiled daemon (the "trustme" program of scripts/build-binaries.ts), as Trustme's own file at
// <root>/bin/trustme-daemon. The daemon's launchd agent runs that file when daemon.ts was given --binary; the
// binary is a snapshot of the checkout, so refresh.ts rebuilds it each time it moves the checkout. Like launcher.ts,
// it builds the one program with the checkout's CI Bun, ad-hoc signed (no Keychain on the Trustme host), or places a
// file built and signed elsewhere (--daemon-binary: a Developer ID build keeps the privacy grants a path and
// certificate hold, an ad-hoc build is a new identity every time). build-binaries.ts verifies the signature it makes.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface DaemonBinaryOptions {
  /** Trustme's root: the binary goes to <root>/bin/trustme-daemon. */
  root: string;
  /** The checkout whose build script builds it. */
  checkout: string;
  /** The Bun that builds it (the checkout's CI Bun). */
  bun: string;
  /** A binary built and signed elsewhere, placed instead of building. */
  prebuilt?: string;
  dryRun: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface DaemonBinaryResult {
  ok: boolean;
  line: string;
}

const NAME = "trustme";

/** Where the daemon's launchd agent runs it from. */
export const daemonBinaryPath = (root: string) => join(root, "bin", "trustme-daemon");

/** True when the installed agent plist runs <root>/bin/trustme-daemon, so a refresh has to rebuild it. */
export function runsCompiledDaemon(agentPlist: string, root: string): boolean {
  if (!existsSync(agentPlist)) return false;
  return readFileSync(agentPlist, "utf8").includes(`<string>${daemonBinaryPath(root)}</string>`);
}

/** Copies `file` to `target` as a file of its own, replacing it in one step so a start never sees half of it. */
function place(file: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const next = `${target}.new`;
  copyFileSync(file, next);
  chmodSync(next, 0o755);
  renameSync(next, target);
}

/** Builds the daemon alone with the checkout's build script; returns the file. */
function build(options: DaemonBinaryOptions, out: string): { file?: string; problem?: string } {
  const built = spawnSync(
    options.bun,
    ["scripts/build-binaries.ts", `--only=${NAME}`, "--ad-hoc"],
    {
      cwd: options.checkout,
      encoding: "utf8",
      timeout: 900_000,
      env: { ...(options.env ?? process.env), HOORSE_BINARY_OUT_DIR: out },
    },
  );
  const file = join(out, `${NAME}-${process.platform}-${process.arch}`);
  if (built.status === 0 && existsSync(file)) return { file };
  const tail = `${built.stderr ?? ""}${built.stdout ?? ""}`
    .trim()
    .split("\n")
    .slice(-3)
    .join(" / ");
  return { problem: `the build failed (exit ${built.status}): ${tail || String(built.error)}` };
}

/**
 * Puts a daemon binary at daemonBinaryPath(root): `prebuilt` when given, else a build of this checkout. A failure is
 * `ok: false` with the reason; the file already there is left alone.
 */
export function installDaemonBinary(options: DaemonBinaryOptions): DaemonBinaryResult {
  const target = daemonBinaryPath(options.root);
  if (options.prebuilt) {
    if (!existsSync(options.prebuilt))
      return { ok: false, line: `daemon binary not found: ${options.prebuilt}` };
    if (options.dryRun) return { ok: true, line: `would copy ${options.prebuilt} to ${target}` };
    place(options.prebuilt, target);
    return { ok: true, line: `copied the Trustme daemon from ${options.prebuilt} to ${target}` };
  }
  if (options.dryRun)
    return { ok: true, line: `would build the Trustme daemon with ${options.bun} into ${target}` };
  const out = mkdtempSync(join(tmpdir(), "trustme-daemon-"));
  try {
    const started = Date.now();
    const { file, problem } = build(options, out);
    if (!file) return { ok: false, line: `the Trustme daemon was not built: ${problem}` };
    place(file, target);
    return {
      ok: true,
      line: `built the Trustme daemon in ${((Date.now() - started) / 1000).toFixed(1)} s: ${target}`,
    };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
