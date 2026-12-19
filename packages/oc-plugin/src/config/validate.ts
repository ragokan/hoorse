import { ArkErrors } from "arktype/runtime";
import {
  AgentEdit,
  ConfigDocument,
  KeepSaved,
  Label,
  MarkdownRequest,
  Name,
  SecretRemove,
  SecretValue,
  Selection,
  Server,
} from "#aot/src/config/config.schema.js";
import { ConfigError } from "./values";

export function invalid(): never {
  throw new ConfigError("invalid_edit");
}
/** The value, when the validator accepts it; otherwise the edit is invalid. */
function checked<R>(
  value: unknown,
  validator: { infer: R; (value: unknown): NoInfer<R> | ArkErrors },
): R {
  const result = validator(value);
  if (result instanceof ArkErrors) invalid();
  return result;
}
export function isConfigRecord(value: unknown): value is Record<string, unknown> {
  return ConfigDocument.allows(value);
}
export function record(value: unknown): Record<string, unknown> {
  if (!isConfigRecord(value)) invalid();
  return value;
}
export function name(value: unknown): string {
  return checked(value, Name);
}
export function label(value: unknown): string {
  return checked(value, Label);
}
export function selection(value: unknown): string {
  return checked(value, Selection);
}
/** An Agent edit, returned as given. */
export function agent(value: unknown): Record<string, unknown> {
  return checked(value, AgentEdit);
}
export function markdownRequest(value: unknown): Record<string, unknown> {
  return checked(value, MarkdownRequest);
}
export function keepSaved(value: unknown): boolean {
  return KeepSaved.allows(value);
}
export function secret(value: unknown, previous: unknown): string | null | undefined {
  if (KeepSaved.allows(value) && typeof previous === "string") return undefined;
  if (SecretValue.allows(value)) return value.value;
  if (SecretRemove.allows(value)) return null;
  return invalid();
}
/** An MCP server edit, returned as given. */
export function server(value: unknown): Record<string, unknown> {
  return checked(value, Server);
}
