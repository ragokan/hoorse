import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { startDevDaemon } from "../test-utils/dev-daemon";
import { runGroup } from "../test-utils/process-groups";

const repoRoot = join(import.meta.dirname, "..");

// A fake Bun runner stands in for the command each dev script ends with and reports the address the
// daemon or the app was given. 3737 belongs to the production Hoorse listener.
async function runDevCommand(command, environment = {}) {
  const fakeBin = mkdtempSync(join(tmpdir(), "hoorse-dev-bun-"));
  const home = mkdtempSync(join(tmpdir(), "hoorse-dev-home-"));
  try {
    writeFileSync(
      join(fakeBin, "bun"),
      '#!/bin/sh\necho "listen=$HOORSE_LISTEN endpoint=$EXPO_PUBLIC_LOCAL_DAEMON"\n',
      { mode: 0o755 },
    );
    const env = { ...process.env };
    for (const name of [
      "HOORSE_LISTEN",
      "HOORSE_DEV_SEED_HOME",
      "HOORSE_DEV_DAEMON_ENDPOINT",
      "EXPO_PUBLIC_LOCAL_DAEMON",
    ]) {
      delete env[name];
    }
    Object.assign(env, environment, {
      HOORSE_HOME: home,
      PATH: `${fakeBin}:${process.env.PATH}`,
    });
    const result = await runGroup(["sh", "-c", command], { cwd: repoRoot, env });
    assert.equal(result.status, 0, `${command} failed: ${result.stderr}`);
    return result.stdout.split("\n").filter((line) => line.startsWith("listen="));
  } finally {
    rmSync(fakeBin, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

test("dev scripts start the daemon on 127.0.0.1:6869", { timeout: 60_000 }, async () => {
  const { scripts } = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
  const daemon = "listen=127.0.0.1:6869 endpoint=";

  assert.deepEqual(await runDevCommand(scripts["dev:server"]), [daemon]);
  assert.deepEqual(await runDevCommand("./scripts/dev-daemon.sh"), [daemon]);
});

test("dev scripts listen where HOORSE_LISTEN says", { timeout: 60_000 }, async () => {
  const listen = { HOORSE_LISTEN: "127.0.0.1:7001" };
  const daemon = "listen=127.0.0.1:7001 endpoint=";

  assert.deepEqual(await runDevCommand("./scripts/dev-daemon.sh", listen), [daemon]);
});

test(
  "the dev daemon endpoint maps IPv4 loopback listens to 127.0.0.1",
  { timeout: 60_000 },
  async () => {
    const resolve = async (environment) => {
      const result = await runGroup(
        [
          "bash",
          "-c",
          'source "$1"; resolve_dev_daemon_endpoint',
          "fixture",
          join(repoRoot, "scripts/dev-home.sh"),
        ],
        {
          env: {
            ...process.env,
            HOORSE_DEV_DAEMON_ENDPOINT: "",
            ...environment,
          },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };

    assert.equal(await resolve({ HOORSE_LISTEN: "0.0.0.0:7001" }), "127.0.0.1:7001");
    assert.equal(await resolve({ HOORSE_LISTEN: "127.0.0.1:7002" }), "127.0.0.1:7002");
    assert.equal(
      await resolve({
        HOORSE_LISTEN: "127.0.0.1:7002",
        HOORSE_DEV_DAEMON_ENDPOINT: "localhost:7003",
      }),
      "localhost:7003",
    );
  },
);

test(
  "a symlinked seed config stays independent when the dev launcher configures its listener",
  { timeout: 60_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "hoorse-seed-link-"));
    const source = join(root, "source");
    const target = join(root, "target");
    const original = JSON.stringify({
      version: 1,
      daemon: { listen: "127.0.0.1:3737", cors: { allowedOrigins: ["https://trusted"] } },
    });
    try {
      mkdirSync(source);
      writeFileSync(join(root, "settings.json"), original);
      symlinkSync("../settings.json", join(source, "config.json"));
      const result = await runGroup(
        [
          "bash",
          "-c",
          'source "$1"; configure_dev_hoorse_home',
          "fixture",
          join(repoRoot, "scripts/dev-home.sh"),
        ],
        {
          env: {
            ...process.env,
            HOORSE_HOME: target,
            HOORSE_DEV_SEED_HOME: source,
            HOORSE_DEV_RESET_HOME: "0",
            HOORSE_LISTEN: "127.0.0.1:7001",
          },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        readFileSync(join(root, "settings.json"), "utf8"),
        original,
        "seeding must not write through to the source config",
      );
      assert.equal(lstatSync(join(target, "config.json")).isSymbolicLink(), false);
      assert.deepEqual(JSON.parse(readFileSync(join(target, "config.json"), "utf8")).daemon, {
        listen: "127.0.0.1:7001",
        cors: { allowedOrigins: ["*"] },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "the dev seed preserves an occupied home, resets only on request and skips its own source",
  { timeout: 60_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "hoorse-seed-policy-"));
    const source = join(root, "source");
    const target = join(root, "target");
    mkdirSync(source);
    writeFileSync(join(source, "config.json"), '{"version":1,"generation":1}');
    writeFileSync(join(source, "retired-session.json"), "{}");
    const run = async (seed = source, reset = "0") => {
      const env = {
        ...process.env,
        HOORSE_HOME: target,
        HOORSE_DEV_SEED_HOME: seed,
        HOORSE_DEV_RESET_HOME: reset,
        HOORSE_LISTEN: "",
      };
      const result = await runGroup(
        [
          "bash",
          "-c",
          'source "$1"; configure_dev_hoorse_home',
          "fixture",
          join(repoRoot, "scripts/dev-home.sh"),
        ],
        { env },
      );
      assert.equal(result.status, 0, result.stderr);
    };
    try {
      await run();
      assert.deepEqual(readdirSync(target), ["config.json"]);
      writeFileSync(join(target, "owned"), "keep");
      writeFileSync(join(source, "config.json"), '{"version":1,"generation":2}');
      await run();
      assert.equal(JSON.parse(readFileSync(join(target, "config.json"))).generation, 1);
      assert.equal(readFileSync(join(target, "owned"), "utf8"), "keep");
      await run(source, "1");
      assert.deepEqual(readdirSync(target), ["config.json"]);
      assert.equal(JSON.parse(readFileSync(join(target, "config.json"))).generation, 2);
      await run(target, "1");
      assert.equal(JSON.parse(readFileSync(join(target, "config.json"))).generation, 2);
      await run(join(root, "missing"), "1");
      assert.equal(JSON.parse(readFileSync(join(target, "config.json"))).generation, 2);
      rmSync(join(source, "config.json"));
      await run(source, "1");
      assert.deepEqual(readdirSync(target), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "the dev daemon boots from an empty home on an ephemeral loopback port",
  { timeout: 90_000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), "hoorse-empty-dev-"));
    assert.deepEqual(readdirSync(home), []);
    const { child, output: read } = await startDevDaemon(repoRoot, home);
    try {
      let listen;
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        try {
          listen = JSON.parse(await readFile(join(home, "hoorse.pid"), "utf8")).listen;
        } catch {
          /* Startup has not written its lock yet. */
        }
        if (listen && !listen.endsWith(":0")) break;
        if (child.owner.exitCode !== null) throw new Error(read());
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.match(listen ?? "", /^127\.0\.0\.1:[1-9]\d*$/, read());
      assert.ok(![6868, 6869, 3737].includes(Number(listen.split(":")[1])));
      const response = await fetch(`http://${listen}/api/health`);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).status, "ok");
    } finally {
      await child.stop();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test(
  "the dev daemon a test starts ends within seconds when its runner is SIGKILLed",
  { timeout: 90_000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), "hoorse-empty-dev-"));
    const helper = pathToFileURL(join(repoRoot, "test-utils/dev-daemon.ts")).href;
    const runner = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import { startDevDaemon } from ${JSON.stringify(helper)}; const d = await startDevDaemon(${JSON.stringify(repoRoot)}, ${JSON.stringify(home)}); process.stdout.write(d.child.pid + "\\n"); setInterval(() => {}, 1000);`,
      ],
      { stdout: "pipe", stderr: "inherit" },
    );
    let pid = 0;
    try {
      pid = Number(new TextDecoder().decode((await runner.stdout.getReader().read()).value).trim());
      assert.ok(pid > 1);
      // The daemon is up, so the group has the runner and the daemon.
      for (let i = 0; i < 2400 && !existsSync(join(home, "hoorse.pid")); i++)
        await new Promise((resolve) => setTimeout(resolve, 25));
      assert.ok(existsSync(join(home, "hoorse.pid")));
      runner.kill("SIGKILL");
      await runner.exited;
      const gone = () => {
        try {
          process.kill(-pid, 0);
          return false;
        } catch {
          return true;
        }
      };
      for (let i = 0; i < 1200 && !gone(); i++)
        await new Promise((resolve) => setTimeout(resolve, 25));
      assert.ok(gone(), "the runner's group is still alive 30 s after its test runner was killed");
    } finally {
      if (pid > 1)
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
      rmSync(home, { recursive: true, force: true });
    }
  },
);
