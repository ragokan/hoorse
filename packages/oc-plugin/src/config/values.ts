import { isRecord as object } from "../shared/record";
export { object };
export const agentKeys = [
  "model",
  "system",
  "description",
  "mode",
  "hidden",
  "color",
  "steps",
  "disabled",
  "permissions",
] as const;
export class ConfigError extends Error {
  constructor(
    readonly code:
      | "stale_revision"
      | "config_update_incomplete"
      | "invalid_edit"
      | "unsupported_agent_name"
      | "parse_error"
      | "dangling_symlink",
  ) {
    super(configErrorMessage(code));
  }
}
function configErrorMessage(code: string) {
  if (code === "dangling_symlink")
    return "Global config symlink target is missing. Restore it before saving Settings.";
  if (code === "unsupported_agent_name")
    return 'OpenCode cannot save the Agent name "__proto__". Choose another name.';
  return code;
}
export function modelName(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!object(value) || typeof value.providerID !== "string") return undefined;
  const model = value.model ?? value.id;
  return typeof model === "string"
    ? `${value.providerID}/${model}${typeof value.variant === "string" ? `#${value.variant}` : ""}`
    : undefined;
}
