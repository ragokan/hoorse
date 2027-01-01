import type { OpenCodeClient } from "@opencode/client";
import { setTimeout as sleep } from "node:timers/promises";

/** Wait for a specific fixture plugin, or the first local batch for native catalog reads. */
export async function awaitLocationActivation(
  service: { client: OpenCodeClient; directory: string },
  {
    pluginID,
    caller,
    timeoutMs = 20_000,
  }: {
    pluginID?: string;
    caller?: AbortSignal | null;
    timeoutMs?: number;
  } = {},
): Promise<void> {
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
  try {
    for (;;) {
      const inventory = await service.client.plugin.list(
        { location: { directory: service.directory } },
        { signal },
      );
      if (
        pluginID === undefined
          ? inventory.data.length > 0
          : inventory.data.some((row) => row.id === pluginID)
      )
        return;
      await sleep(250, undefined, { signal });
    }
  } catch (cause) {
    if (caller?.aborted) throw caller.reason;
    if (!deadline.aborted) throw cause;
    throw new Error(
      `OpenCode plugins for ${service.directory} did not finish activating within ${timeoutMs} ms`,
      { cause },
    );
  }
}

/**
 * Waits until every named plugin is active in the service's folder. One that failed to load is in OpenCode's list too, so
 * without this a test can pass with the plugin it is about missing.
 */
export async function awaitActivePlugins(
  service: { client: OpenCodeClient; directory: string },
  ...pluginIDs: [string, ...string[]]
): Promise<void> {
  for (const pluginID of pluginIDs) await awaitLocationActivation(service, { pluginID });
  const { data } = await service.client.plugin.list({
    location: { directory: service.directory },
  });
  for (const id of pluginIDs) {
    const state = data.find((row) => row.id === id)?.state;
    if (state?.status !== "active")
      throw new Error(
        `The plugin ${id} is not active in ${service.directory}: ${JSON.stringify(state)}`,
      );
  }
}
