import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  daemonHome,
  processOutput,
  removeAfterTest,
  removeWhenFileEnds,
  spawnTestProcess,
  type ProcessOutput,
} from "./cleanup.ts";

const cliHome = mkdtempSync(join(tmpdir(), "hoorse-test-cli-os-home-"));
removeWhenFileEnds(cliHome);
/** The CLI's default home, `$HOME/.hoorse`, under the temporary HOME every command gets. */
const defaultHome = join(cliHome, ".hoorse");

/** Runs the CLI from source, which needs ArkType's precompiler in any working directory, not only beside its bunfig. */
export const CLI_COMMAND = [
  process.execPath,
  "--preload",
  join(import.meta.dirname, "..", "..", "..", "..", "scripts", "arktype-preload.ts"),
  join(import.meta.dirname, "..", "..", "src", "index.ts"),
];

/**
 * The home a command names with `--home`, `--home=` or HOORSE_HOME. An empty HOORSE_HOME names no home
 * on purpose: the command runs as a client of a remote daemon.
 */
function namedHome(args: string[], env: NodeJS.ProcessEnv): string | undefined {
  for (const [index, arg] of args.entries()) {
    if (arg === "--home") return args[index + 1];
    if (arg.startsWith("--home=")) return arg.slice("--home=".length);
  }
  return env.HOORSE_HOME;
}

/**
 * Runs the CLI from source, with HOME in a temporary directory. A `hoorse daemon` command runs in the
 * home it names or, naming none, in the CLI's default home under that HOME; the test's cleanup stops
 * the daemon in either. The default home is removed after each test.
 */
export function runLocalHoorse(
  args: string[],
  env: NodeJS.ProcessEnv = {},
  cwd = process.cwd(),
  stdin?: string,
): Promise<ProcessOutput> {
  const daemon = args[0] === "daemon";
  const named = daemon ? namedHome(args, env) : undefined;
  if (named) daemonHome(named);
  if (daemon && named === undefined) {
    daemonHome(defaultHome);
    removeAfterTest(defaultHome);
  }
  const [bun, ...source] = CLI_COMMAND;
  const child = spawnTestProcess(bun, [...source, ...args], {
    cwd,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("HOORSE_")),
      ),
      ...env,
      HOME: cliHome,
    },
    stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  child.stdin?.end(stdin);
  return processOutput(child);
}
