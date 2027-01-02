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
