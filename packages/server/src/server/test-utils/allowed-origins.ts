import type { MutableDaemonConfig } from "../daemon-config-store.js";

export function allowedOrigins(config: MutableDaemonConfig): string[] {
  if (!config.cors) throw new Error("The daemon config has no CORS section");
  return config.cors.allowedOrigins;
}
