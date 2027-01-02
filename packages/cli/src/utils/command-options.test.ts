import { describe, expect, it } from "bun:test";
import { createCli } from "../cli.js";
import { withGlobalOptions } from "./command-options.js";

async function parseHome(argv: string[]): Promise<string | undefined> {
  const program = createCli().exitOverride();
  let receivedHome: string | undefined;

  program.commands
    .find((command) => command.name() === "daemon")!
    .commands.find((command) => command.name() === "status")!
    .action(
      withGlobalOptions((options: { home?: string }) => {
        receivedHome = options.home;
      }),
    );

  await program.parseAsync(argv, { from: "user" });
  return receivedHome;
}

describe("global command options", () => {
  it("passes a home declared before the command to its handler", async () => {
    await expect(parseHome(["--home", "/tmp/global", "daemon", "status"])).resolves.toBe(
      "/tmp/global",
    );
  });

  it("preserves the command-local home position", async () => {
    await expect(parseHome(["daemon", "status", "--json", "--home", "/tmp/local"])).resolves.toBe(
      "/tmp/local",
    );
  });

  it("rejects conflicting parent and command selectors", async () => {
    await expect(
      parseHome(["--home", "/tmp/first", "daemon", "status", "--home", "/tmp/last"]),
    ).rejects.toMatchObject({
      code: "TARGET_AMBIGUOUS",
      message: "Conflicting duplicate --home selectors.",
    });
  });
});
