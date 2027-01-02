import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { startOpenCode, registerService } from "../../../test-utils/opencode";
import { sharedPool } from "../../../test-utils/shared-fixture";

export async function startSettings(
  source: string,
  plugin = path.join(import.meta.dir, "plugin"),
  extraPlugins: string[] = [],
) {
  const service = await startOpenCode({
    plugins: [plugin, ...extraPlugins],
  });
  const file = path.join(service.root, "config/opencode/opencode.jsonc");
  const control = path.join(service.root, "data/opencode-improved/control");
  await mkdir(control, { recursive: true });
  await registerService(service, { version: "2.2.7" });
  await writeSource(file, source);
  return {
    ...service,
    file,
    control,
    [Symbol.asyncDispose]: () => service.stop(),
    async call<T = unknown>(
      method: string,
      input: Parameters<typeof service.client.rpc.call>[0]["input"] = {},
      directory = control,
    ): Promise<T> {
      const { output } = await service.client.rpc.call({
        rpcID: "opencode-improved",
        method,
        input,
        location: { directory },
      });
      return output;
    },
  };
}

/** Declares servers outside the file host settings edit: in the harness's own global config. */
export async function inheritServers(file: string, servers: Record<string, unknown>) {
  const harness = path.join(path.dirname(file), "opencode.json");
  const config = await Bun.file(harness).json();
  await Bun.write(harness, JSON.stringify({ ...config, mcp: { servers } }));
}

async function writeSource(file: string, source: string) {
  await writeFile(file, source, { mode: 0o640 });
  // The process umask can narrow the create mode; tests that check mode preservation need 0640.
  await chmod(file, 0o640);
}

type Settings = Awaited<ReturnType<typeof startSettings>> & { booted: Set<string> };

/**
 * `startSettings` on one service that a file's cases share (see sharedPool). A case gets its own
 * global config and a reload of every Location, so OpenCode and the plugin read it as on a first
 * load; what the last case added beside it is gone. A case that checks a fresh process, needs
 * another plugin, or seeds MCP display names (plugin storage outlives a reload) uses `startSettings`.
 */
export function sharedSettings() {
  const shared = sharedPool<Settings, never>({
    async start() {
      const service = await startSettings("{}");
      return { ...service, booted: new Set(await readdir(path.dirname(service.file))) };
    },
    close: (service) => service.stop(),
    async reset(service) {
      const directory = path.dirname(service.file);
      for (const name of await readdir(directory))
        if (!service.booted.has(name))
          await rm(path.join(directory, name), { recursive: true, force: true });
    },
    quiesce: async () => true,
  });
  return async function settings(source: string) {
    const service = await shared();
    await rm(service.file, { force: true });
    await writeSource(service.file, source);
    await service.client.location.reload();
    const release = () => shared.release(service);
    return { ...service, stop: release, [Symbol.asyncDispose]: release };
  };
}
