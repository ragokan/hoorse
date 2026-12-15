import type { McpServer } from "@opencode/client";
import { FolderPolicy as FolderPolicySchema } from "@hoorse/protocol/app-validation";

type Policy = typeof FolderPolicySchema.infer;
/** The folder's MCP policy (`mcp.folder.get`); a server's `connection` is OpenCode's own status. */
export interface FolderPolicy extends Omit<Policy, "servers"> {
  servers: Record<
    string,
    Omit<Policy["servers"][string], "connection"> & { connection: McpServer["status"] | null }
  >;
}

/** Throws unless `value` is a policy. */
export function parseFolderPolicy(value: unknown): FolderPolicy {
  return FolderPolicySchema.assert(value) as FolderPolicy;
}
