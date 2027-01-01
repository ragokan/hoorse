// update.sh on a made-up host in a temporary folder: a small checkout with two commits, and stand-ins for launchctl,
// codesign, curl and sleep. Nothing here reaches a real service.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { instanceFiles } from "../instance/config";
import { run } from "./lib";

const OPENCODE = "com.ragokan.trustme-opencode";
const DAEMON = "com.ragokan.trustme-daemon";

// Every step is a process of its own.
setDefaultTimeout(60_000);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function until(done: () => boolean) {
  for (const end = Date.now() + 30_000; !done(); await Bun.sleep(20))
    if (Date.now() > end) throw new Error("It never came to that");
}

function put(file: string, text: string, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
  chmodSync(file, mode);
}

/** A program that answers --version as OpenCode does. */
const openCode = (file: string, version: string) =>
  put(file, `#!/bin/sh\necho "opencode v${version}"\n`, 0o755);

/** A host that runs `old`; `next` is the commit to go to. What each start of OpenCode found is in `starts()`. */
function host(broken: { plugin?: true; config?: true; moves?: true; real?: true } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "trustme-update-")));
  roots.push(home);
  const root = join(home, ".trustme");
  const checkout = join(root, "hoorse");
  const configFile = join(root, "opencode/config/opencode/opencode.json");
  const state = join(home, "state");
  const bin = join(home, "bin");
  const log = join(home, "events.log");
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    TMPDIR: home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) => {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    const result = run(["git", "-C", checkout, ...identity, ...args], { env });
    if (result.code !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };

  // The checkout: each commit's plugin and the config its bootstrap.ts writes carry the commit's name.
  const repo = join(import.meta.dir, "../..");
  const commit = (name: string, plugin: string, bootstrap?: string) => {
    if (bootstrap === undefined)
      for (const part of ["trustme", "packages/oc-plugin/src", "packages/oc-plugin/package.json"])
        cpSync(join(repo, part), join(checkout, part), {
          recursive: true,
          filter: (file) => !/node_modules|\.test\.ts$/.test(file),
        });
    const version = "packages/oc-plugin/src/opencode-version.ts";
    put(join(checkout, version), readFileSync(join(repo, version), "utf8"));
    put(join(checkout, "scripts/bun-version.txt"), "9.9.9\n");
    put(join(checkout, "packages/oc-plugin/src/index.ts"), "export {};\n");
    put(join(checkout, "trustme/opencode-plugin/src/index.ts"), plugin);
    put(
      join(checkout, "trustme/install/precheck.ts"),
      `import { existsSync } from "node:fs";\nprocess.exit(existsSync(${JSON.stringify(join(home, "busy"))}) ? 3 : 0);\n`,
    );
    if (bootstrap !== undefined) put(join(checkout, "trustme/install/bootstrap.ts"), bootstrap);
    put(join(checkout, "name"), name);
    git("add", "-A");
    git("commit", "-qm", name);
    return git("rev-parse", "HEAD");
  };
  mkdirSync(checkout, { recursive: true });
  git("init", "-q", "-b", "main");
  const old = commit("old", "export {};\n", "");
  const agent = join(home, "Library/LaunchAgents", `${OPENCODE}.plist`);
  const next = commit(
    "next",
    broken.plugin ? 'throw new Error("broken");\n' : "export {};\n",
    broken.real
      ? undefined
      : `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
if (process.argv.includes("--dry-run")) process.exit(0);
const up = Bun.spawnSync(["launchctl", "print", "gui/0/${OPENCODE}"]).exitCode === 0;
appendFileSync(${JSON.stringify(log)}, up ? "launcher, with OpenCode running\\n" : "config\\n");
while (up && existsSync(${JSON.stringify(join(home, "hold-launcher"))})) await Bun.sleep(20);
if (up) process.exit(3);
while (existsSync(${JSON.stringify(join(home, "hold-bootstrap"))})) await Bun.sleep(20);
writeFileSync(${JSON.stringify(configFile)}, JSON.stringify({ from: "next", apiKey: "secret" }, null, 1));
${broken.config ? "process.exit(1);" : ""}
const agent = ${JSON.stringify(agent)};
if (${broken.moves === true}) writeFileSync(agent, readFileSync(agent, "utf8").replace("opencode-aot", "opencode"));
process.exit(Bun.spawnSync(["launchctl", "bootstrap", "gui/0", ${JSON.stringify(agent)}]).exitCode);
`,
  );
  git("checkout", "-q", "--detach", old);

  // The host's own files.
  put(configFile, JSON.stringify({ from: "old", apiKey: "secret" }, null, 1));
  put(join(root, "opencode/config/opencode/service.json"), "{}");
  put(
    join(root, "opencode/state/opencode/service.json"),
    JSON.stringify({ url: "http://instance", password: "p" }),
  );
  const aot = join(root, "opencode/bin/opencode-aot");
  openCode(aot, "2.7.0");
  openCode(join(root, "opencode/bin/opencode"), "2.6.3");
  put(
    agent,
    `<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>${OPENCODE}</string><key>ProgramArguments</key><array><string>${aot}</string></array></dict></plist>`,
  );
  if (broken.real) {
    const files = instanceFiles({
      root,
      checkout,
      ocPlugin: join(checkout, "packages/oc-plugin"),
      opencode: aot,
      path: [
        dirname(aot),
        join(home, ".local/bin"),
        join(home, ".bun/bin"),
        join(home, ".cargo/bin"),
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ].join(":"),
      password: "hush-1",
      neon: { apiKey: "hush-2" },
    });
    put(join(root, "providers.json"), JSON.stringify({ google: { apiKey: "hush-2" } }));
    for (const [file, text] of Object.entries(files))
      put(file, text.replace('"todo": true', '"todo": false').replace(">WARN<", ">DEBUG<"));
    cpSync(join(root, "launchd", `${OPENCODE}.plist`), agent);
  }
  put(join(root, "bin/trustme-daemon"), "old daemon", 0o755);
  put(join(root, "web/index.html"), "old");
  put(join(root, "web/sw.js"), "old");
  put(join(root, "daemon/agents.json"), "{}");
  put(join(home, "new/web/index.html"), "next");
  put(join(home, "new/web/sw.js"), "next");
  put(join(home, "new/daemon"), "next daemon", 0o755);

  // The stand-ins.
  const real = readFileSync(join(import.meta.dir, "test/fakes/launchctl"), "utf8");
  put(join(home, "launchctl.ts"), real);
  const script = (name: string, text: string) => put(join(bin, name), `#!/bin/sh\n${text}`, 0o755);
  script(
    "launchctl",
    `FAKE_LAUNCHCTL_DIR=${state} ${process.execPath} ${home}/launchctl.ts "$@" || exit $?
case "$1" in bootstrap)
  if [ -e ${home}/starts ]; then cp ${home}/starts ${state}/program
  else plutil -extract ProgramArguments.0 raw -o ${state}/program "$3"; fi
  echo "start: checkout $(cat ${checkout}/name), config $(jq -r .from ${configFile})" >>${log} ;; esac\n`,
  );
  script(
    "codesign",
    `for file; do :; done\n[ "$1" = --verify ] || { grep -q daemon "$file" && echo "designated => us"; }\n`,
  );
  script("sleep", "exit 0\n");
  put(join(state, "program"), aot);
  script("lsof", `echo "p4242\nftxt\nn$(cat ${state}/program)"\n`);
  script(
    "curl",
    `for url; do :; done
grep -q broken ${root}/bin/trustme-daemon && broken=1
case "$url" in
  *3739/api/health) printf "\${broken:+500}"; [ -n "$broken" ] || printf 200 ;;
  *3739/api/status) printf 401 ;;
  *) echo "{\\"version\\":\\"$("$(cat ${state}/program)" --version | sed 's/.* v//')\\"}" ;;
esac\n`,
  );
  put(
    join(home, ".cache/hoorse/tools/bun-9.9.9/bun"),
    `#!/bin/sh
case "$1" in
  install)
    : >${home}/installing
    while [ -e ${home}/hold-install ]; do /bin/sleep 0.05; done
    [ ! -e ${home}/no-install ]; exit ;;
  run) exit 0 ;;
  -e)
    n=1; while [ -e ${home}/loading-$n ]; do n=$((n + 1)); done
    : >${home}/loading-$n
    while [ -e ${home}/hold-load ] && [ ! -e ${home}/loaded-$n ]; do /bin/sleep 0.05; done ;;
esac
exec ${process.execPath} "$@"\n`,
    0o755,
  );
  for (const label of [OPENCODE, DAEMON]) put(join(state, "running", label), "1");

  /** The build's folder names its commit and has the sums of its files. */
  const pack = () => {
    put(join(home, "new/commit"), next);
    const sums = "find . -type f ! -name SHA256SUMS -print0 | xargs -0 shasum -a 256 >SHA256SUMS";
    if (run(["sh", "-c", sums], { cwd: join(home, "new"), env }).code !== 0) throw new Error(sums);
  };
  pack();

  const command = (mode: string, more: string[]) => {
    const files = ["--web", join(home, "new/web"), "--daemon", join(home, "new/daemon")];
    const file = join(import.meta.dir, "update.sh");
    return ["zsh", "-f", file, mode, "--commit", next, ...files, ...more];
  };
  const update = (mode: string, ...more: string[]) => {
    const result = run(command(mode, more), { env });
    return { code: result.code, out: result.stdout + result.stderr };
  };
  const start = (mode: string) => {
    const child = Bun.spawn(command(mode, []), { env, stdout: "pipe", stderr: "ignore" });
    return {
      pid: child.pid,
      exited: child.exited,
      kill: (signal: NodeJS.Signals) => child.kill(signal),
      closeOutput: () => void child.stdout.cancel(),
    };
  };
  /** As a person runs it: from a shell in a terminal of its own. */
  const startInTerminal = (mode: string) => {
    let printed = "";
    const text = new TextDecoder();
    const terminal = new Bun.Terminal({
      cols: 200,
      rows: 50,
      data: (_terminal, data) => void (printed += text.decode(data, { stream: true })),
    });
    const line = 'trap : INT; "$@"; code=$?; exit $code';
    // `script` makes the terminal the one Ctrl-C and a hangup come from; Bun's own is not that.
    const inside = ["script", "-q", "/dev/null", "zsh", "-fc", line, "-", ...command(mode, [])];
    const child = Bun.spawn(inside, { env, terminal });
    return {
      exited: child.exited,
      type: (keys: string) => void terminal.write(keys),
      close: () => child.kill("SIGKILL"),
      printed: () => printed,
    };
  };
  return {
    home,
    root,
    old,
    next,
    git,
    pack,
    update,
    start,
    startInTerminal,
    agent,
    /** The binary launchd started. */
    program: () => readFileSync(join(state, "program"), "utf8").trim(),
    log: () => readFileSync(join(root, "backups", `${next.slice(0, 9)}.log`), "utf8"),
    head: () => git("rev-parse", "HEAD"),
    events: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
    /** What the host runs: its config, daemon and web shell. */
    now: () => [
      JSON.parse(readFileSync(configFile, "utf8")).from,
      readFileSync(join(root, "bin/trustme-daemon"), "utf8"),
      readFileSync(join(root, "web/index.html"), "utf8"),
      readFileSync(join(root, "web/sw.js"), "utf8"),
    ],
  };
}

const OLD = ["old", "old daemon", "old", "old"];
const NEXT = ["next", "next daemon", "next", "next"];

describe.skipIf(process.platform !== "darwin")("update.sh", () => {
  test("go moves everything, with OpenCode stopped while its config changes, and rollback brings it all back", () => {
    const h = host();
    const gone = h.update("go");
    expect([gone.code, gone.out]).toEqual([0, expect.stringContaining("RESULT: OK")]);
    expect(h.head()).toBe(h.next);
    expect(h.now()).toEqual(NEXT);
    expect(h.events()).toEqual([
      "launcher, with OpenCode running",
      "config",
      "start: checkout next, config next",
    ]);

    const back = h.update("rollback");
    expect([back.code, back.out]).toEqual([0, expect.stringContaining("ROLLED BACK")]);
    expect(h.head()).toBe(h.old);
    expect(h.now()).toEqual(OLD);
    expect(h.events().at(-1)).toBe("start: checkout old, config old");
  });

  test("a bootstrap or a daemon that fails goes back by itself, config and plugin together", () => {
    const failing = host({ config: true });
    const daemon = host();
    put(join(daemon.home, "new/daemon"), "broken daemon", 0o755);
    daemon.pack();
    for (const h of [failing, daemon]) {
      const result = h.update("go");
      expect([result.code, result.out]).toEqual([1, expect.stringContaining("ROLLED BACK")]);
      expect(h.head()).toBe(h.old);
      expect(h.now()).toEqual(OLD);
      expect(h.events().at(-1)).toBe("start: checkout old, config old");
    }
  });

  test("a plugin that doesn't load, or a busy host, restarts nothing", () => {
    const plugin = host({ plugin: true });
    expect(plugin.update("go").code).toBe(3);
    const busy = host();
    put(join(busy.home, "busy"), "");
    expect(busy.update("go").code).toBe(3);
    for (const h of [plugin, busy]) {
      expect(h.head()).toBe(h.old);
      expect(h.now()).toEqual(OLD);
      expect(h.events()).toEqual([]);
      expect(existsSync(join(h.root, "backups", h.next.slice(0, 9)))).toBe(false);
    }
  });

  test("check and rehearse change nothing, and a commit can come in a bundle", () => {
    const h = host();
    const bundle = join(h.home, "new/next.bundle");
    h.git("branch", "release", h.next);
    h.git("bundle", "create", "-q", bundle, "release", `^${h.old}`);
    h.pack();
    h.git("branch", "-D", "release", "main");
    h.git("reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
    h.git("gc", "-q", "--prune=now");
    const files = readdirSync(h.root);
    expect(h.update("check").out).toContain("isn't in the checkout");
    expect(h.update("check", "--bundle", bundle).code).toBe(0);
    const rehearsed = h.update("rehearse", "--bundle", bundle);
    expect([rehearsed.code, rehearsed.out]).toEqual([0, expect.stringContaining("rehearsal OK")]);
    expect(h.head()).toBe(h.old);
    expect(h.now()).toEqual(OLD);
    expect(h.events()).toEqual([]);
    expect(readdirSync(h.root)).toEqual(files);
    expect(h.update("go", "--bundle", bundle).code).toBe(0);
    expect(h.now()).toEqual(NEXT);
  });

  test("a daemon signed by someone else, a changed checkout or a wrong option is refused", () => {
    const h = host();
    put(join(h.home, "new/daemon"), "unsigned", 0o755);
    h.pack();
    expect(h.update("go")).toEqual({ code: 3, out: expect.stringContaining("isn't signed") });
    const changed = host();
    cpSync(join(changed.home, "new/web"), join(changed.root, "hoorse/extra"), { recursive: true });
    expect(changed.update("go")).toEqual({
      code: 3,
      out: expect.stringContaining("local changes"),
    });
    expect(changed.update("go", "--force", "yes").code).toBe(2);
    expect(changed.update("rollback")).toEqual({
      code: 3,
      out: expect.stringContaining("no backup"),
    });
  });

  test("a dropped connection doesn't stop go, and an interruption goes back by itself", async () => {
    for (const signal of ["SIGHUP", "SIGTERM"] as const) {
      const h = host();
      put(join(h.home, "hold-bootstrap"), "");
      const { exited, kill, closeOutput } = h.start("go");
      await until(() => h.events().includes("config"));
      if (signal === "SIGHUP") closeOutput();
      kill(signal);
      rmSync(join(h.home, "hold-bootstrap"));
      expect(await exited).toBe(signal === "SIGHUP" ? 0 : 1);
      expect(h.now()).toEqual(signal === "SIGHUP" ? NEXT : OLD);
      expect(h.head()).toBe(signal === "SIGHUP" ? h.next : h.old);
      expect(h.events().at(-1)).toContain("start:");
      expect(h.log()).toContain(signal === "SIGHUP" ? "RESULT: OK" : "ROLLED BACK");
    }
    // Before anything was restarted, an interruption leaves the host as it was.
    const early = host();
    put(join(early.home, "hold-install"), "");
    const { exited, kill } = early.start("go");
    await until(() => existsSync(join(early.home, "installing")));
    kill("SIGTERM");
    rmSync(join(early.home, "hold-install"));
    expect(await exited).toBe(3);
    expect([early.head(), early.now(), early.events()]).toEqual([early.old, OLD, []]);
  });

  test("a rollback whose install fails still starts OpenCode and the old daemon, and says so", () => {
    const h = host();
    expect(h.update("go").code).toBe(0);
    put(join(h.home, "no-install"), "");
    const back = h.update("rollback");
    expect([back.code, back.out]).toEqual([1, expect.stringContaining("bun install failed")]);
    expect(back.out).toContain("ROLLBACK FAILED in part");
    expect(back.out).toContain("OpenCode up");
    expect(h.now()).toEqual(OLD);
    expect(h.events().at(-1)).toBe("start: checkout old, config old");
  });

  test("when the old checkout doesn't come back either, go names the backup and fails", () => {
    const h = host();
    put(join(h.home, "no-install"), "");
    const gone = h.update("go");
    const backup = join(h.root, "backups", h.next.slice(0, 9));
    expect([gone.code, gone.out]).toEqual([
      1,
      expect.stringContaining(`what was there is in ${backup}`),
    ]);
    expect(gone.out).toContain("the old checkout didn't come back");
    expect(existsSync(join(backup, "complete"))).toBe(true);
    expect(h.events()).toEqual([]);
  });

  test("a backup that was cut off blocks nothing", () => {
    const h = host();
    put(join(h.root, "backups", h.next.slice(0, 9), "commit"), h.old);
    expect(h.update("rollback").code).toBe(3);
    expect(h.update("go").code).toBe(0);
    expect(h.now()).toEqual(NEXT);
    expect(h.update("go")).toEqual({ code: 3, out: expect.stringContaining("tried before") });
  });

  test("a host whose plist runs opencode-aot beside an old opencode keeps it, and rehearse says what go changes", () => {
    const h = host({ real: true });
    const aot = `${h.root}/opencode/bin/opencode-aot`;
    const checked = h.update("check");
    expect([checked.code, checked.out]).toEqual([
      0,
      expect.stringContaining(`OpenCode now: 2.7.0 (${aot}); after: 2.7.0 (${aot})`),
    ]);
    const rehearsed = h.update("rehearse");
    expect([rehearsed.code, rehearsed.out]).toEqual([0, expect.stringContaining("rehearsal OK")]);
    const level = 'EnvironmentVariables.OPENCODE_LOG_LEVEL: "DEBUG" → "WARN"';
    expect(rehearsed.out).toContain(`would change in ${h.agent}: ${level}`);
    expect(rehearsed.out).toContain("experimental.todo: false → true");
    // Only what was set by hand, and no path of the copy.
    expect(rehearsed.out.match(/would change/g)).toHaveLength(2);
    expect(rehearsed.out).not.toContain("hush-");
    expect(rehearsed.out.replace(/claude-launcher.*/g, "")).not.toContain("rehearse.");
    expect(h.program()).toBe(aot);

    const gone = h.update("go");
    expect([gone.code, gone.out]).toEqual([0, expect.stringContaining("RESULT: OK")]);
    expect(gone.out).toContain(`changed in ${h.agent}: ${level}`);
    expect(gone.out).not.toContain("hush-");
    expect(h.program()).toBe(aot);
  });

  test("an update that starts another OpenCode than check named goes back by itself", () => {
    const h = host({ moves: true });
    const gone = h.update("go");
    expect([gone.code, gone.out]).toEqual([
      1,
      expect.stringContaining("the wrong OpenCode runs: 2.6.3"),
    ]);
    expect(gone.out).toContain("ROLLED BACK");
    expect([h.head(), h.now(), h.program()]).toEqual([
      h.old,
      OLD,
      `${h.root}/opencode/bin/opencode-aot`,
    ]);
    // The right version from another binary is wrong too: launchd may have kept the old job.
    const other = host();
    put(join(other.home, "starts"), join(other.home, "elsewhere"));
    openCode(join(other.home, "elsewhere"), "2.7.0");
    expect(other.update("go")).toEqual({
      code: 1,
      out: expect.stringContaining(`the wrong OpenCode runs: 2.7.0 (${other.home}/elsewhere)`),
    });
  });

  test("an OpenCode older than the new commit's tested version stops check, rehearse and go", () => {
    const h = host();
    const aot = `${h.root}/opencode/bin/opencode-aot`;
    openCode(aot, "2.6.3");
    const files = readdirSync(h.root);
    for (const [mode, code] of [
      ["check", 1],
      ["rehearse", 3],
      ["go", 3],
    ] as const)
      expect(h.update(mode)).toEqual({
        code,
        out: expect.stringContaining(`OpenCode ${aot} is 2.6.3, and this commit needs 2.7.0`),
      });
    expect([h.head(), h.now(), h.events()]).toEqual([h.old, OLD, []]);
    expect(readdirSync(h.root).filter((name) => name !== "backups")).toEqual(files);
  });

  test("files of another build, or changed ones, are refused", () => {
    const other = host();
    put(join(other.home, "new/commit"), other.old);
    expect(other.update("check")).toEqual({
      code: 1,
      out: expect.stringContaining("doesn't name"),
    });
    const changed = host();
    put(join(changed.home, "new/web/sw.js"), "another");
    const extra = host();
    put(join(extra.home, "new/web/extra.js"), "extra");
    for (const h of [changed, extra])
      expect(h.update("go")).toEqual({ code: 3, out: expect.stringContaining("SHA256SUMS") });
    const bundled = host();
    const bundle = join(bundled.home, "new/old.bundle");
    bundled.git("branch", "-f", "main", "main~1");
    bundled.git("bundle", "create", "-q", bundle, "main");
    bundled.pack();
    expect(bundled.update("check", "--bundle", bundle).out).toContain("doesn't hold");
  });

  test("Ctrl-C in a real terminal can't break a rollback", async () => {
    const back = host();
    expect(back.update("go").code).toBe(0);
    put(join(back.home, "hold-load"), "");
    const undoing = back.startInTerminal("rollback");
    // Both plugins' checks on the way back, and the last one before OpenCode starts.
    for (let load = 1; load <= 3; load++) {
      await until(() => existsSync(join(back.home, `loading-${load + 2}`)));
      undoing.type("\x03");
      await Bun.sleep(200);
      put(join(back.home, `loaded-${load + 2}`), "");
    }
    expect([await undoing.exited, undoing.printed()]).toEqual([
      0,
      expect.stringContaining("ROLLED BACK"),
    ]);
    expect(back.now()).toEqual(OLD);
  });

  test("Ctrl-C while the launcher is built goes back and ends", async () => {
    const launcher = host();
    put(join(launcher.home, "hold-launcher"), "");
    const going = launcher.startInTerminal("go");
    await until(() => launcher.events().includes("launcher, with OpenCode running"));
    going.type("\x03");
    await Bun.sleep(200);
    rmSync(join(launcher.home, "hold-launcher"));
    expect(await going.exited).toBe(3);
    expect(going.printed()).toContain("interrupted; nothing was restarted");
    expect([launcher.head(), launcher.now()]).toEqual([launcher.old, OLD]);
  });

  test("while one runs unseen, nothing else starts; one that was killed blocks nothing", async () => {
    const h = host();
    const running = {
      code: 3,
      out: expect.stringContaining("an update is still running, see the log"),
    };
    const all = () => ["check", "rehearse", "go", "rollback"].map((mode) => h.update(mode));
    put(join(h.home, "hold-install"), "");
    const going = h.startInTerminal("go");
    await until(() => existsSync(join(h.home, "installing")));
    going.close();
    await Bun.sleep(200);
    const log = h.log();
    expect(all()).toEqual([running, running, running, running]);
    expect(h.update("go").out).toContain(join(h.root, "backups", `${h.next.slice(0, 9)}.log`));
    expect(h.log()).toBe(log);
    rmSync(join(h.home, "hold-install"));
    await until(() => h.log().includes("RESULT: OK"));
    expect(h.now()).toEqual(NEXT);

    // A rollback holds it too, until its worker is killed.
    put(join(h.home, "hold-install"), "");
    rmSync(join(h.home, "installing"));
    const back = h.start("rollback");
    await until(() => existsSync(join(h.home, "installing")));
    expect(all()).toEqual([running, running, running, running]);
    const worker = run(["pgrep", "-P", String(back.pid)]).stdout.trim();
    process.kill(Number(worker), "SIGKILL");
    await back.exited;
    expect(h.update("check").out).not.toContain("still running");
    rmSync(join(h.home, "hold-install"));
    const again = h.update("rollback");
    expect([again.code, again.out]).toEqual([0, expect.stringContaining("ROLLED BACK")]);
    expect([h.head(), h.now()]).toEqual([h.old, OLD]);
  });

  test("closing the terminal stops nothing", async () => {
    const closed = host();
    put(join(closed.home, "hold-install"), "");
    const alone = closed.startInTerminal("go");
    await until(() => existsSync(join(closed.home, "installing")));
    alone.close();
    await Bun.sleep(200);
    rmSync(join(closed.home, "hold-install"));
    await until(() => closed.log().includes("RESULT:"));
    expect(closed.log()).toContain("RESULT: OK");
    expect(closed.now()).toEqual(NEXT);
  });
});
