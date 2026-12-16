import type { ConfigEntry } from "@opencode/client";

/**
 * Native merges config documents with later ones winning per key, so the limit is the last
 * document that sets `experimental.subagent_depth`. A later document that sets other experimental
 * keys only (say `automations`) must not hide an earlier document's limit. Unset means 1.
 */
export function subagentDepthLimit(entries: readonly ConfigEntry[]) {
  for (const entry of entries.toReversed())
    if (entry.type === "document" && entry.info.experimental?.subagent_depth !== undefined)
      return entry.info.experimental.subagent_depth;
  return 1;
}
