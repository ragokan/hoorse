import type { OpenCodeConnectionOptions } from "../opencode/connection.js";
import {
  externalEndpoint,
  nativeRegistrationFile,
  nativeUnavailableContext,
  OPENCODE_SERVER_PORT,
  type ExternalService,
} from "./external.js";

/** Where the daemon's OpenCode requests go: the shared service's registration, or the external service. */
export function openCodeConnection(
  service: { mode?: "external" } & ExternalService = {},
  env: NodeJS.ProcessEnv = process.env,
  defaultPort = OPENCODE_SERVER_PORT,
): Pick<
  OpenCodeConnectionOptions,
  "serviceFile" | "endpoint" | "endpointProvider" | "unavailableContext"
> {
  if (service.passwordSource && service.mode !== "external")
    throw new Error("Native password source requires external mode");
  // The shared service: the connection reads and proves its native registration (discovery.ts).
  if (service.mode !== "external") {
    let serviceFile: string;
    try {
      serviceFile = nativeRegistrationFile(env);
    } catch {
      // A test daemon without a native state root has no shared service: OpenCode is unavailable,
      // and the daemon still starts.
      return {};
    }
    return {
      serviceFile,
      unavailableContext: () => nativeUnavailableContext(env, defaultPort),
    };
  }
  if (service.passwordSource === "native")
    return {
      serviceFile: nativeRegistrationFile(env),
      endpointProvider: () => externalEndpoint(service, env),
      unavailableContext: () => nativeUnavailableContext(env, defaultPort),
    };
  if (!service.url || !service.password) return {};
  return { endpoint: { url: service.url, password: service.password } };
}
