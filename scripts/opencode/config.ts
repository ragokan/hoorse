import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

/** The host's live Hoorse checkout, under its home: OpenCode loads oc-plugin from it. */
const LIVE_CHECKOUT = "coding/hoorse-live";
const PLUGIN = "packages/oc-plugin";

const CC_PROXY_PIN =
  /^cc-proxy@git\+https:\/\/ragokan@github\.com\/ragokan\/cc-proxy\.git#([a-f0-9]{40})$/;

/** cc-proxy installed at the root lock's pin where oc-plugin resolves it, and the plugin's validators generated. */
async function verifyInstall(checkout: string): Promise<void> {
  try {
    const lock: unknown = Bun.JSONC.parse(await Bun.file(join(checkout, "bun.lock")).text());
    const packages = lock && typeof lock === "object" && "packages" in lock ? lock.packages : null;
    const entry =
      packages && typeof packages === "object" && "cc-proxy" in packages
        ? packages["cc-proxy"]
        : null;
    const pin =
      Array.isArray(entry) && typeof entry[0] === "string"
        ? CC_PROXY_PIN.exec(entry[0])?.[1]
        : undefined;
    const resolveFromPlugin = (id: string) =>
      Bun.resolveSync(id, join(checkout, PLUGIN, "package.json"));
    const manifest = await realpath(resolveFromPlugin("cc-proxy/package.json"));
    const root = dirname(manifest);
    const installed = await realpath(join(checkout, "node_modules/cc-proxy"));
    if (
      !pin ||
      root !== installed ||
      (await Bun.file(join(root, ".bun-tag")).text()).trim() !== pin
    )
      throw new Error("cc-proxy does not match the lock pin");
    for (const name of ["cc-proxy", "cc-proxy/control"]) {
      const entryPath = await realpath(resolveFromPlugin(name));
      const path = relative(root, entryPath);
      if (
        !path ||
        path === ".." ||
        path.startsWith(".." + sep) ||
        isAbsolute(path) ||
        !(await Bun.file(entryPath).stat()).isFile()
      )
        throw new Error("cc-proxy entry point is not installed in the pinned package");
    }
    await Bun.file(join(checkout, PLUGIN, "aot/.stamp")).stat();
  } catch (cause) {
    throw new Error(
      `${checkout} has a missing or mismatched install; run bun install --frozen-lockfile there`,
      { cause },
    );
  }
}

/**
 * The plugin directory OpenCode loads: oc-plugin in the host's live Hoorse checkout. OpenCode
 * watches a local plugin's files and reloads it when they change, and a plugin that fails to load
 * never removes the server password from the environment, so refuse anything but a clean,
 * installed checkout, at `sha` when one is given.
 */
export async function pluginCheckout(home: string, sha?: string): Promise<string> {
  if (!isAbsolute(home)) throw new Error("Home must be an absolute path");
  if (sha !== undefined && !/^[a-f0-9]{40}$/.test(sha))
    throw new Error("The checkout must be at a full Git commit");
  const directory = join(home, LIVE_CHECKOUT);
  const remote = /github\.com[:/]ragokan\/hoorse(\.git)?\/?$/;
  const git = async (...args: string[]) => {
    const argv = ["git", "--no-optional-locks", "-C", directory, ...args];
    let child: Bun.Subprocess<"ignore", "pipe", "pipe">;
    try {
      child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    } catch (error) {
      throw new Error(
        `${directory} is not a usable Git checkout: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) {
      const error = new Error(`Command failed: ${argv.join(" ")}\n${stderr}`);
      throw new Error(`${directory} is not a usable Git checkout: ${error.message}`, {
        cause: error,
      });
    }
    return stdout.trim();
  };
  if ((await git("rev-parse", "--show-toplevel")) !== (await realpath(directory)))
    throw new Error(`${directory} is not the top of a Git checkout`);
  const remotes = await git("config", "--get-regexp", String.raw`^remote\..*\.url$`).catch(
    () => "",
  );
  if (!remotes.split("\n").some((line) => remote.test(line.split(" ").at(-1) ?? "")))
    throw new Error(`${directory} has no remote for ragokan/hoorse`);
  if (await git("status", "--porcelain"))
    throw new Error(`${directory} is not clean; the live checkout must have no local changes`);
  const head = await git("rev-parse", "HEAD");
  if (sha !== undefined && head !== sha)
    throw new Error(
      `${directory} is at ${head.slice(0, 9)}, not ${sha.slice(0, 9)}; fetch and check it out`,
    );
  await verifyInstall(directory);
  return join(directory, PLUGIN);
}

/** Release snippet only. Omits native defaults and keeps the host's opt-outs untouched on merge. */
export async function openCodeConfig(home: string, sha?: string) {
  if (!isAbsolute(home)) throw new Error("Home must be an absolute path");
  const template = JSON.parse(
    (await Bun.file(new URL("./opencode.jsonc.in", import.meta.url)).text()).replaceAll(
      "{home}",
      JSON.stringify(home).slice(1, -1),
    ),
  );
  const plugin = await pluginCheckout(home, sha);
  return {
    ...template,
    plugins: [{ ...template.plugins[0], package: plugin }],
  };
}
if (import.meta.main)
  console.log(JSON.stringify(await openCodeConfig(homedir(), process.argv[2]), null, 2));
