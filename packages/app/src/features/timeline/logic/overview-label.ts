import { householdChrome } from "../../../app/layout/household-chrome";
import type { OverviewSummary } from "./overview-model";

function joinSummaryParts(parts: string[], conjunction: string): string {
  if (parts.length === 0) {
    return "";
  }
  let joined = parts[0] ?? "";
  if (parts.length === 2) {
    joined = `${parts[0]} ${conjunction} ${parts[1]}`;
  } else if (parts.length > 2) {
    joined = `${parts.slice(0, -1).join(", ")}, ${conjunction} ${parts.at(-1)}`;
  }
  const firstCharacter = joined[0];
  return firstCharacter ? `${firstCharacter.toLocaleUpperCase()}${joined.slice(1)}` : joined;
}

/**
 * One line of what a stretch of agent work did, such as "Edited 2 files and ran 3 commands".
 * Leading parts come first among the work, for summaries that count more than tool calls.
 *
 * Agents that wait on the person or errored are a clause of their own ahead of the work, set apart
 * by a dot: they are other subjects, and a phone's row of two lines cuts the end of a long label.
 */
export function overviewSummaryLabel(
  summary: OverviewSummary,
  leadingParts: readonly string[] = [],
): string {
  const words = householdChrome().stepsLabel?.(summary);
  if (words) return [...leadingParts, words].join(" · ");
  const attention: string[] = [];
  if (summary.agentRequestCount > 0) {
    attention.push(
      summary.agentRequestCount === 1
        ? `${summary.agentRequestCount} agent needs you`
        : `${summary.agentRequestCount} agents need you`,
    );
  }
  if (summary.agentErrorCount > 0) {
    attention.push(
      summary.agentErrorCount === 1
        ? `${summary.agentErrorCount} agent errored`
        : `${summary.agentErrorCount} agents errored`,
    );
  }
  const parts = [...leadingParts];
  const entries = [
    [
      summary.thoughtCount,
      `thought ${summary.thoughtCount} ${summary.thoughtCount === 1 ? "time" : "times"}`,
    ],
    [
      summary.editedFileCount,
      summary.editedFileCount === 1
        ? `edited ${summary.editedFileCount} file`
        : `edited ${summary.editedFileCount} files`,
    ],
    [
      summary.commandCount,
      summary.commandCount === 1
        ? `ran ${summary.commandCount} command`
        : `ran ${summary.commandCount} commands`,
    ],
    [
      summary.readFileCount,
      summary.readFileCount === 1
        ? `read ${summary.readFileCount} file`
        : `read ${summary.readFileCount} files`,
    ],
    [
      summary.searchCount,
      summary.searchCount === 1
        ? `searched ${summary.searchCount} time`
        : `searched ${summary.searchCount} times`,
    ],
    [
      summary.otherToolCount,
      summary.otherToolCount === 1
        ? `used ${summary.otherToolCount} other tool`
        : `used ${summary.otherToolCount} other tools`,
    ],
  ] as const;
  for (const [count, label] of entries) {
    if (count > 0) {
      parts.push(label);
    }
  }
  for (const [action, count] of Object.entries(summary.hoorseActions)) {
    parts.push(
      count === 1 ? action.toLocaleLowerCase() : `${action.toLocaleLowerCase()} ×${count}`,
    );
  }
  if (summary.agentMessageCount > 0) {
    parts.push(
      summary.agentMessageCount === 1
        ? `got ${summary.agentMessageCount} agent message`
        : `got ${summary.agentMessageCount} agent messages`,
    );
  }
  const clauses = [joinSummaryParts(attention, "and"), joinSummaryParts(parts, "and")].filter(
    Boolean,
  );
  return clauses.join(" · ");
}

