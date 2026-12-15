import { test } from "bun:test";
import assert from "node:assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { runLocalHoorse } from "./helpers/local-cli.ts";
import {
  runSetPasswordCommand,
  setDaemonPasswordInConfig,
  type PromptPassword,
} from "../src/commands/daemon/set-password.ts";

function promptSequence(values: string[]): PromptPassword {
  return async () => {
    const value = values.shift();
    if (value === undefined) throw new Error("prompt called too many times");
    return value;
  };
}

test("32-daemon-set-password", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-set-password-"));
  const hoorseHome = join(root, ".hoorse");

  try {
    {
      await mkdir(hoorseHome, { recursive: true });
      await writeFile(
        join(hoorseHome, "config.json"),
        `${JSON.stringify(
          {
            version: 1,
            daemon: {
              listen: "127.0.0.1:9999",
              hostnames: ["kept-host"],
            },
          },
          null,
          2,
        )}\n`,
      );

      const result = await setDaemonPasswordInConfig("shared-secret", { home: hoorseHome });
      const config = JSON.parse(await readFile(join(hoorseHome, "config.json"), "utf-8"));

      assert.strictEqual(result.configPath, join(hoorseHome, "config.json"));
      assert.strictEqual(
        result.restartCommand,
        `hoorse daemon restart --home ${JSON.stringify(hoorseHome)}`,
      );
      assert.strictEqual(config.daemon.listen, "127.0.0.1:9999");
      assert.deepEqual(config.daemon.hostnames, ["kept-host"]);
      assert.notStrictEqual(config.daemon.auth.password, "shared-secret");
      assert.match(config.daemon.auth.password, /^\$2[aby]\$12\$/);
    }

    {
      await assert.rejects(
        runSetPasswordCommand(
          {
            home: hoorseHome,
            daemonTarget: { home: hoorseHome },
            identity: { name: "hoorse", channel: "stable" } as const,
            promptPassword: promptSequence(["first-secret", "second-secret"]),
          },
          {} as Command,
        ),
        (error: unknown) =>
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "PASSWORD_MISMATCH",
      );
    }

    {
      const pipedHome = join(root, "piped");
      await mkdir(pipedHome, { recursive: true });
      const result = await runLocalHoorse(
        ["daemon", "set-password", "--home", pipedHome, "--json"],
        {},
        undefined,
        "x\nx\n",
      );

      assert.strictEqual(result.exitCode, 1, result.stderr.toString());
      const error = JSON.parse(result.stderr.toString()).error as {
        code: string;
        message: string;
        details: string;
      };
      assert.strictEqual(error.code, "PASSWORD_TTY_REQUIRED");
      assert.match(error.message, /needs a terminal/);
      assert.match(error.details, /HOORSE_PASSWORD/);
      await assert.rejects(readFile(join(pipedHome, "config.json"), "utf-8"));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
