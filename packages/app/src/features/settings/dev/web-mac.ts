// The settings dev entry's Mac on the web (`nsh test --target web`, the screenshots), where the
// `hoorse-local-daemon` nshm isn't linked: a JS stand-in for the fake Mac of headless runs
// (native/hoorse-local-daemon/src/fake.rs), fixed to what the screenshots show. The launchd agent runs
// the daemon of the fixture Core's local host (`srv_fixture`) and Run while open is on, so Settings ›
// Saved hosts › Local daemon shows a running daemon, where it listens, and its OpenCode service.
// Headless runs never use it: they play macOS and get the Rust fake.
import type { HoorseLocalDaemonModule } from "hoorse-local-daemon";
import { memoryFiles } from "../../system/local-daemon/memory-files";

const HOME = "/Users/web";
const PID = 4242;
const PATH = `${HOME}/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`;

export function webMac(): HoorseLocalDaemonModule {
  const files = memoryFiles();
  const startedAt = new Date(Date.now() - 3_600_000).toISOString();
  files.files.set(
    `${HOME}/.hoorse/hoorse.pid`,
    JSON.stringify({ pid: PID, startedAt, hostname: "web-mac", uid: 501, listen: "127.0.0.1:3737", serverId: "srv_fixture" }),
  );
  const hostEnv = { HOME, USER: "web", LOGNAME: "web", SHELL: "/bin/zsh", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
  const exited = (stdout: string, exitCode = 0) => ({
    stdout,
    stderr: "",
    exitCode,
    signal: null,
    timedOut: false,
    maxBufferExceeded: false,
    spawnError: null,
  });
  return {
    async execFile(file, args) {
      const command = args.at(-1) ?? "";
      const marker = /printf '%s' '([0-9a-f]+)'/.exec(command)?.[1];
      // The login shell (login-shell-env.ts): its environment between the command's markers.
      if (marker) {
        const env = { ...hostEnv, PATH };
        return exited(`${marker}${Object.entries(env).map(([key, value]) => `${key}=${value}\0`).join("")}${marker}`);
      }
      if (file === "launchctl" && args[0] === "list") return exited(`{\n\t"Label" = "${args[1]}";\n\t"PID" = ${PID};\n};\n`);
      return exited("", 1);
    },
    hostEnv: () => ({ ...hostEnv }),
    userShell: () => "/bin/zsh",
    uptime: () => 86_400,
    systemIdleMs: () => null,
    pidRunning: (pid) => pid === PID,
    bundledBetaCli: () => null,
    isExecutable: async (path) => path === `${HOME}/.local/bin/hoorse`,
    async readTextFile(path) {
      const text = await files.readTextFile(path);
      if (text === null && path.endsWith("/desktop-settings.json")) {
        return JSON.stringify({ version: 1, settings: { notifications: { playSound: true }, daemon: { runWhileOpen: true } } });
      }
      return text;
    },
    writeTextFile: (path, text, mode) => files.writeTextFile(path, text, mode),
    rename: (from, to) => files.rename(from, to),
    removeFile: (path) => files.removeFile(path),
    makeDir: (path) => files.makeDir(path),
    real: () => false,
    builtFor: () => "macos",
  };
}
