import { parseDelegatedToolName } from "../../../core/index";

function normalizeToolName(name: string): string {
  return name.trim().toLowerCase();
}

const NATIVE_HOORSE_TOOLS = new Set([
  "hosts",
  "models",
  "peer_send",
  "peer_status",
  "subagent_send",
  "subagent_status",
  "subagent_list",
  "subagent_wait",
  "subagent_cancel",
  "subagent_archive",
]);

export function isHoorseToolName(name: string): boolean {
  return getHoorseToolLeafName(name) !== null;
}

export function getHoorseToolLeafName(name: string): string | null {
  const normalized = normalizeToolName(name);
  if (NATIVE_HOORSE_TOOLS.has(normalized)) return normalized;
  // A web tool has no catalog entry: its search or fetch detail names and icons it.
  const delegated = parseDelegatedToolName(normalized);
  if (delegated) return delegated.namespace === "delegation" ? delegated.leaf : null;
  if (normalized.includes("__")) {
    const segments = normalized.split("__").filter((s) => s.length > 0);
    if (
      segments.length >= 3 &&
      segments[0] === "mcp" &&
      (segments[1] === "hoorse" || segments[1].startsWith("hoorse_"))
    ) {
      return segments.slice(2).join("__");
    }
    return null;
  }
  if (normalized.includes(".")) {
    const firstSegment = normalized.split(".")[0];
    if (firstSegment === "hoorse" || firstSegment.startsWith("hoorse_")) {
      return normalized.split(".").slice(1).join(".");
    }
    return null;
  }
  return normalized.startsWith("hoorse_") && !normalized.startsWith("hoorse__")
    ? normalized.slice("hoorse_".length)
    : null;
}
