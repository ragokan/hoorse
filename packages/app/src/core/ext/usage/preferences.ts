import { StoredUsagePreferences, UsagePin as UsagePinSchema } from "@hoorse/protocol/app-validation";
import { ArkErrors } from "arktype/runtime";

// Claude pins name cc-proxy's shared windows, Azure the usage proxy's, and OpenDesign its two quota
// windows by duration (18000 s is "5h", 604800 s is "7d", as Claude's ids). A stored pin of any other
// shape is dropped.
export type UsagePin = typeof UsagePinSchema.infer;
export interface UsagePreferences {
  displayAs: "used" | "remaining";
  pins: UsagePin[] | null;
  serverId: string | null;
}
export const DEFAULT_USAGE_PREFERENCES = {
  displayAs: "used" as const,
  pins: null,
  serverId: null,
};

/**
 * The stored preferences, each field falling back to its default on its own (a pin of another shape
 * is dropped); anything that isn't an object gives the defaults.
 */
export function parseUsagePreferences(stored: unknown): UsagePreferences {
  const object = StoredUsagePreferences(stored);
  if (object instanceof ArkErrors) return DEFAULT_USAGE_PREFERENCES;
  return {
    displayAs: object.displayAs === "remaining" ? "remaining" : "used",
    pins: Array.isArray(object.pins)
      ? object.pins.flatMap((value: unknown) => {
          const pin = UsagePinSchema(value);
          return pin instanceof ArkErrors ? [] : [pin];
        })
      : null,
    serverId: typeof object.serverId === "string" ? object.serverId : null,
  };
}

export function pinUsageWindow({
  preferences,
  pin,
}: {
  preferences: UsagePreferences;
  pin: UsagePin;
}): UsagePreferences {
  return {
    ...preferences,
    pins: [...(preferences.pins ?? []).filter((stored) => stored.sourceId !== pin.sourceId), pin],
  };
}
