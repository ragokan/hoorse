import type { Plugin } from "@opencode/plugin";
import { ArkErrors } from "arktype/runtime";
import { StoredPresentation } from "#aot/src/config/config.schema.js";
import * as validate from "./validate";

interface McpPresentation {
  revision: string;
  labels: Record<string, string>;
}
export const mcpPresentationKey = (file: string) => `config.mcp.names/${encodeURIComponent(file)}`;

export function updateMcpPresentation(
  current: McpPresentation | null,
  edits: Record<string, unknown>[],
): McpPresentation | null {
  const labels = new Map(Object.entries(current?.labels ?? {}));
  let changed = false;
  for (const edit of edits) {
    if (edit.op !== "mcp.set" && edit.op !== "mcp.remove") continue;
    const name = validate.name(edit.name);
    if (edit.op === "mcp.remove") changed = labels.delete(name) || changed;
    else if (edit.displayName !== undefined) {
      const label = validate.label(edit.displayName);
      if (labels.get(name) !== label) {
        labels.set(name, label);
        changed = true;
      }
    }
  }
  return changed ? { revision: crypto.randomUUID(), labels: Object.fromEntries(labels) } : current;
}

export async function readMcpPresentation(
  ctx: Plugin.Context,
  file: string,
): Promise<McpPresentation | null> {
  const value = await ctx.storage.get(mcpPresentationKey(file));
  if (value === undefined) return null;
  const presentation = StoredPresentation(value);
  if (presentation instanceof ArkErrors) throw new Error("Saved MCP display names are invalid.");
  return presentation;
}

export function configRevision(fileRevision: string, presentation: McpPresentation | null): string {
  return presentation
    ? new Bun.CryptoHasher("sha256")
        .update(fileRevision)
        .update("\0")
        .update(presentation.revision)
        .digest("hex")
    : fileRevision;
}
