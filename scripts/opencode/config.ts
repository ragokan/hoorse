import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const PIN =
  /^git\+https:\/\/ragokan@github\.com\/ragokan\/opencode-improved\.git#(?<sha>[a-f0-9]{40})$/;

const CC_PROXY_PIN =
  /^cc-proxy@git\+https:\/\/ragokan@github\.com\/ragokan\/cc-proxy\.git#([a-f0-9]{40})$/;

async function verifyCcProxy(checkout: string): Promise<void> {
  try {
    const lock: unknown = Bun.JSONC.parse(await readFile(join(checkout, "bun.lock"), "utf8"));
    const packages = lock && typeof lock === "object" && "packages" in lock ? lock.packages : null;
    const entry =
      packages && typeof packages === "object" && "cc-proxy" in packages
        ? packages["cc-proxy"]
        : null;
    const pin =
      Array.isArray(entry) && typeof entry[0] === "string"
        ? CC_PROXY_PIN.exec(entry[0])?.[1]
        : undefined;
    const { resolve } = createRequire(join(checkout, "package.json"));
    const manifest = await realpath(resolve("cc-proxy/package.json"));
    const root = dirname(manifest);
    const installed = await realpath(join(checkout, "node_modules/cc-proxy"));
    if (
      !pin ||
      root !== installed ||
      (await readFile(join(root, ".bun-tag"), "utf8")).trim() !== pin
    )
      throw new Error("cc-proxy does not match the lock pin");
    for (const name of ["cc-proxy", "cc-proxy/control"]) {
      const entryPath = await realpath(resolve(name));
      const path = relative(root, entryPath);
      if (
        !path ||
        path === ".." ||
        path.startsWith(".." + sep) ||
        isAbsolute(path) ||
        !(await stat(entryPath)).isFile()
      )
        throw new Error("cc-proxy entry point is not installed in the pinned package");
    }
  } catch (cause) {
    throw new Error(
      `${checkout} has a missing or mismatched cc-proxy install; run bun install --frozen-lockfile there`,
      { cause },
    );
  }
}

/** The full commit the root manifest pins. */
export function pinnedCommit(dependency: string): string {
  const sha = PIN.exec(dependency)?.groups?.sha;
  if (!sha) throw new Error("opencode-improved must be pinned to a full Git commit");
  return sha;
}

/**
 * The plugin directory OpenCode loads: the host's own checkout. OpenCode watches a local plugin's
 * files and reloads it when they change, and a plugin that fails to load never removes the server
 * password from the environment, so refuse anything but a clean, installed checkout at the pin.
 */
export async function pluginCheckout(home: string, sha: string): Promise<string> {
  if (!isAbsolute(home)) throw new Error("Home must be an absolute path");
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Plugin must be pinned to a full Git commit");
  const directory = join(home, "coding/opencode-improved");
  const remote = /github\.com[:/]ragokan\/opencode-improved(\.git)?\/?$/;
  const git = async (...args: string[]) => {
    try {
      const { stdout } = await run("git", ["--no-optional-locks", "-C", directory, ...args], {
        encoding: "utf8",
      });
      return stdout.trim();
    } catch (error) {
      throw new Error(`${directory} is not a usable Git checkout: ${(error as Error).message}`, {
        cause: error,
      });
    }
  };
  if ((await git("rev-parse", "--show-toplevel")) !== (await realpath(directory)))
    throw new Error(`${directory} is not the top of a Git checkout`);
  const remotes = await git("config", "--get-regexp", String.raw`^remote\..*\.url$`).catch(
    () => "",
  );
  if (!remotes.split("\n").some((line) => remote.test(line.split(" ").at(-1) ?? "")))
    throw new Error(`${directory} has no remote for ragokan/opencode-improved`);
  if (await git("status", "--porcelain"))
    throw new Error(`${directory} is not clean; the plugin checkout must have no local changes`);
  const head = await git("rev-parse", "HEAD");
  if (head !== sha)
    throw new Error(
      `${directory} is at ${head.slice(0, 9)}, but Hoorse pins ${sha.slice(0, 9)}; fetch and check out the pin`,
    );
  await verifyCcProxy(directory);
  return directory;
}

/** Release snippet only. Omits native defaults and keeps the host's opt-outs untouched on merge. */
export async function openCodeConfig(home: string, sha?: string) {
  if (!isAbsolute(home)) throw new Error("Home must be an absolute path");
  const manifest = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );
  const template = JSON.parse(
    (await readFile(new URL("./opencode.jsonc.in", import.meta.url), "utf8")).replaceAll(
      "{home}",
      JSON.stringify(home).slice(1, -1),
    ),
  );
  const improved = await pluginCheckout(
    home,
    sha ?? pinnedCommit(manifest.optionalDependencies["opencode-improved"]),
  );
  return {
    ...template,
    plugins: [{ ...template.plugins[0], package: improved }],
  };
}
if (import.meta.main) console.log(JSON.stringify(await openCodeConfig(homedir()), null, 2));
