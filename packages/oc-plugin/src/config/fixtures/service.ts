import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { startOpenCode, registerService } from "../../../test-utils/opencode";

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
  await writeFile(file, source, { mode: 0o640 });
  // The process umask can narrow the create mode; tests that check mode preservation need 0640.
  await chmod(file, 0o640);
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
      return output as T;
    },
  };
}
