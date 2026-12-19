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
    async reload() {
      const file = path.join(directory, "src/delegation-catalog/register.ts");
      const source = await Bun.file(file).text();
      await Bun.write(file, source.replace("opencode-improved: ", "opencode-improved: reloaded "));
    },
    stop: () => rm(root, { recursive: true, force: true }),
  };
}

type Server = Awaited<ReturnType<typeof startOpenCode>>;

/** Wait for the replacement probe registration, not inventory from the retiring instance. */
export async function reloadCopiedPlugin(
  server: Server,
  plugin: Awaited<ReturnType<typeof copyPlugin>>,
) {
  const signal = AbortSignal.timeout(15_000);
  const events = server.client.event.subscribe({ types: ["rpc.catalog-probe.ready"], signal });
  let changed = false;
  for await (const event of events) {
    if (event.type === "server.connected" && !changed) {
      await plugin.reload();
      changed = true;
    } else if (
      changed &&
      event.type === "rpc.catalog-probe.ready" &&
      event.location?.directory === server.directory
    ) {
      const subagent = await wrappedTool(server);
      if (!subagent.description.includes("reloaded"))
        throw new Error("Replacement probe saw the old plugin");
      return;
    }
  }
  throw new Error("The replacement catalog probe did not register");
}

async function wrappedTool(server: Server) {
  const response = await server.request("/api/rpc/catalog-probe/catalog", {
    method: "POST",
    body: '{"input":null}',
  });
  const tools = response.output.tools.filter((tool: { id: string }) => tool.id === "subagent");
  if (tools.length !== 1) throw new Error(`Expected one effective subagent, got ${tools.length}`);
  return tools[0];
}

export async function waitForWrappedTool(server: Server, marker: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const plugins = await server.request("/api/plugin");
    if (plugins.data.length >= 2) {
      const tool = await wrappedTool(server);
      if (tool.description.includes(marker)) return tool;
    }
    await Bun.sleep(50);
  }
  throw new Error(`Plugin catalog did not reach ${marker}: ${await server.diagnostics()}`);
}
