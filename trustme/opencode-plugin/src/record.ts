/** A plain object: not null and not an array. The one definition the plugin's readers share. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
