import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installDaemon, daemonPaths, parseDaemonArgs, type DaemonOptions } from "./daemon";
import { run } from "./lib";

interface FakeLaunchctl {
  dir: string;
  stateDir: string;
  running(label: string): boolean;
  commands(): string[];
  env: NodeJS.ProcessEnv;
}

/** A fake launchctl (trustme/install/test/fakes/launchctl) first on PATH; state in the test's temp dir. */
function fakeLaunchctl(root: string): FakeLaunchctl {
  const dir = join(root, "fake-bin");
  const stateDir = join(root, "fake-launchctl-state");
  mkdirSync(dir, { recursive: true });
  const source = join(import.meta.dir, "test/fakes/launchctl");
  const script = join(dir, "launchctl");
  writeFileSync(script, readFileSync(source, "utf8"));
  chmodSync(script, 0o755);
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_LAUNCHCTL_DIR: stateDir };
  return {
    dir,
    stateDir,
    running: (label) => existsSync(join(stateDir, "running", label)),
    commands: () => {
      const file = join(stateDir, "commands.log");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    },
    env,
  };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "trustme-daemon-test-"));
  const fake = fakeLaunchctl(root);
  const checkout = join(root, "checkout");
  const entry = join(checkout, "trustme/daemon/main.ts");
  mkdirSync(join(checkout, "trustme/daemon"), { recursive: true });
  writeFileSync(entry, "// fake daemon entry\n");
  const home = join(root, "home");
  mkdirSync(join(home, ".bun/bin"), { recursive: true });
  const fakeBun = join(root, "fake-bun");
  writeFileSync(
    fakeBun,
    `#!/usr/bin/env bun\nif (process.argv.includes("--version")) { console.log("1.4.4"); process.exit(0); }\n`,
  );
  chmodSync(fakeBun, 0o755);
  const bunLink = join(home, ".bun/bin/bun");
  writeFileSync(bunLink, readFileSync(fakeBun, "utf8"));
  chmodSync(bunLink, 0o755);
  return { root, fake, checkout, entry, home };
}

function optionsFor(
  root: string,
  fake: FakeLaunchctl,
  checkout: string,
  home: string,
  extra: Partial<DaemonOptions> = {},
): DaemonOptions {
  return {
    root: join(root, "trustme"),
    checkout,
    entry: join(checkout, "trustme/daemon/main.ts"),
    bun: "",
    binary: "",
    hostname: "app.example.test",
    port: 3739,
    passwordFile: join(root, "trustme/daemon/password"),
    resetPassword: false,
    restart: false,
    dryRun: false,
    home,
    launchAgentsDir: join(home, "Library/LaunchAgents"),
    launchdSourceDir: join(root, "trustme/launchd"),
    running: (label) => fake.running(label),
    ...extra,
  };
}

/** The scripts spawn the real fake launchctl on PATH; this wrapper sets HOME and runs in a child? No: installDaemon
 * calls isRunning from lib.ts which invokes "launchctl" through Bun.spawnSync with process.env. Tests put the fake
 * first on PATH for the whole test process. */
describe("trustme daemon install", () => {
  test("--dry-run prints the plan and writes nothing", async () => {
    const f = fixture();
    try {
      const opts = { ...optionsFor(f.root, f.fake, f.checkout, f.home), dryRun: true };
      const result = await installDaemon(opts);
      expect(result.code).toBe(0);
      const text = result.lines.join("\\n");
      expect(text).toContain("would write ");
      expect(text).toContain("127.0.0.1:3739");
      expect(text).toContain("app.example.test");
      expect(text).toContain("launchctl bootstrap");
      expect(existsSync(opts.root)).toBe(false);
      expect(f.fake.commands().length).toBe(0);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("install writes config, password, plist and agent, starts it, and a second run is a no-op", async () => {
    const f = fixture();
    const savedPath = process.env.PATH;
    process.env.PATH = f.fake.env.PATH;
    process.env.FAKE_LAUNCHCTL_DIR = f.fake.stateDir;
    try {
      const opts = optionsFor(f.root, f.fake, f.checkout, f.home);
      const first = await installDaemon(opts);
      expect(first.code).toBe(0);
      const paths = daemonPaths(opts);
      expect(f.fake.running("com.ragokan.trustme-daemon")).toBe(true);
      const config = JSON.parse(readFileSync(paths.config, "utf8"));
      expect(config.daemon.listen).toBe("127.0.0.1:3739");
      expect(config.daemon.hostnames).toEqual(["app.example.test"]);
      expect(config.daemon.encryptedHostnames).toEqual(["app.example.test"]);
      expect(config.opencode).toEqual({ service: { mode: "external", passwordSource: "native" } });
      expect(config.daemon.auth.password).toMatch(/^\$2[aby]\$12\$/);
      const password = readFileSync(paths.password, "utf8").trim();
      expect(Bun.password.verifySync(password, config.daemon.auth.password, "bcrypt")).toBe(true);
      expect(readFileSync(paths.agentPlist, "utf8")).toBe(readFileSync(paths.plist, "utf8"));
      const plist = readFileSync(paths.agentPlist, "utf8");
      expect(plist).toContain("<key>HOORSE_HOME</key><string>" + paths.home + "</string>");
      expect(plist).toContain(
        "<key>XDG_STATE_HOME</key><string>" + join(opts.root, "opencode/state") + "</string>",
      );
      // The instance's own data folder, so the daemon's control folder is the instance's.
      expect(plist).toContain(
        "<key>XDG_DATA_HOME</key><string>" + join(opts.root, "opencode/data") + "</string>",
      );
      expect(plist).toContain(
        "<key>WorkingDirectory</key><string>" +
          join(f.checkout, "packages", "server") +
          "</string>",
      );
      expect(plist).toContain("<key>BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS</key><string>0</string>");
      expect(plist).toContain("<key>Umask</key><integer>63</integer>");
      expect(plist).toContain("<key>RunAtLoad</key><true/>");
      expect(plist).toContain("<key>KeepAlive</key><true/>");
      expect(plist).not.toContain(password);
      const lint = run(["plutil", "-lint", paths.agentPlist]);
      expect(lint.code).toBe(0);
      const before = f.fake.commands();
      const second = await installDaemon(opts);
      expect(second.code).toBe(0);
      expect(second.lines.join("\\n")).toContain("up to date");
      expect(f.fake.commands()).toEqual(before);
    } finally {
      process.env.PATH = savedPath;
      delete process.env.FAKE_LAUNCHCTL_DIR;
      rmSync(f.root, { recursive: true, force: true });
    }
  }, 30_000);

  test("--network listens in auto mode", async () => {
    const f = fixture();
    const savedPath = process.env.PATH;
    process.env.PATH = f.fake.env.PATH;
    process.env.FAKE_LAUNCHCTL_DIR = f.fake.stateDir;
    try {
      const opts = optionsFor(f.root, f.fake, f.checkout, f.home, { network: true });
      expect((await installDaemon(opts)).code).toBe(0);
      const config = JSON.parse(readFileSync(daemonPaths(opts).config, "utf8"));
      expect(config.daemon.listen).toBe("auto:3739");
      expect(config.daemon.auth.password).toMatch(/^\$2[aby]\$12\$/);
      expect(parseDaemonArgs(["--hostname", "app.example.test", "--network"], f.home).network).toBe(
        true,
      );
      expect(parseDaemonArgs(["--hostname", "app.example.test"], f.home).network).toBe(false);
    } finally {
      process.env.PATH = savedPath;
      delete process.env.FAKE_LAUNCHCTL_DIR;
      rmSync(f.root, { recursive: true, force: true });
    }
  }, 30_000);

  test("--binary runs the compiled daemon without Bun or the checkout entry", async () => {
    const f = fixture();
    const savedPath = process.env.PATH;
    process.env.PATH = f.fake.env.PATH;
    process.env.FAKE_LAUNCHCTL_DIR = f.fake.stateDir;
    try {
      const binary = join(f.root, "trustme-daemon");
      writeFileSync(binary, "#!/bin/sh\nexit 0\n");
      chmodSync(binary, 0o755);
      const parsed = parseDaemonArgs(
        ["--hostname", "app.example.test", "--binary", binary],
        f.home,
      );
      expect(parsed.binary).toBe(binary);
      const opts = optionsFor(f.root, f.fake, f.checkout, f.home, { binary });
      expect((await installDaemon(opts)).code).toBe(0);
      const plist = readFileSync(daemonPaths(opts).agentPlist, "utf8");
      expect(plist).toContain(
        "<key>ProgramArguments</key><array>\n  <string>" + binary + "</string>\n</array>",
      );
      expect(plist).not.toContain("main.ts");
      expect(plist).toContain("<key>BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS</key><string>0</string>");
      expect(run(["plutil", "-lint", daemonPaths(opts).agentPlist]).code).toBe(0);
    } finally {
      process.env.PATH = savedPath;
      delete process.env.FAKE_LAUNCHCTL_DIR;
      rmSync(f.root, { recursive: true, force: true });
    }
  }, 30_000);

  test("a changed configuration is refused while running unless --restart", async () => {
    const f = fixture();
    const savedPath = process.env.PATH;
    process.env.PATH = f.fake.env.PATH;
    process.env.FAKE_LAUNCHCTL_DIR = f.fake.stateDir;
    try {
      const opts = optionsFor(f.root, f.fake, f.checkout, f.home);
      expect((await installDaemon(opts)).code).toBe(0);
      const changed = optionsFor(f.root, f.fake, f.checkout, f.home, {
        hostname: "other.example.test",
      });
      const refused = await installDaemon(changed);
      expect(refused.code).toBe(3);
      expect(refused.lines.join("\\n")).toContain("refused");
      expect(f.fake.running("com.ragokan.trustme-daemon")).toBe(true);
      const restarted = await installDaemon({ ...changed, restart: true });
      expect(restarted.code).toBe(0);
      const config = JSON.parse(readFileSync(daemonPaths(opts).config, "utf8"));
      expect(config.daemon.encryptedHostnames).toEqual(["other.example.test"]);
      expect(f.fake.running("com.ragokan.trustme-daemon")).toBe(true);
    } finally {
      process.env.PATH = savedPath;
      delete process.env.FAKE_LAUNCHCTL_DIR;
      rmSync(f.root, { recursive: true, force: true });
    }
  }, 30_000);

  test("a bcrypt hash without its plain password file is refused unless --reset-password", async () => {
    const f = fixture();
    const savedPath = process.env.PATH;
    process.env.PATH = f.fake.env.PATH;
    process.env.FAKE_LAUNCHCTL_DIR = f.fake.stateDir;
    try {
      const opts = optionsFor(f.root, f.fake, f.checkout, f.home);
      expect((await installDaemon(opts)).code).toBe(0);
      rmSync(daemonPaths(opts).password);
      const refused = await installDaemon(opts);
      expect(refused.code).toBe(3);
      expect(refused.lines.join("\\n")).toContain("--reset-password");
      const reset = await installDaemon({ ...opts, resetPassword: true, restart: true });
      expect(reset.code).toBe(0);
      expect(existsSync(daemonPaths(opts).password)).toBe(true);
    } finally {
      process.env.PATH = savedPath;
      delete process.env.FAKE_LAUNCHCTL_DIR;
      rmSync(f.root, { recursive: true, force: true });
    }
  }, 30_000);

  test("missing daemon entry fails a real run but only warns in dry-run", async () => {
    const f = fixture();
    try {
      const opts = optionsFor(f.root, f.fake, f.checkout, f.home, {
        entry: join(f.checkout, "trustme/daemon/missing.ts"),
        dryRun: true,
      });
      const dry = await installDaemon(opts);
      expect(dry.code).toBe(0);
      expect(dry.lines.join("\\n")).toContain("track 2 delivers trustme/daemon/main.ts");
      await expect(installDaemon({ ...opts, dryRun: false })).rejects.toThrow(/not found/);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});
