// Where the compiled helper of a Hoorse release lives, for the plugin's spawned program: the Claude
// launcher (accounts/claude/wrapper.ts). It runs as its own process, so it can be an AOT binary, and
// falls back to its source when none is found. Two callers: launcher-binary.ts, and the Trustme
// installer (trustme/install/launcher.ts), which imports this file by path from the instance's plugin.
// OpenCode embeds Bun 1.4.4 on some hosts, so this module only uses Node APIs.
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface InstalledBinaryOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Where the Hoorse apps are installed (default /Applications and ~/Applications); a test gives none, so a Hoorse app on this machine never answers. */
  applicationRoots?: string[];
  platform?: string;
  arch?: string;
}

export interface InstalledBinary {
  /** The program's name beside `hoorse`: `claude-launcher`. */
  name: string;
  /** The environment variable that names the binary. It is authoritative: a missing file means source, never another binary. */
  override: string;
  /** The checkout that holds the source, when it is known: its `artifacts/` directory is the last place looked at. */
  checkout?: string | undefined;
}

export function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function installedBinaryCandidates(
  { name, override, checkout }: InstalledBinary,
  options: InstalledBinaryOptions = {},
): string[] {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const named = env[override];
  // An explicit override is authoritative: if it is missing, the caller falls back to source
  // rather than picking an unexpected installed binary (and tests can force either path).
  if (typeof named === "string" && named.length > 0) return [named];
  const names = [name, `${name}-${platform}-${arch}`];
  const candidates: string[] = [];
  // Installed next to `~/.local/bin/hoorse`.
  for (const each of names) candidates.push(join(home, ".local", "bin", each));
  // Bundled next to the Hoorse Beta or Hoorse app executable.
  for (const app of ["Hoorse Beta.app", "Hoorse.app"]) {
    for (const root of options.applicationRoots ?? ["/Applications", join(home, "Applications")]) {
      for (const each of names) candidates.push(join(root, app, "Contents", "MacOS", each));
    }
  }
  // Built in the checkout's artifacts directory beside hoorse-<target>.
  if (checkout) for (const each of names) candidates.push(join(checkout, "artifacts", each));
  return candidates;
}
