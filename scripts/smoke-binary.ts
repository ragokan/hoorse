import assert from "node:assert/strict";
import { chmod, copyFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DaemonClient } from "@hoorse/client/internal/daemon-client";
import { getPidLockInfo } from "../packages/server/src/server/pid-lock.ts";
import { stopDaemonInstance } from "../packages/server/src/server/daemon-instance.ts";
import { version } from "../package.json";
import { OPENCODE_SERVER_PORT } from "../packages/server/src/opencode-service/external.ts";

/** A loopback port nothing listens on: bound, then released. */
async function closedLoopbackPort(): Promise<number> {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = server.port;
  server.stop(true);
  return port;
}

/** Runs a command and collects what it printed and how it exited. */
async function collect(
  argv: string[],
  options: { env?: Record<string, string | undefined>; cwd?: string } = {},
) {
  const child = Bun.spawn(argv, { ...options, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

/** Remove the isolated home even when closing a client or stopping its daemon fails. */
export async function cleanupSmokeRoot(
  directory: string,
  stop: () => Promise<void>,
): Promise<void> {
  try {
    await stop();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Fails unless `binary` was compiled with `--disallow-code-generation-from-strings=strict`.
 *
 * The binary starts and runs without the flag, so a build that dropped it passes every other
 * check. Observe it by what it forbids: with the flag, Bun refuses a `--preload` file from
 * BUN_OPTIONS and exits with an EvalError before the program starts; without it, the file runs.
 * (`BUN_BE_BUN=1` skips the embedded flags, and nothing the CLI prints shows its execArgv.)
 */
export async function assertRefusesCodeGeneration(
  binary: string,
  directory: string,
  env: Record<string, string | undefined>,
): Promise<void> {
  const preload = path.join(directory, "preload.js");
  const marker = path.join(directory, "preload-ran");
  await Bun.write(
    preload,
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`,
    {
      createPath: false,
    },
  );
  const { stdout, stderr, code } = await collect([binary, "--version"], {
    env: { ...env, BUN_OPTIONS: `--preload=${preload}` },
    cwd: directory,
  });
  const ran = await Bun.file(marker).exists();
  assert.ok(
    !ran,
    `${binary} ran a --preload file from BUN_OPTIONS: build it with --compile-exec-argv=--disallow-code-generation-from-strings=strict`,
  );
  assert.notEqual(code, 0, `a refused --preload file should stop the binary: ${stdout}`);
  assert.match(stderr, /Code generation from strings disallowed/);
}

/**
 * Installed as `hoorse-beta` (a copy, as UPDATE.md installs it), the same binary defaults to the
 * beta's home, ignores the production HOORSE_HOME a shell exports, refuses production's launchd
 * agent, and starts the beta's config.json from production's without its secrets.
 */
async function assertBetaInstallName(
  binary: string,
  directory: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const beta = path.join(directory, "beta-bin", "hoorse-beta");
  await mkdir(path.dirname(beta));
  await copyFile(binary, beta);
  const userHome = env.HOME!;
  const betaHome = path.join(userHome, ".hoorse-beta");
  const productionHome = path.join(userHome, ".hoorse");
  const run = (args: string[]) => collect([beta, ...args, "--json"], { env, cwd: directory });
  const refused = await run(["daemon", "service", "--binary", beta, "--home", betaHome]);
  assert.notEqual(
    refused.code,
    0,
    `hoorse-beta daemon service should be refused: ${refused.stdout}`,
  );
  assert.match(refused.stderr, /BETA_REFUSED|hoorse-beta has no daemon service/);
  await mkdir(productionHome);
  const production = JSON.stringify({
    version: 1,
    daemon: {
      listen: "auto:3737",
      encryptedHostnames: ["hoorse.example.test"],
      auth: { password: `$2b$10$${"a".repeat(53)}` },
    },
    opencode: { service: { mode: "external", url: "http://127.0.0.1:4096" } },
  });
  await Bun.write(path.join(productionHome, "config.json"), production, { createPath: false });
  // HOORSE_HOME names production's home here; the beta's first write lands in its own.
  const edit = await run(["daemon", "config", "set", "log.level", "info"]);
  assert.equal(edit.code, 0, `hoorse-beta daemon config set: ${edit.stderr}\n${edit.stdout}`);
  assert.deepEqual(JSON.parse(await Bun.file(path.join(betaHome, "config.json")).text()), {
    version: 1,
    daemon: { listen: "127.0.0.1:3738" },
    opencode: {
      service: { mode: "external", url: "http://127.0.0.1:4096", passwordSource: "native" },
    },
    log: { level: "info" },
  });
  assert.equal(await Bun.file(path.join(productionHome, "config.json")).text(), production);
}

async function main(): Promise<void> {
  const binary = path.resolve(
    process.argv[2] ?? `artifacts/hoorse-${process.platform}-${process.arch}`,
  );
  const root = await mkdtemp(path.join(tmpdir(), "hoorse-compiled-smoke-"));
  const home = path.join(root, "daemon");
  const userHome = path.join(root, "user");
  // The same build installed as `hoorse-beta`, the beta's name, with a home of its own.
  const betaBinary = path.join(root, "bin", "hoorse-beta");
  const betaHome = path.join(root, "beta");
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(
      ["LANG", "LC_ALL", "LC_CTYPE", "TERM"].flatMap((key) => {
        const value = process.env[key];
        return value === undefined ? [] : [[key, value]];
      }),
    ),
    HOME: userHome,
    TMPDIR: root,
    HOORSE_HOME: home,
    XDG_CONFIG_HOME: path.join(home, "xdg-config"),
    XDG_DATA_HOME: path.join(home, "xdg-data"),
    XDG_STATE_HOME: path.join(home, "xdg-state"),
    XDG_CACHE_HOME: path.join(home, "xdg-cache"),
    HOORSE_NODE_ENV: "development",
    PATH: "/usr/bin:/bin",
  };
  await mkdir(home);
  await mkdir(userHome);
  // The smoke runs without OpenCode. Left to its default, the daemon would look for the owner's
  // service on its port, so it names a closed loopback URL, with a password so it reads no native
  // registration either.
  const openCodeUrl = `http://127.0.0.1:${await closedLoopbackPort()}`;
  await Bun.write(
    path.join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen: "127.0.0.1:0" },
      opencode: { service: { mode: "external", url: openCodeUrl, password: "smoke-no-opencode" } },
    }),
    { createPath: false },
  );

  const spawnCli = (executable: string, args: string[]) =>
    collect([executable, ...args], { env, cwd: root });

  async function cli(args: string[], executable = binary): Promise<string> {
    const { stdout, stderr, code } = await spawnCli(executable, args);
    assert.equal(code, 0, `${args.join(" ")}: ${stderr}\n${stdout}`);
    return stdout.trim();
  }

  async function plutil(args: string[]): Promise<string> {
    const { stdout, stderr, code } = await collect(["/usr/bin/plutil", ...args]);
    assert.equal(code, 0, `plutil ${args.join(" ")}: ${stderr}\n${stdout}`);
    return stdout;
  }

  // A daemon reads its name from the binary it runs as, never from its environment. Installed as
  // `hoorse-beta`, the build's daemon refuses a tunnel with no password and names the beta's
  // commands in daemon.log, and the beta's status repeats them.
  async function assertBetaRefusalAdvice(): Promise<void> {
    await mkdir(path.dirname(betaBinary));
    await mkdir(betaHome);
    await copyFile(binary, betaBinary);
    await chmod(betaBinary, 0o755);
    await Bun.write(
      path.join(betaHome, "config.json"),
      JSON.stringify({
        version: 1,
        daemon: { listen: "127.0.0.1:0", encryptedHostnames: ["hoorse.example.test"] },
        opencode: { service: { mode: "external", url: openCodeUrl, passwordSource: "native" } },
      }),
      { createPath: false },
    );
    const start = await spawnCli(betaBinary, [
      "daemon",
      "start",
      "--home",
      betaHome,
      "--timeout",
      "30",
    ]);
    assert.notEqual(start.code, 0, `a refused start should fail: ${start.stdout}`);
    assert.equal(await getPidLockInfo(betaHome), null);
    const advice = `\`hoorse-beta daemon set-password --home ${betaHome}\``;
    // The daemon describes its own refusal into daemon.log, so this is the daemon's identity.
    const log = await Bun.file(path.join(betaHome, "daemon.log")).text();
    assert.ok(log.includes(advice), log.slice(-2_000));
    assert.ok(!log.includes("`hoorse daemon set-password"), log.slice(-2_000));
    const status = JSON.parse(
      await cli(["daemon", "status", "--home", betaHome, "--json"], betaBinary),
    );
    assert.ok(String(status.lastStartFailure).includes(advice), status.lastStartFailure);
  }

  let raw: DaemonClient | undefined;
  try {
    assert.equal(await cli(["--version"]), version);
    await assertRefusesCodeGeneration(binary, root, env);
    // launchd reads the printed agent as a property list, so parse it the same way.
    const plist = path.join(root, "hoorse.plist");
    await Bun.write(
      plist,
      `${await cli(["daemon", "service", "--binary", binary, "--home", home])}\n`,
      { createPath: false },
    );
    await plutil(["-lint", plist]);
    const agent = JSON.parse(await plutil(["-convert", "json", "-o", "-", plist]));
    assert.equal(agent.Label, "com.ragokan.hoorse.daemon");
    assert.deepEqual(agent.ProgramArguments.slice(0, 2), ["/bin/bash", "-c"]);
    assert.match(agent.ProgramArguments[2], /exec "\$0" daemon run --home "\$1"/);
    assert.deepEqual(agent.ProgramArguments.slice(3), [binary, home]);
    assert.deepEqual(agent.EnvironmentVariables, {
      PATH: env.PATH,
      BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS: "0",
    });
    const started = JSON.parse(
      await cli(["daemon", "start", "--home", home, "--timeout", "30", "--json"]),
    );
    assert.equal(started.action, "started");
    const instance = await getPidLockInfo(home);
    assert.equal(instance?.pid, started.pid);
    assert.match(started.listen, /^127\.0\.0\.1:[1-9]\d*$/);
    const url = `ws://${started.listen}/ws`;
    raw = new DaemonClient({ url, clientId: "compiled-smoke-raw" });
    await raw.connect();
    assert.equal(raw.getLastServerInfoMessage()?.version, version);
    assert.deepEqual((await raw.getDaemonConfig()).config.hostnames, []);
    // Listings are OpenCode's fs.list; with no OpenCode the compiled daemon refuses by name.
    await assert.rejects(raw.listDirectory(root, "."), /OpenCode is unavailable/);
    const http = `http://${started.listen}`;
    for (const route of ["/", "/index.html", "/h/missing"])
      assert.equal((await fetch(http + route)).status, 404);
    assert.equal((await fetch(http + "/api/health")).status, 200);
    assert.equal((await fetch(http + "/mcp/agents", { method: "POST" })).status, 404);
    const content = "compiled-download-ok\n";
    await Bun.write(path.join(root, "download.txt"), content, { createPath: false });
    const download = await raw.requestDownloadToken(root, "download.txt");
    assert.equal(download.error, null);
    assert.equal(
      await (await fetch(`${http}/api/files/download?token=${download.token}`)).text(),
      content,
    );
    await raw.close();
    raw = undefined;
    const stopped = JSON.parse(await cli(["daemon", "stop", "--home", home, "--json"]));
    assert.equal(stopped.action, "stopped");
    assert.equal(await getPidLockInfo(home), null);
    const daemonLog = await Bun.file(path.join(home, "daemon.log")).text();
    assert.ok(
      !daemonLog.includes(String(OPENCODE_SERVER_PORT)),
      `the smoke daemon looked at the default OpenCode port: ${daemonLog.slice(-2_000)}`,
    );
    await assertBetaRefusalAdvice();
    await assertBetaInstallName(binary, root, env);
    process.stdout.write(
      `PASS ${process.platform}-${process.arch}: version, strict code generation, service output, CLI lifecycle, client hosts/config, OpenCode-less listing refusal, HTTP/downloads, beta refusal advice, beta install name\n`,
    );
  } catch (error) {
    const log = await Bun.file(path.join(home, "daemon.log"))
      .text()
      .catch(() => "");
    process.stderr.write(log.split("\n").slice(-35).join("\n") + "\n");
    throw error;
  } finally {
    await cleanupSmokeRoot(root, async () => {
      try {
        await raw?.close();
      } finally {
        for (const daemonHome of [home, betaHome]) {
          const instance = await getPidLockInfo(daemonHome);
          if (instance) await stopDaemonInstance(daemonHome, { instance, force: true });
        }
      }
    });
  }
}

if (import.meta.main) await main();
