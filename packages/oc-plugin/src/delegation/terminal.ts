import type { SessionInfo } from "@opencode/client";

/** Native retains the previous outcome/idle while a newer execution is running. */
export function terminalSession(session: Pick<SessionInfo, "outcome" | "time">) {
  return (
    (session.outcome === "succeeded" ||
      session.outcome === "failed" ||
      session.outcome === "interrupted") &&
    session.time.idle !== undefined &&
    (session.time.busy === undefined || session.time.busy <= session.time.idle)
  );
}

/**
 * Where a session's turns stand: native sets `busy` when a turn starts and advances `idle` when it
 * ends. A reader that compares two markers learns that a turn ran between its reads, even one that
 * began and ended without any `session.active` read seeing it.
 */
export function turnMarker(session: Pick<SessionInfo, "time">) {
  return `${session.time.busy ?? ""}/${session.time.idle ?? ""}`;
}

export function readyForAutomaticArchive(
  session: Pick<SessionInfo, "outcome" | "time">,
  afterMs: number,
) {
  return (
    terminalSession(session) &&
    session.time.idle !== undefined &&
    Date.now() >= session.time.idle + afterMs
  );
}

/** Ten idle minutes unless the plugin's `autoArchiveAfterMs` option says otherwise. */
const DEFAULT_AUTO_ARCHIVE_MS = 600_000;

export function autoArchiveAfterMs(options: { autoArchiveAfterMs?: unknown }) {
  return typeof options.autoArchiveAfterMs === "number"
    ? options.autoArchiveAfterMs
    : DEFAULT_AUTO_ARCHIVE_MS;
}
