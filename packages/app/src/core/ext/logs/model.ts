// Dates through ../format.
// Settings → Logs shows only each host's own problems: apps no longer report theirs,
// and a daemon lists no client logs.
import { formatDateTime, formatTimeOfDay } from "../format";
import { APP_NAME } from "../../native/app-channel";
import {
  formatProblemAsText,
  PROBLEM_ERROR_RETENTION_MS,
  PROBLEM_WARN_RETENTION_MS,
  type ProblemEntry,
} from "@hoorse/protocol/problem-log";
import type { ProblemLogView } from "@hoorse/protocol/messages";

export type LevelFilter = "all" | "error" | "warn";
/** "all", or one host's `host:<serverId>`. */
export type SourceFilter = "all" | `host:${string}`;
/** An older daemon also lists the logs clients reported; the page reads only its own. */
export interface HostLogsListing {
  daemon: ProblemLogView;
}

/** What one Clear sends to a host: its whole log, or only `ids`. */
export interface ClearTarget {
  serverId: string;
  ids?: string[];
}

/** One host's daemon log. */
export interface ProblemGroup {
  key: string;
  title: string;
  serverId: string;
  entries: ProblemEntry[];
  /** New problems turned away because the log was full. */
  refused: number;
}

export function hostProblemGroup(input: {
  serverId: string;
  hostLabel: string;
  listing: HostLogsListing;
}): ProblemGroup {
  const { serverId, hostLabel, listing } = input;
  return {
    key: `${serverId}:daemon`,
    title: `${hostLabel} daemon`,
    serverId,
    entries: listing.daemon.entries,
    refused: listing.daemon.refused,
  };
}

export function filterEntries(entries: ProblemEntry[], level: LevelFilter): ProblemEntry[] {
  return level === "all" ? entries : entries.filter((entry) => entry.level === level);
}

export function sourceShowsHost(source: SourceFilter, serverId: string): boolean {
  return source === "all" || source === `host:${serverId}`;
}

/**
 * Clears a whole log with All levels; a level filter deletes exact shown IDs so hidden levels and
 * later arrivals survive. Callers pass null for offline, unread or stale host logs.
 */
export function clearTargets(
  hosts: readonly { serverId: string; group: ProblemGroup | null }[],
  level: LevelFilter = "all",
): ClearTarget[] {
  const targets: ClearTarget[] = [];
  for (const { serverId, group } of hosts) {
    if (!group) continue;
    if (level === "all") {
      targets.push({ serverId });
      continue;
    }
    const ids = filterEntries(group.entries, level).map((entry) => entry.id);
    if (ids.length) targets.push({ serverId, ids });
  }
  return targets;
}

/** Plain text for an agent or an issue: each group's title, then its entries in full. */
export function formatGroupsAsText(groups: readonly ProblemGroup[], copiedAt = new Date()): string {
  const sections = [`${APP_NAME} problem log, copied ${copiedAt.toISOString()}`];
  for (const group of groups) {
    if (group.entries.length === 0) continue;
    sections.push(
      [`== ${group.title} ==`, ...group.entries.map((entry) => formatProblemAsText(entry))].join(
        "\n\n",
      ),
    );
  }
  return sections.join("\n\n");
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long entries stay, from the retention the hosts apply, so the page cannot disagree with them. */
export function describeRetention(): string {
  const warning = PROBLEM_WARN_RETENTION_MS / DAY_MS;
  const error = PROBLEM_ERROR_RETENTION_MS / DAY_MS;
  return `A warning goes ${warning} days after it last happened, an error ${error} days after; a problem that keeps happening stays. Delete and Clear remove entries at once.`;
}

export function describeOccurrences(entry: ProblemEntry, now: Date): string {
  const times = entry.count === 1 ? "Once" : `${entry.count} times`;
  const last = formatSeenAt(entry.lastSeenAt, now);
  if (entry.count === 1) return `${times}, ${last}`;
  return `${times}, last ${last}, first ${formatSeenAt(entry.firstSeenAt, now)}`;
}

function formatSeenAt(iso: string, now: Date): string {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) return formatTimeOfDay(at);
  return formatDateTime(at).replace(/, \d{4},/, ",");
}
