import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../shared/record";
import type { startOpenCode } from "../test-server";

export async function copyPlugin() {
  const root = await mkdtemp(path.join(tmpdir(), "catalog-reload-"));
  const original = path.resolve(import.meta.dir, "../../..");
  const directory = path.join(root, "plugin");
  await mkdir(directory);
  await cp(path.join(original, "package.json"), path.join(directory, "package.json"));
  await cp(path.join(original, "src"), path.join(directory, "src"), { recursive: true });
  // A clone carries the generated validators that src imports through #aot/.
  await cp(path.join(original, "aot"), path.join(directory, "aot"), { recursive: true });
  // The copied source lives outside the gate tree and cannot resolve its pinned dependencies there.
  // OpenCode hands every plugin @opencode/plugin and effect; the rest resolve from this checkout.
  const manifest: unknown = await Bun.file(path.join(original, "package.json")).json();
  if (!isRecord(manifest) || !isRecord(manifest.dependencies))
    throw new TypeError("Invalid plugin dependencies");
  const modules = path.join(directory, "node_modules");
  for (const name of Object.keys(manifest.dependencies)) {
    if (name === "@opencode/plugin" || name === "effect") continue;
    const installed = path.dirname(fileURLToPath(import.meta.resolve(`${name}/package.json`)));
    const link = path.join(modules, name);
    await mkdir(path.dirname(link), { recursive: true });
    await symlink(installed, link, "dir");
  }
  return {
    directory,
    stop: () => rm(root, { recursive: true, force: true }),
    [Symbol.asyncDispose]() {
      return this.stop();
    },
  };
}

type Server = Awaited<ReturnType<typeof startOpenCode>>;

/**
 * Disable the plugin in the running server's config, then enable it again. OpenCode closes it in the folder and sets it
 * up anew. The native subagent in between shows that it was gone.
 */
export async function reactivatePlugin(server: Server) {
  const file = path.join(server.root, "config/opencode/opencode.json");
  const config = await Bun.file(file).json();
  await Bun.write(
    file,
    JSON.stringify({ ...config, plugins: [...config.plugins, "-opencode-improved"] }),
  );
  await waitForSubagent(server, "the native tool", (text) => !text.includes("opencode-improved:"));
  await Bun.write(file, JSON.stringify(config));
  await waitForWrappedTool(server, "opencode-improved:");
}

async function subagentTool(server: Server) {
  const response = await server.request("/api/rpc/catalog-probe/catalog", {
    method: "POST",
    body: '{"input":null}',
  });
  const tools = response.output.tools.filter((tool: { id: string }) => tool.id === "subagent");
  if (tools.length !== 1) throw new Error(`Expected one effective subagent, got ${tools.length}`);
  return tools[0];
}

export function waitForWrappedTool(server: Server, marker: string) {
  return waitForSubagent(server, marker, (description) => description.includes(marker));
}

async function waitForSubagent(
  server: Server,
  wanted: string,
  matches: (description: string) => boolean,
) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const plugins = await server.request("/api/plugin");
    if (plugins.data.length >= 2) {
      // The config change restarts every plugin of the folder, the probe too: until it is back its RPC is unavailable.
      const tool = await subagentTool(server).catch((error: unknown) => {
        if (!String(error).includes('"rpc.unavailable"')) throw error;
      });
      if (tool && matches(tool.description)) return tool;
    }
    await Bun.sleep(50);
  }
  throw new Error(`Plugin catalog did not reach ${wanted}: ${await server.diagnostics()}`);
}
