// update.sh on a made-up host in a temporary folder: a small checkout with two commits, and stand-ins for launchctl,
// codesign, curl and sleep. Nothing here reaches a real service. The tests are in ../update-*.test.ts.
import { afterAll, afterEach, setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { instanceFiles } from "../../instance/config";
import { run } from "../lib";

const OPENCODE = "com.ragokan.trustme-opencode";
const DAEMON = "com.ragokan.trustme-daemon";

const roots: string[] = [];
/** The folder of the stand-ins every host of a test file shares. */
let shared: string | undefined;

/** What a test file of update.sh needs: time for a process per step, and its hosts removed. */
export function useHosts() {
  // Every step is a process of its own.
  setDefaultTimeout(60_000);
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  afterAll(() => {
    if (shared !== undefined) rmSync(shared, { recursive: true, force: true });
    shared = undefined;
  });
}

export async function until(done: () => boolean) {
  for (const end = Date.now() + 30_000; !done(); await Bun.sleep(20))
    if (Date.now() > end) throw new Error("It never came to that");
}

export function put(file: string, text: string, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
  chmodSync(file, mode);
}

/**
 * Puts a hard link to the shared script `name` at `file`. macOS checks a script the first time it runs,
 * 70-170 ms and one at a time on the whole Mac, so each is written once for all hosts. A hard link and
 * not a symlink: update.sh follows links when it compares the OpenCode that runs. It finds its host by
 * $HOME, and nothing may write into it: that would change it for every host.
 */
function standIn(file: string, name: string, text: string) {
  shared ??= mkdtempSync(join(tmpdir(), "trustme-stand-ins-"));
  const source = join(shared, name);
  if (!existsSync(source)) put(source, `#!/bin/sh\n${text}`, 0o755);
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  linkSync(source, file);
}

/** A program that answers --version as OpenCode does. */
export const openCode = (file: string, version: string) =>
  standIn(file, `opencode-${version}`, `echo "opencode v${version}"\n`);

/** A host that runs `old`; `next` is the commit to go to. What each start of OpenCode found is in `starts()`. */
export function host(broken: { plugin?: true; config?: true; moves?: true; real?: true } = {}) {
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
  const repo = join(import.meta.dir, "../../..");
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
  const real = readFileSync(join(import.meta.dir, "fakes/launchctl"), "utf8");
  put(join(home, "launchctl.ts"), real);
  const script = (name: string, text: string) => standIn(join(bin, name), name, text);
  script(
    "launchctl",
    `FAKE_LAUNCHCTL_DIR=$HOME/state ${process.execPath} $HOME/launchctl.ts "$@" || exit $?
case "$1" in bootstrap)
  if [ -e $HOME/starts ]; then cp $HOME/starts $HOME/state/program
  else plutil -extract ProgramArguments.0 raw -o $HOME/state/program "$3"; fi
  echo "start: checkout $(cat $HOME/.trustme/hoorse/name), config $(jq -r .from $HOME/.trustme/opencode/config/opencode/opencode.json)" >>$HOME/events.log ;; esac\n`,
  );
  script(
    "codesign",
    `for file; do :; done\n[ "$1" = --verify ] || { grep -q daemon "$file" && echo "designated => us"; }\n`,
  );
  script("sleep", "exit 0\n");
  put(join(state, "program"), aot);
  script("lsof", `echo "p4242\nftxt\nn$(cat $HOME/state/program)"\n`);
  script(
    "curl",
    `for url; do :; done
grep -q broken $HOME/.trustme/bin/trustme-daemon && broken=1
case "$url" in
  *3739/api/health) printf "\${broken:+500}"; [ -n "$broken" ] || printf 200 ;;
  *3739/api/status) printf 401 ;;
  *) echo "{\\"version\\":\\"$("$(cat $HOME/state/program)" --version | sed 's/.* v//')\\"}" ;;
esac\n`,
  );
  standIn(
    join(home, ".cache/hoorse/tools/bun-9.9.9/bun"),
    "bun",
    `case "$1" in
  install)
    : >$HOME/installing
    while [ -e $HOME/hold-install ]; do /bin/sleep 0.05; done
    [ ! -e $HOME/no-install ]; exit ;;
  run) exit 0 ;;
  -e)
    n=1; while [ -e $HOME/loading-$n ]; do n=$((n + 1)); done
    : >$HOME/loading-$n
    while [ -e $HOME/hold-load ] && [ ! -e $HOME/loaded-$n ]; do /bin/sleep 0.05; done ;;
esac
exec ${process.execPath} "$@"\n`,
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
    const file = join(import.meta.dir, "../update.sh");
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

export const OLD = ["old", "old daemon", "old", "old"];
export const NEXT = ["next", "next daemon", "next", "next"];
