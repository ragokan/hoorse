import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { reportProblem, reportProblemOnce } from "../runtime/problems.js";

/** One warning per quiet period: twelve hours for automatic archive, a minute otherwise. */
export function archiveProblem(input: Parameters<typeof reportProblem>[0]) {
  const quietPeriodMs = input.code.startsWith("automatic_archive") ? 12 * 60 * 60_000 : 60_000;
  reportProblemOnce(input, quietPeriodMs);
}

const archiveRefusals: Record<string, string> = {
  stale_revision: "The sessions changed. Inspect them again before archiving.",
  automatic_archive_held:
    "A permanent session, idle window, active automation, or pending work is holding this archive.",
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
