import { isRecord } from "@hoorse/protocol/guards";
import type { ToolCallDetail } from "../../../../core/index";
import { readDelegatedCalls, webToolDetail } from "../../../../core/index";

export interface DelegatedExecute {
  /** The call the card is named for, as the tool name and detail it would have had called directly. */
  lead: { toolName: string; detail: ToolCallDetail };
  /** How many calls the script made besides the lead. */
  more: number;
}

/**
 * Reads an `execute` card whose script reached only delegation and web tools. Those are direct
 * tools to an Agent that denies `execute`, with a catalog entry or a search or fetch detail of
 * their own; inside a script the card would otherwise read "Execute".
 *
 * The lead is the first call that failed, else the first interrupted, else the first call, so a
 * card that failed or was canceled says which call did. The lead's detail has its own fields and no result, and carries the script and what it
 * returned: the script may fetch, filter or combine, and native records no result per call.
 */
export function readDelegatedExecute(
  toolName: string,
  detail: ToolCallDetail | undefined,
  metadata: Record<string, unknown> | undefined,
): DelegatedExecute | undefined {
  if (toolName.trim().toLowerCase() !== "execute" || detail?.type !== "unknown") return undefined;
  // Without its code the card could not offer the script, so it stays as recorded.
  const code = isRecord(detail.input) ? detail.input.code : undefined;
  const calls = readDelegatedCalls(metadata);
  if (typeof code !== "string" || !calls) return undefined;
  const lead = calls.find((call) => call.failed) ?? calls.find((call) => call.interrupted) ?? calls[0];
  if (!lead) return undefined;
  const output = typeof detail.output === "string" && detail.output ? detail.output : undefined;
  const carried = {
    script: { code, ...(output ? { output } : {}) },
    ...(detail.files ? { files: detail.files } : {}),
  };
  return {
    more: calls.length - 1,
    lead: {
      toolName: lead.leaf,
      detail:
        lead.namespace === "web"
          ? {
              ...webToolDetail(lead.leaf === "webfetch" ? "webfetch" : "websearch", lead.input),
              ...carried,
            }
          : { type: "unknown", input: lead.input, output: null, ...carried },
    },
  };
}
