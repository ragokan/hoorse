import { test } from "bun:test";
import assert from "node:assert";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBearerTokenValidAsync } from "@hoorse/server/auth";
import { runLocalHoorse } from "./helpers/local-cli.ts";
import { setDaemonPasswordInConfig } from "../src/commands/daemon/set-password.ts";
import { removeAfter } from "../../../test-utils/remove-after.ts";

test("32-daemon-set-password", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-set-password-"));
  using _removal = removeAfter(root);
  const hoorseHome = join(root, ".hoorse");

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
    const pipedHome = join(root, "piped");
    await mkdir(pipedHome, { recursive: true });
    const run = (stdin: string) =>
      runLocalHoorse(["daemon", "set-password", "--home", pipedHome], {}, undefined, stdin);

    const empty = await run("\n");
    assert.strictEqual(empty.exitCode, 1, empty.stderr.toString());
    assert.strictEqual(JSON.parse(empty.stderr.toString()).error.code, "PASSWORD_REQUIRED");
    await assert.rejects(readFile(join(pipedHome, "config.json"), "utf-8"));

    const saved = await run("piped secret\n");
    assert.strictEqual(saved.exitCode, 0, saved.stderr.toString());
    assert.strictEqual(JSON.parse(saved.stdout.toString()).action, "password_set");
    assert.ok(!(saved.stdout.toString() + saved.stderr.toString()).includes("piped secret"));
    const config = JSON.parse(await readFile(join(pipedHome, "config.json"), "utf-8"));
    assert.ok(
      await isBearerTokenValidAsync({
        password: config.daemon.auth.password,
        token: "piped secret",
      }),
    );
  }
}, 120_000);
