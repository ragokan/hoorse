// Trustme's compiled daemon (the "trustme" program of scripts/build-binaries.ts), as Trustme's own file at
// <root>/bin/trustme-daemon. The daemon's launchd agent runs that file when daemon.ts was given --binary; the
// binary is a snapshot of the checkout, so refresh.ts rebuilds it each time it moves the checkout. Like launcher.ts,
// it builds the one program with the checkout's CI Bun, ad-hoc signed (no Keychain on the Trustme host), or places a
// file built and signed elsewhere (--daemon-binary: a Developer ID build keeps the privacy grants a path and
// certificate hold, an ad-hoc build is a new identity every time). build-binaries.ts verifies the signature it makes.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProgram, placeFile } from "./lib";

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
    placeFile(options.prebuilt, target);
    return { ok: true, line: `copied the Trustme daemon from ${options.prebuilt} to ${target}` };
  }
  if (options.dryRun)
    return { ok: true, line: `would build the Trustme daemon with ${options.bun} into ${target}` };
  const out = mkdtempSync(join(tmpdir(), "trustme-daemon-"));
  try {
    const started = Date.now();
    const { file, problem } = buildProgram({
      name: NAME,
      bun: options.bun,
      checkout: options.checkout,
      out,
      timeoutMs: 900_000,
      env: options.env,
    });
    if (!file) return { ok: false, line: `the Trustme daemon was not built: ${problem}` };
    placeFile(file, target);
    return {
      ok: true,
      line: `built the Trustme daemon in ${((Date.now() - started) / 1000).toFixed(1)} s: ${target}`,
    };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
