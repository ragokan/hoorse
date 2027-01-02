import { Error as ToolError } from "@opencode/plugin/promise/tool";

const archiveRefusals: Record<string, string> = {
  stale_revision: "The sessions changed. Inspect them again before archiving.",
  unknown:
    "The host could not verify the archive state. Check the host connection, inspect again and retry.",
};

export class ArchiveError extends ToolError {
  constructor(
    readonly code: string,
    message = archiveRefusals[code] ?? code,
    readonly progress?: ArchiveProgress,
  ) {
    super({ message });
  }
}

export interface ArchiveProgress {
  confirmedSessionIDs: string[];
  unconfirmedSessionIDs: string[];
}
