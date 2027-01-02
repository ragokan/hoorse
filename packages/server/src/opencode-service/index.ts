import type { OpenCodeConnectionOptions } from "../opencode/connection.js";
import { externalEndpoint, nativeRegistrationFile, type ExternalService } from "./external.js";

/** Where the daemon's OpenCode requests go: the shared service's registration, or the external service. */
export function openCodeConnection(
  service: { mode?: "external" } & ExternalService = {},
  env: NodeJS.ProcessEnv = process.env,
): Pick<OpenCodeConnectionOptions, "serviceFile" | "endpoint" | "endpointProvider"> {
  if (service.passwordSource && service.mode !== "external")
    throw new Error("Native password source requires external mode");
  // The shared service: the connection reads and proves its native registration (discovery.ts).
  if (service.mode !== "external") {
    try {
      return { serviceFile: nativeRegistrationFile(env) };
    } catch {
      // A test daemon without a native state root has no shared service: OpenCode is unavailable,
      // and the daemon still starts.
      return {};
    }
  }
  if (service.passwordSource === "native")
    return {
      serviceFile: nativeRegistrationFile(env),
      endpointProvider: () => externalEndpoint(service, env),
    };
  if (!service.url || !service.password) return {};
  return { endpoint: { url: service.url, password: service.password } };
}
