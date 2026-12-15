import { renderError, toCommandError, defaultOutputOptions } from "./output/render.js";
import { createCli } from "./cli.js";
import { assertPrecompiled } from "@hoorse/protocol/precompiled";

export interface RunCliOptions {
  nodeArgv?: [string, string];
}

function createCliParseArgv(input: { argv: string[]; nodeArgv?: [string, string] }): string[] {
  const nodeArgv = input.nodeArgv ?? ["hoorse", "hoorse"];
  const cliArgv = input.argv.length === 0 ? ["--help"] : input.argv;
  return [...nodeArgv, ...cliArgv];
}

// The program that started the CLI can close its end of stdout before the output
// is written, as `hoorse daemon status | head -1` or a launcher that discards output does.
// Drop the output nobody reads and let the command finish, instead of surfacing
// the failed write as an uncaught error.
function ignoreClosedStdout(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") {
    throw error;
  }
}

export async function runCli(argv: string[], options: RunCliOptions = {}): Promise<number> {
  assertPrecompiled("The Hoorse CLI");
  if (!process.stdout.listeners("error").includes(ignoreClosedStdout)) {
    process.stdout.on("error", ignoreClosedStdout);
  }

  const parseArgv = createCliParseArgv({ argv, nodeArgv: options.nodeArgv });

  const program = createCli();
  try {
    await program.parseAsync(parseArgv, { from: "node" });
  } catch (error) {
    process.stderr.write(
      renderError(toCommandError(error), {
        ...defaultOutputOptions,
        format: argv.includes("--json") ? "json" : "table",
      }) + "\n",
    );
    return 1;
  }
  return typeof process.exitCode === "number" ? process.exitCode : 0;
}
