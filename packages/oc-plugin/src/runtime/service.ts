import { createCleanup } from "./cleanup";

const key = Symbol.for("opencode-improved.service.v1");
const globals = globalThis as typeof globalThis & {
  [key]?: ReturnType<typeof createCleanup>;
};

// Native plugin cleanup belongs to a Location; this owner survives its eviction.
export function pluginService() {
  return (globals[key] ??= createCleanup());
}

/** Embedding owners must await this before stopping OpenCode. Shutdown is permanent. */
export function shutdownPluginService() {
  return pluginService().close();
}
