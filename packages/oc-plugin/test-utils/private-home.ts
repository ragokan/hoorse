import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * The environment the plugin's tests run in. HOME, TMPDIR and the XDG roots live under `root`, so the
 * control folder, marks and cc-proxy homes the plugin defaults to are never the user's own. PATH
 * holds only `bun` and the system tools, so no real provider CLI answers, and Git reads no user or
 * system config. The tested OpenCode stays in a cache that outlives `root`.
 */
export function privateHome(root: string, bun = process.execPath): Record<string, string> {
  mkdirSync(root, { recursive: true });
  // Tests compare paths with their real paths, and macOS's /tmp is a link to /private/tmp.
  const real = realpathSync(root);
  const dir = (name: string) => {
    const path = join(real, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const bin = dir("bin");
  for (const [name, target] of [
    ["bun", bun],
    ["bunx", "bun"],
  ] as const)
    try {
      symlinkSync(target, join(bin, name));
    } catch (error) {
      if (
        !(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")
      )
        throw error;
    }
  return {
    HOME: dir("home"),
    TMPDIR: dir("tmp"),
    XDG_CONFIG_HOME: dir("config"),
    XDG_DATA_HOME: dir("data"),
    XDG_STATE_HOME: dir("state"),
    XDG_CACHE_HOME: dir("cache"),
    XDG_RUNTIME_DIR: dir("runtime"),
    PATH: `${bin}:${SYSTEM_PATH}`,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    HOORSE_TEST_OPENCODE_CACHE:
      process.env.HOORSE_TEST_OPENCODE_CACHE ?? join(homedir(), ".cache/hoorse-test/opencode"),
  };
}
