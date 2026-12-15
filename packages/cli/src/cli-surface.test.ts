import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCli } from "./cli.js";
import { defaultHome } from "./utils/daemon-target.js";

/** The `hoorse-beta` binary's identity, which an in-process test plays. */
const BETA = { name: "hoorse-beta", channel: "beta" } as const;
const STABLE = { name: "hoorse", channel: "stable" } as const;

test("the CLI exposes machine commands after the session command cut", () => {
  const cli = createCli();
  expect(cli.commands.map((command) => command.name())).toEqual([
    "start",
    "status",
    "restart",
    "daemon",
  ]);
  expect(cli.version()).toMatch(/^\d+\.\d+\.\d+/);
  expect(cli.helpInformation()).toContain("--home <path>");
  expect(cli.helpInformation()).not.toContain("--host");
  expect(
    cli.commands
      .find((command) => command.name() === "daemon")
      ?.commands.map((command) => command.name()),
  ).toContain("set-password");
});

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** An empty beta home and the beta CLI on it. */
async function machine() {
  const betaHome = await mkdtemp(path.join(tmpdir(), "hoorse-beta-cli-"));
  homes.push(betaHome);
  const run = (argv: string[]) =>
    createCli({ identity: BETA })
      .exitOverride()
      .parseAsync(["hoorse-beta", "hoorse-beta", ...argv]);
  return { betaHome, run };
}

test("hoorse-beta refuses production's launchd agent and launchd-style runs", async () => {
  const { run, betaHome } = await machine();
  for (const argv of [
    ["daemon", "service", "--binary", "/tmp/hoorse-beta", "--home", betaHome, "--path", "/usr/bin"],
    ["daemon", "run", "--home", betaHome],
  ])
    await expect(run(argv)).rejects.toMatchObject({ code: "BETA_REFUSED" });
  // Production's CLI still prints its agent.
  const written: string[] = [];
  const write = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  try {
    await createCli({ identity: STABLE })
      .exitOverride()
      .parseAsync([
        "hoorse",
        "hoorse",
        "daemon",
        "service",
        "--binary",
        "/tmp/hoorse",
        "--home",
        "/tmp/home",
        "--path",
        "/usr/bin",
      ]);
  } finally {
    write.mockRestore();
  }
  expect(written.join("")).toContain("com.ragokan.hoorse.daemon");
});

test("hoorse-beta names itself and its home in help and hints", () => {
  expect(defaultHome(BETA)).toBe("~/.hoorse-beta");
  expect(defaultHome(STABLE)).toBe("~/.hoorse");
  // The help gives the program's identity, not the process's (Bun here, so `hoorse`).
  const statusHelp = (identity: typeof BETA | typeof STABLE) => {
    const program = createCli({ identity });
    const daemon = program.commands.find((command) => command.name() === "daemon")!;
    return daemon.commands.find((command) => command.name() === "status")!.helpInformation();
  };
  expect(createCli({ identity: BETA }).helpInformation()).toContain("Usage: hoorse-beta");
  expect(statusHelp(BETA)).toContain("(default: ~/.hoorse-beta)");
  expect(statusHelp(STABLE)).toContain("(default: ~/.hoorse)");
});
