import { printError } from "./output.js";
import { createCli } from "./cli.js";
import { assertPrecompiled } from "@hoorse/protocol/precompiled";

// The program that started the CLI can close its end of stdout before the output
// is written, as `hoorse daemon status | head -1` or a launcher that discards output does.
// Drop the output nobody reads and let the command finish, instead of surfacing
// the failed write as an uncaught error.
function ignoreClosedStdout(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") {
    throw error;
  }
}

export async function runCli(argv: string[]): Promise<number> {
  assertPrecompiled("The Hoorse CLI");
  if (!process.stdout.listeners("error").includes(ignoreClosedStdout)) {
    process.stdout.on("error", ignoreClosedStdout);
  }

  const program = createCli();
  try {
    await program.parseAsync(argv.length === 0 ? ["--help"] : argv, { from: "user" });
  } catch (error) {
    printError(error);
    return 1;
  }
  return typeof process.exitCode === "number" ? process.exitCode : 0;
}
