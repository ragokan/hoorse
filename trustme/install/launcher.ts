// Trustme's copy of oc-plugin's compiled Claude launcher (packages/oc-plugin/README.md#claude-launcher-binary). The
// instance's oc-plugin looks first in the instance's own home, <root>/home/.local/bin/claude-launcher, and runs it only
// when it answers the stamp of the plugin's launcher source; otherwise every Claude launch runs that source under the
// `bun` on the service's PATH. bootstrap.ts and refresh.ts put a current one there before the instance starts: a copy
// of a build that answers this checkout's stamp (beside the host's Hoorse, in a Hoorse app, in the checkout's
// artifacts/), else a build of the launcher alone. The file is Trustme's own, never a link to the host's.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface LauncherOptions {
  /** The oc-plugin the instance loads: its launcher source names the stamp. */
  ocPlugin: string;
  /** The checkout whose build script builds the launcher, and whose artifacts/ may hold a build. */
  checkout: string;
  /** The instance's HOME (<root>/home): the plugin looks in its .local/bin first. */
  instanceHome: string;
  /** The login home, whose ~/.local/bin and ~/Applications may hold the host's build. */
  home: string;
  /** The Bun that builds it (the checkout's CI Bun); without one only a copy is possible. */
  bun?: string;
  dryRun: boolean;
  env?: NodeJS.ProcessEnv;
  /** Where Hoorse apps are installed; tests give none. */
  applicationRoots?: string[];
}

export interface LauncherResult {
  /** False when no current launcher could be put in place; Claude launches then run its source. */
  ok: boolean;
  line: string;
}

interface PluginLauncher {
  STAMP_ARGUMENT: string;
  launcherStamp(directory: string): string;
}

interface PluginLookup {
  isExecutableFile(file: string): boolean;
  installedBinaryCandidates(
    binary: { name: string; override: string; checkout?: string },
    options: { env?: NodeJS.ProcessEnv; home?: string; applicationRoots?: string[] },
  ): string[];
}

const NAME = "claude-launcher";
const SOURCE_FALLBACK = "Claude launches run the launcher's source under bun from PATH";

/** Where the instance's plugin looks first. */
export const launcherPath = (instanceHome: string) => join(instanceHome, ".local", "bin", NAME);

/** What a launcher binary says it was built from, as the plugin asks it; undefined when it doesn't answer. */
function stampOf(file: string, plugin: PluginLauncher): string | undefined {
  const answer = spawnSync(file, [plugin.STAMP_ARGUMENT], {
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: process.env.PATH ?? "" },
  });
  return answer.status === 0 ? answer.stdout.trim() : undefined;
}

/** Copies `file` to `target` as a file of its own, replacing it in one step so a launch never sees half of it. */
function place(file: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const next = `${target}.new`;
  copyFileSync(file, next);
  chmodSync(next, 0o755);
  renameSync(next, target);
}

/** Builds the launcher alone with the checkout's build script (ad-hoc signed: no Keychain); returns the file. */
function build(options: LauncherOptions, out: string): { file?: string; problem?: string } {
  const built = spawnSync(
    options.bun!,
    ["scripts/build-binaries.ts", `--only=${NAME}`, "--ad-hoc"],
    {
      cwd: options.checkout,
      encoding: "utf8",
      timeout: 600_000,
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

async function loadPlugin(
  ocPlugin: string,
): Promise<{ launcher: PluginLauncher; lookup: PluginLookup }> {
  const launcher = (await import(
    join(ocPlugin, "src/accounts/claude/launcher-binary.ts")
  )) as PluginLauncher;
  const lookup = (await import(join(ocPlugin, "src/shared/installed-binary.ts"))) as PluginLookup;
  return { launcher, lookup };
}

/** Builds one into a scratch folder and puts it in place when it answers `wanted`. */
function buildAndPlace(
  options: LauncherOptions,
  plugin: PluginLauncher,
  wanted: string,
  target: string,
): LauncherResult {
  const out = mkdtempSync(join(tmpdir(), "trustme-launcher-"));
  try {
    const started = Date.now();
    const { file, problem } = build(options, out);
    if (!file)
      return {
        ok: false,
        line: `warning: ${NAME} (${wanted}) not built, ${SOURCE_FALLBACK}: ${problem}`,
      };
    const answered = stampOf(file, plugin);
    if (answered !== wanted)
      return {
        ok: false,
        line: `warning: the ${NAME} build answers ${answered ?? "nothing"}, not ${wanted}; ${SOURCE_FALLBACK}`,
      };
    place(file, target);
    return {
      ok: true,
      line: `built ${NAME} (${wanted}) in ${((Date.now() - started) / 1000).toFixed(1)} s: ${target}`,
    };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** Puts a launcher that answers the instance plugin's stamp at launcherPath(instanceHome), or says why not. */
export async function installLauncher(options: LauncherOptions): Promise<LauncherResult> {
  const source = join(options.ocPlugin, "src/accounts/claude");
  if (!existsSync(join(source, "launcher-binary.ts")))
    return { ok: true, line: `${NAME}: this oc-plugin has no compiled launcher` };
  const { launcher, lookup } = await loadPlugin(options.ocPlugin);
  const wanted = launcher.launcherStamp(source);
  const target = launcherPath(options.instanceHome);
  if (lookup.isExecutableFile(target) && stampOf(target, launcher) === wanted)
    return { ok: true, line: `${NAME} current (${wanted}): ${target}` };
  // The host's builds, where the plugin itself would look from the login home; the override is not read.
  const copy = lookup
    .installedBinaryCandidates(
      { name: NAME, override: "HOORSE_CLAUDE_LAUNCHER_BINARY", checkout: options.checkout },
      {
        env: {},
        home: options.home,
        ...(options.applicationRoots ? { applicationRoots: options.applicationRoots } : {}),
      },
    )
    .filter((file) => file !== target && lookup.isExecutableFile(file))
    .find((file) => stampOf(file, launcher) === wanted);
  if (copy && options.dryRun)
    return { ok: true, line: `would copy ${copy} (${wanted}) to ${target}` };
  if (copy) {
    place(copy, target);
    return { ok: true, line: `copied ${NAME} (${wanted}) from ${copy} to ${target}` };
  }
  if (!options.bun)
    return {
      ok: false,
      line: `warning: no ${NAME} answers ${wanted} and no Bun to build one; ${SOURCE_FALLBACK}`,
    };
  if (options.dryRun)
    return { ok: true, line: `would build ${NAME} (${wanted}) with ${options.bun} into ${target}` };
  return buildAndPlace(options, launcher, wanted, target);
}
