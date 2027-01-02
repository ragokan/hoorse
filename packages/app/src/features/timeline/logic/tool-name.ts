import { parseDelegatedToolName } from "../../../core/index";
import { getHoorseToolEntry } from "./display/catalog";

export function isHoorseToolName(name: string): boolean {
  return getHoorseToolLeafName(name) !== null;
}

/** A Hoorse tool's name in the catalog, called directly or through the `delegation` namespace. */
export function getHoorseToolLeafName(name: string): string | null {
  const normalized = name.trim().toLowerCase();
  if (getHoorseToolEntry(normalized)) return normalized;
  // A web tool has no catalog entry: its search or fetch detail names and icons it.
  const delegated = parseDelegatedToolName(normalized);
  return delegated?.namespace === "delegation" ? delegated.leaf : null;
}
