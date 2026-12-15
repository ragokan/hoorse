import { settingsError } from "../config";

export type McpActionState =
  | { status: "idle" | "pending" | "saved" }
  | { status: "failed"; error: Error };

export function mcpError(error: unknown): Error {
  return new Error(settingsError(error));
}
