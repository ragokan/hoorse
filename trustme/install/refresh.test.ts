import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRefreshArgs, refresh, type RefreshOptions } from "./refresh";
import { ciBunId, run } from "./lib";
import { fakeSmolvm } from "./test/fakes/smolvm";

interface Fixture {
  root: string;
  home: string;
  origin: string;
  clone: string;
  sha: string;
  oldSha: string;
  web: string;
  fake: { dir: string; stateDir: string; running(label: string): boolean; commands(): string[] };
  env: NodeJS.ProcessEnv;
}

const BASE_PATH = process.env.PATH ?? "";

function writeFake(source: string, dest: string): void {
  const text = readFileSync(source, "utf8").replace(/^#!.*/, `#!${process.execPath}`);
  writeFileSync(dest, text);
  chmodSync(dest, 0o755);
}

function git(args: string[], cwd: string): string {
  const result = run(["git", "-C", cwd, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A canary revision makes the checkout use the canary channel instead of Bun 1.4.4. */
function fixture(canary?: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), "trustme-refresh-test-"));
  const home = join(root, "home");
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  const clone = join(home, ".trustme/hoorse");
  const fakeDir = join(root, "fake-bin");
  const stateDir = join(root, "fake-launchctl-state");
  const cache = join(home, ".cache/hoorse");
  mkdirSync(home, { recursive: true });
  mkdirSync(fakeDir, { recursive: true });
  const bunId = canary ?? "1.4.4";
  mkdirSync(join(cache, "tools", `bun-${bunId}`), { recursive: true });
  mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
  mkdirSync(join(clone, ".."), { recursive: true });

  // A local repo standing in for ragokan/hoorse: the remote URL check accepts any ragokan/hoorse path.
  git(["init", "--bare", "-q", origin], root);
  git(["clone", "-q", origin, work], root);
  git(["checkout", "-q", "-b", "main"], work);
  git(["config", "user.email", "test@example.test"], work);
  git(["config", "user.name", "Test"], work);
  mkdirSync(join(work, "scripts"), { recursive: true });
  writeFileSync(join(work, "scripts/bun-version.txt"), canary ? "canary\n" : "1.4.4\n");
  git(["add", "."], work);
  git(["commit", "-q", "-m", "one"], work);
  const oldSha = git(["rev-parse", "HEAD"], work);
  writeFileSync(join(work, "second.txt"), "two\n");
  git(["add", "."], work);
  git(["commit", "-q", "-m", "two"], work);
  const sha = git(["rev-parse", "HEAD"], work);
  git(["push", "-q", "origin", "main"], work);
  // A clone pinned at the old commit; its origin looks like the public remote and is rewritten to the local bare repo.
  run(["git", "clone", "-q", origin, clone]);
  git(["checkout", "-q", oldSha], clone);
  git(["remote", "set-url", "origin", "https://github.com/ragokan/hoorse.git"], clone);
  git(["config", "url." + origin + ".insteadOf", "https://github.com/ragokan/hoorse.git"], clone);

  // Fake CI Bun with the version the checkout pins; the shebang is this Bun so PATH order cannot
  // make the fake call itself.
  const fakeBun = join(cache, "tools", `bun-${bunId}`, "bun");
  writeFake(join(import.meta.dir, "test/fakes/fake-bun"), fakeBun);
  if (canary) symlinkSync(`bun-${bunId}`, join(cache, "tools", "bun-canary"));
  writeFake(join(import.meta.dir, "test/fakes/launchctl"), join(fakeDir, "launchctl"));

  const web = join(root, "web-build");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "index.html"), "<html><body>trustme</body></html>\n");
  // The CI Bun is resolved under HOME (~/.cache/hoorse/tools); an inherited HOORSE_CACHE_DIR (CI jobEnv)
  // would point at the real cache instead of the fixture's fake Bun.
  const { HOORSE_CACHE_DIR: _cacheDir, ...inherited } = process.env;
  const env = {
    ...inherited,
    HOME: home,
    PATH: `${fakeDir}:${BASE_PATH}`,
    FAKE_LAUNCHCTL_DIR: stateDir,
    FAKE_BUN_LOG: join(root, "bun.log"),
    ...(canary ? { FAKE_BUN_REVISION: canary } : {}),
    GIT_TERMINAL_PROMPT: "0",
  };
  return {
    root,
    home,
    origin,
    clone,
    sha,
    oldSha,
    web,
    fake: {
      dir: fakeDir,
      stateDir,
      running: (label) => existsSync(join(stateDir, "running", label)),
      commands: () => {
        const file = join(stateDir, "commands.log");
        return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
      },
    },
    env,
  };
}

function optionsFor(f: Fixture, extra: Partial<RefreshOptions> = {}): RefreshOptions {
  return {
    checkout: f.clone,
    sha: f.sha,
    remote: "origin",
    web: f.web,
    webRoot: join(f.home, ".trustme/web"),
    root: join(f.home, ".trustme"),
    restart: false,
    dryRun: false,
    home: f.home,
    env: f.env,
    ...extra,
  };
}

describe("trustme checkout refresh", () => {
  test("--dry-run prints the plan and changes nothing", async () => {
    const f = fixture();
    try {
      const smolvm = fakeSmolvm(f.root);
      writeFileSync(
        join(f.home, ".trustme/computers.json"),
        JSON.stringify({ enabled: true, smolvm: smolvm.path }),
      );
      const result = await refresh(optionsFor(f, { dryRun: true }));
      const text = result.lines.join("\n");
      expect(result.lines.at(-1)).toBe(
        `would pull alpine:3.22 for 8 GiB computers into ${join(f.home, ".trustme/computers")}`,
      );
      expect(smolvm.calls()).toEqual([]);
      expect(result.code).toBe(0);
      expect(text).toContain("checkout " + f.clone);
      expect(text).toContain(f.sha);
      expect(text).toContain("bun install --frozen-lockfile");
      expect(text).toContain("would copy web shell");
      expect(git(["rev-parse", "HEAD"], f.clone)).toBe(f.oldSha);
      expect(existsSync(join(f.home, ".trustme/web"))).toBe(false);
      expect(existsSync(join(f.root, "bun.log"))).toBe(false);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("refuses while the daemon or instance is running unless --restart, and runs the CI Bun install", async () => {
    const f = fixture();
    try {
      // Load the daemon job in the fake launchd.
      mkdirSync(join(f.fake.stateDir, "running"), { recursive: true });
      writeFileSync(join(f.fake.stateDir, "running", "com.ragokan.trustme-daemon"), "fake");
      const refused = await refresh(optionsFor(f));
      expect(refused.code).toBe(3);
      expect(refused.lines.join("\n")).toContain("refused: com.ragokan.trustme-daemon running");
      expect(git(["rev-parse", "HEAD"], f.clone)).toBe(f.oldSha);

      // With --restart it stops the daemon, moves the checkout, installs and starts it again if its plist exists.
      writeFileSync(join(f.fake.dir, "placeholder"), "");
      const smolvm = fakeSmolvm(f.root);
      writeFileSync(
        join(f.home, ".trustme/computers.json"),
        JSON.stringify({ enabled: true, smolvm: smolvm.path }),
      );
      const restarted = await refresh(optionsFor(f, { restart: true }));
      expect(restarted.code).toBe(0);
      // Before the services start: the compiled Claude launcher (this checkout has no oc-plugin).
      const installed = restarted.lines.indexOf(`installed dependencies at ${f.sha.slice(0, 9)}`);
      expect(restarted.lines[installed + 1]).toBe(
        "claude-launcher: this oc-plugin has no compiled launcher",
      );
      // Last, once the services run again: the agents' computers' image.
      expect(restarted.lines.at(-1)).toStartWith("pulled alpine:3.22 for 8 GiB computers in ");
      expect(smolvm.calls()).toHaveLength(1);
      expect(smolvm.calls()[0]).toStartWith("machine run --image alpine:3.22 ");
      expect(restarted.lines.join("\n")).toContain(
        "installed dependencies at " + f.sha.slice(0, 9),
      );
      expect(git(["rev-parse", "HEAD"], f.clone)).toBe(f.sha);
      const bunLog = readFileSync(join(f.root, "bun.log"), "utf8");
      expect(bunLog).toContain("install --frozen-lockfile");
      expect(readFileSync(join(f.home, ".trustme/web/index.html"), "utf8")).toContain("trustme");
      expect(f.fake.running("com.ragokan.trustme-daemon")).toBe(false);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("is idempotent: a second run at the same commit reinstalls but reports already at the commit", async () => {
    const f = fixture();
    try {
      expect((await refresh(optionsFor(f))).code).toBe(0);
      const again = await refresh(optionsFor(f));
      expect(again.code).toBe(0);
      expect(again.lines.join("\n")).toContain("already at the requested commit");
      expect(git(["rev-parse", "HEAD"], f.clone)).toBe(f.sha);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("refuses a dirty checkout and a malformed SHA", async () => {
    const f = fixture();
    try {
      writeFileSync(join(f.clone, "uncommitted.txt"), "x\n");
      const dirty = await refresh(optionsFor(f));
      expect(dirty.code).toBe(3);
      expect(dirty.lines.join("\n")).toContain("uncommitted changes");
      rmSync(join(f.clone, "uncommitted.txt"));
      const bad = await refresh(optionsFor(f, { sha: "not-a-sha" }));
      expect(bad.code).toBe(2);
      expect(bad.lines.join("\n")).toContain("40-character hex");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("refuses a checkout whose remote is not ragokan/hoorse and reports a missing CI Bun", async () => {
    const f = fixture();
    try {
      git(["config", "--unset", "url." + f.origin + ".insteadOf"], f.clone);
      git(["remote", "set-url", "origin", "https://example.test/other/repo.git"], f.clone);
      const wrong = await refresh(optionsFor(f));
      expect(wrong.code).toBe(1);
      expect(wrong.lines.join("\n")).toContain("not ragokan/hoorse");
      git(["remote", "set-url", "origin", "https://github.com/ragokan/hoorse.git"], f.clone);
      git(
        ["config", "url." + f.origin + ".insteadOf", "https://github.com/ragokan/hoorse.git"],
        f.clone,
      );
      // Patch HOME so the CI cache under the real home is not consulted.
      const missing = await refresh({ ...optionsFor(f), home: join(f.root, "empty-home") });
      expect(missing.code).toBe(1);
      expect(missing.lines.join("\n")).toContain("CI Bun 1.4.4 is not installed");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("a checkout on the canary channel resolves the installed canary by its revision", async () => {
    const revision = "1.5.0-canary.9+abc1234";
    const f = fixture(revision);
    try {
      expect(ciBunId("canary", f.env)).toBe(revision);
      const planned = await refresh(optionsFor(f, { dryRun: true }));
      expect(planned.code).toBe(0);
      expect(planned.lines.join("\n")).toContain(`(${revision})`);
      expect((await refresh(optionsFor(f))).code).toBe(0);
      expect(readFileSync(join(f.root, "bun.log"), "utf8")).toContain("install --frozen-lockfile");
      // A build whose revision does not match its cache directory is not the installed canary.
      const wrong = await refresh({
        ...optionsFor(f),
        env: { ...f.env, FAKE_BUN_REVISION: "1.5.0-canary.10+def5678" },
      });
      expect(wrong.code).toBe(1);
      expect(wrong.lines.join("\n")).toContain("CI Bun canary is not installed");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("a daemon agent that runs the compiled binary gets one for the new checkout before the services start", async () => {
    const f = fixture();
    try {
      const root = join(f.home, ".trustme");
      const binary = join(root, "bin/trustme-daemon");
      const prebuilt = join(f.root, "signed-daemon");
      writeFileSync(prebuilt, "signed-elsewhere");
      const smolvm = fakeSmolvm(f.root);
      mkdirSync(root, { recursive: true });
      writeFileSync(
        join(root, "computers.json"),
        JSON.stringify({ enabled: true, smolvm: smolvm.path }),
      );
      const plist = join(f.home, "Library/LaunchAgents/com.ragokan.trustme-daemon.plist");
      writeFileSync(
        plist,
        `<key>Label</key><string>com.ragokan.trustme-daemon</string>\n<array>\n  <string>${binary}</string>\n</array>\n`,
      );

      // A plan names the step and writes nothing.
      const planned = await refresh(optionsFor(f, { dryRun: true, daemonBinary: prebuilt }));
      expect(planned.lines).toContain(`would copy ${prebuilt} to ${binary}`);
      expect(existsSync(binary)).toBe(false);

      const result = await refresh(optionsFor(f, { daemonBinary: prebuilt }));
      expect(result.code).toBe(0);
      expect(readFileSync(binary, "utf8")).toBe("signed-elsewhere");
      // After the install and the launcher, before the web shell and the services.
      const installed = result.lines.indexOf(`installed dependencies at ${f.sha.slice(0, 9)}`);
      expect(result.lines[installed + 2]).toBe(
        `copied the Trustme daemon from ${prebuilt} to ${binary}`,
      );

      // Without a prebuilt file the CI Bun builds it; a Bun that makes none stops the refresh, services restarted.
      rmSync(binary);
      git(["checkout", "-q", f.oldSha], f.clone);
      await expect(refresh(optionsFor(f, { restart: true }))).rejects.toThrow(
        "the Trustme daemon was not built: the build failed (exit 0)",
      );
      expect(readFileSync(join(f.root, "bun.log"), "utf8")).toContain(
        "scripts/build-binaries.ts --only=trustme --ad-hoc",
      );
      expect(f.fake.running("com.ragokan.trustme-daemon")).toBe(true);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("a daemon agent that runs from source needs no binary, and says so for --daemon-binary", async () => {
    const f = fixture();
    try {
      const root = join(f.home, ".trustme");
      const plist = join(f.home, "Library/LaunchAgents/com.ragokan.trustme-daemon.plist");
      writeFileSync(
        plist,
        "<key>Label</key><string>com.ragokan.trustme-daemon</string>\n<array><string>/bun</string><string>main.ts</string></array>\n",
      );
      const smolvm = fakeSmolvm(f.root);
      mkdirSync(root, { recursive: true });
      writeFileSync(
        join(root, "computers.json"),
        JSON.stringify({ enabled: true, smolvm: smolvm.path }),
      );
      const prebuilt = join(f.root, "signed-daemon");
      writeFileSync(prebuilt, "x");
      const plain = await refresh(optionsFor(f));
      expect(plain.lines.join("\n")).not.toContain("daemon");
      const given = await refresh(optionsFor(f, { daemonBinary: prebuilt }));
      expect(given.lines.join("\n")).toContain(
        `--daemon-binary ignored: ${plist} does not run ${join(root, "bin/trustme-daemon")}`,
      );
      expect(existsSync(join(root, "bin"))).toBe(false);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("parseRefreshArgs defaults to ~/.trustme", () => {
    const options = parseRefreshArgs(["--sha", "a".repeat(40), "--dry-run"], "/Users/alex");
    expect(options.checkout).toBe("/Users/alex/.trustme/hoorse");
    expect(options.webRoot).toBe("/Users/alex/.trustme/web");
    expect(options.root).toBe("/Users/alex/.trustme");
    expect(options.remote).toBe("origin");
    expect(options.dryRun).toBe(true);
    expect(options.daemonBinary).toBeUndefined();
    expect(
      parseRefreshArgs(["--sha", "a".repeat(40), "--daemon-binary", "/opt/d"], "/Users/alex")
        .daemonBinary,
    ).toBe("/opt/d");
  });
});
