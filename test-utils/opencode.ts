import { OpenCode, type OpenCodeClient } from "@opencode/client";
import {
  startOpenCode as startService,
  type OpenCodeOptions,
} from "hoorse-oc-plugin/test-utils/opencode";
import { installTestOpenCode } from "./opencode-binary.js";

export type {
  OpenCodeConfig,
  OpenCodeOptions,
  OpenCodeService,
} from "hoorse-oc-plugin/test-utils/opencode";
export { ccProxyStandIn, openCodeEnvironment } from "hoorse-oc-plugin/test-utils/opencode";
export { awaitActivePlugins, awaitLocationActivation } from "./opencode-activation.js";
export { signalGroup } from "./opencode-process.js";

/**
 * A client for a test's OpenCode. OpenCode closes a connection 5 seconds (plus a 1 second buffer)
 * after its last response, and Bun keeps it pooled longer. Bun's fetch sends the next request again
 * on a new connection when a pooled one closes first, but only a GET or HEAD
 * (github.com/oven-sh/bun/issues/45138): a POST that meets that close fails with ECONNRESET. So
 * every other method opens its own connection.
 */
export function openCodeClient(baseUrl: string, headers: Record<string, string>): OpenCodeClient {
  return OpenCode.make({
    baseUrl,
    headers,
    fetch: Object.assign(
      (input: string | URL | Request, init?: RequestInit) => {
        const method = (
          init?.method ?? (input instanceof Request ? input.method : "GET")
        ).toUpperCase();
        return fetch(
          input,
          method === "GET" || method === "HEAD" ? init : { ...init, keepalive: false },
        );
      },
      { preconnect: fetch.preconnect },
    ),
  });
}

export function startOpenCode(options: OpenCodeOptions = {}) {
  return startService({
    ...options,
    createClient: openCodeClient,
    installBinary: installTestOpenCode,
  });
}

export async function startOpenCodePair(options: [OpenCodeOptions, OpenCodeOptions] = [{}, {}]) {
  const services = await Promise.allSettled(options.map(startOpenCode));
  const started = services.flatMap((service) =>
    service.status === "fulfilled" ? [service.value] : [],
  );
  const failure = services.find((service) => service.status === "rejected");
  if (failure?.status === "rejected") {
    await Promise.all(started.map((service) => service.stop()));
    throw failure.reason;
  }
  return {
    services: started,
    async stop() {
      await Promise.all(started.map((service) => service.stop()));
    },
  };
}
