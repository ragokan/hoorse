// The Claude launcher (launcher.ts) runs as its own process on every Claude launch. As source that is
// `bun launcher.ts`: about 80 ms of CPU each with a warm transpile cache. Compiled ahead of time
// (scripts/build-binaries.ts, the `claude-launcher` program) it is 12 ms (scripts/bench/process-start.ts). This picks the binary when one is installed and was built from
// the source of this checkout, else the launcher runs from source as before.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  installedBinaryCandidates,
  isExecutableFile,
  type InstalledBinaryOptions,
} from "../../shared/installed-binary";

/** What the compiled launcher answers, instead of launching, when its first argument is this. Claude never gets it. */
export const STAMP_ARGUMENT = "--hoorse-launcher-stamp";

/** The files the compiled launcher is made of, beside this one. launcher-binary.test.ts checks the list against the imports. */
export const LAUNCHER_SOURCES = [
  "launcher.ts",
  "invocation.ts",
  "marker.ts",
  "replay.ts",
  "transport.ts",
] as const;

/**
 * Names the source a launcher binary is built from: its files and the cc-proxy it bundles. A binary
 * that answers another stamp is older or newer than this checkout, so the launcher runs from source.
 */
export function launcherStamp(directory = import.meta.dir): string {
  const hash = createHash("sha256");
  for (const name of LAUNCHER_SOURCES)
    hash
      .update(name)
      .update("\0")
      .update(readFileSync(join(directory, name)))
      .update("\0");
  // The package.json beside src/: its cc-proxy pin names the cc-proxy code the binary bundles.
  const { dependencies } = JSON.parse(
    readFileSync(join(directory, "../../../package.json"), "utf8"),
  );
  hash.update(String(dependencies["cc-proxy"]));
  return hash.digest("hex").slice(0, 16);
}

export interface LauncherChoice {
  /** The compiled launcher to run, when there is a current one. */
  binary?: string;
  /** What decided it, for the wrapper script's own comment. */
  reason: string;
}

/** The checkout this module is in, when it sits in one: its `artifacts/` holds a local build. */
function checkout(directory: string) {
  return directory.includes("packages/oc-plugin/src/")
    ? resolve(directory, "../../../../..")
    : undefined;
}

/** What the binary says it was built from, by running it once (about 12 ms); undefined if it does not run. */
function builtFrom(binary: string): string | undefined {
  const run = spawnSync(binary, [STAMP_ARGUMENT], {
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: process.env.PATH ?? "" },
  });
  return run.status === 0 ? run.stdout.trim() : undefined;
}

export function chooseLauncher(
  options: InstalledBinaryOptions & { directory?: string } = {},
): LauncherChoice {
  const directory = options.directory ?? import.meta.dir;
  const candidates = installedBinaryCandidates(
    {
      name: "claude-launcher",
      override: "HOORSE_CLAUDE_LAUNCHER_BINARY",
      checkout: checkout(directory),
    },
    options,
  ).filter(isExecutableFile);
  if (candidates.length === 0) return { reason: "source: no compiled launcher installed" };
  const wanted = launcherStamp(directory);
  for (const binary of candidates) {
    const built = builtFrom(binary);
    if (built === wanted) return { binary, reason: `binary ${binary} (${wanted})` };
  }
  return { reason: `source: ${candidates.join(", ")} not built from this checkout (${wanted})` };
}
