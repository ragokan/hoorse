// Which tool call is a running command whose output so far shows while its details do. Core reads that output
// (`host.readLiveShellOutput`, from the shell's own output file).
import type { ToolCallDetail } from "../../../core/index";

/**
 * A shell tool call that is still running. OpenCode keeps its output out of the part until the
 * command ends (progress carries only `shellID`); the shell's own output file holds it meanwhile.
 */
export interface LiveShellOutputSource {
  sessionID: string;
  shellID: string;
}

export function liveShellOutputSource(
  tool: { status: string; detail?: ToolCallDetail; metadata?: Record<string, unknown> },
  sessionID: string | undefined,
): LiveShellOutputSource | undefined {
  const shellID = tool.metadata?.shellID;
  if (tool.status !== "running" || tool.detail?.type !== "shell") return undefined;
  if (typeof shellID !== "string" || !sessionID) return undefined;
  return { sessionID, shellID };
}
