import type { OwnServiceClient } from "../runtime/own-service.js";
import { isRecord } from "./values.js";

export function automationsDisabled(error: unknown) {
  return (
    isRecord(error) &&
    (error._tag === "Automation.DisabledError" ||
      (error._tag === "ForbiddenError" &&
        error.message ===
          "Automations are disabled. Set automations to true in config to enable them."))
  );
}

/** A native run is a native descendant, not a plugin-managed delegation. */
export function automationRunSession(sessionID: string) {
  return sessionID.startsWith("ses_aut_");
}

export async function activeAutomation(
  client: OwnServiceClient,
  sessionID: string,
  signal: AbortSignal,
) {
  try {
    const automations = await client.experimental.automation.list({ sessionID }, { signal });
    return automations.some((automation) => automation.status === "active");
  } catch (error) {
    signal.throwIfAborted();
    // Native list resolves the session's Location and returns ForbiddenError when disabled.
    if (automationsDisabled(error)) return false;
    throw error;
  }
}
