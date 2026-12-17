// Pure display helpers for the Work card: branch truncation, the Linked clock, check status,
// link and repository status parts, the "N uncommitted files" copy and the Watching value.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9
import {
  checksLabel,
  WATCH_EVENTS,
  type BranchPr,
  type ChecksSummary,
  type LineTotal,
  type LinkState,
  type RepoState,
  type WatchEvent,
  type WorkLink,
} from "@hoorse/protocol/work";
import { formatDiffCount } from "../composer/tracks/diff-stat";

/** The branch text keeps its leading path segment and its tail ("perf/…-675-rare"). */
export function middleTruncate(text: string, max = 15): string {
  if (text.length <= max) return text;
  const slash = text.indexOf("/");
  const head = slash > 0 && slash < Math.min(max - 2, text.length - 3) ? slash + 1 : Math.ceil((max - 1) / 2);
  const tail = max - head - 1;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/** Local 24-hour HH:MM of an epoch ms (the Linked row's "14:06"). */
export function clockTime(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** What the Links row shows at its right: the checks state with its label, a word, or nothing. */
export type StatusPart =
  | { kind: "checks"; state: ChecksSummary["state"]; label: string }
  | { kind: "merged" }
  | { kind: "draft" }
  | { kind: "closed" }
  | { kind: "none" };

/** A pull request's own state word or checks; null when the live state has nothing to say. */
export function prStatus(state: LinkState | undefined): StatusPart {
  if (!state) return { kind: "none" };
  if (state.state === "merged") return { kind: "merged" };
  if (state.state === "draft") return { kind: "draft" };
  if (state.state === "closed") return { kind: "closed" };
  const checks = state.checks;
  const label = checksLabel(checks);
  if (checks && label) return { kind: "checks", state: checks.state, label };
  return { kind: "none" };
}

/** A branch pull request's status word or checks (the Repository PR row). */
export function branchPrStatus(pr: BranchPr, state?: LinkState): StatusPart {
  if (pr.state === "merged") return { kind: "merged" };
  if (pr.state === "draft") return { kind: "draft" };
  if (pr.state === "closed") return { kind: "closed" };
  const checks = pr.checks ?? state?.checks;
  const label = checksLabel(checks);
  if (checks && label) return { kind: "checks", state: checks.state, label };
  return { kind: "none" };
}

/** A link's row status: a StatusPart, or an issue parent's merged/total child count. */
export type LinkRowStatus = StatusPart | { kind: "count"; merged: number; total: number };

/** The Links row status of a link: an issue with children counts merged/total; a PR its state or checks; no state none. */
export function linkStatus(
  link: WorkLink,
  links: readonly WorkLink[],
  states: Readonly<Record<string, LinkState>>,
): LinkRowStatus {
  const state = states[link.ref];
  const children = links.filter((candidate) => candidate.parent === link.ref);
  if (link.kind === "issue") {
    if (children.length > 0) {
      const merged = children.filter((child) => states[child.ref]?.state === "merged").length;
      return { kind: "count", merged, total: children.length };
    }
    if (!state) return { kind: "none" };
    if (state.state === "closed") return { kind: "closed" };
    if (state.state === "merged") return { kind: "merged" };
    return { kind: "none" };
  }
  return prStatus(state);
}

/** The diff counts copy: the +A and −R parts, omitted when nothing changed. */
export function diffParts(files: number, added: number, removed: number): { added: string; removed: string } | null {
  if (files <= 0) return null;
  return { added: `+${added}`, removed: `−${removed}` };
}

/** A branch's total since the default branch as the composer's pill writes it ("+5.2k" "−816"); null without one. */
export function totalParts(total: LineTotal | undefined): { added: string; removed: string } | null {
  if (!total || (total.added <= 0 && total.removed <= 0)) return null;
  return { added: `+${formatDiffCount(total.added)}`, removed: `−${formatDiffCount(total.removed)}` };
}

/** The total's tooltip and spoken label, with the exact counts. */
export function totalLabel(total: LineTotal): string {
  return `Since the default branch: +${total.added} −${total.removed}`;
}

/** The ahead/behind suffix of a checkout's branch line (" · ↑2", " · ↑2 ↓1" when behind). */
export function trackingSuffix(ahead: number, behind: number): string {
  const parts: string[] = [];
  if (ahead > 0) parts.push(`↑${ahead}`);
  if (behind > 0) parts.push(`↓${behind}`);
  return parts.length ? ` · ${parts.join(" ")}` : "";
}

/** "N more checkout(s)". */
export function moreCheckoutsLabel(count: number): string {
  return `${count} more ${count === 1 ? "checkout" : "checkouts"}`;
}

/** "N more worktree(s)": the worktrees a repository folds behind its toggle. */
export function moreWorktreesLabel(count: number): string {
  return `${count} more ${count === 1 ? "worktree" : "worktrees"}`;
}

/** "3 uncommitted files" / "No uncommitted changes". */
export function uncommittedLabel(files: number): string {
  if (files <= 0) return "No uncommitted changes";
  return `${files} uncommitted ${files === 1 ? "file" : "files"}`;
}

/** The repository section's title and right note ("Repositories" + "in rendair", or "Repository"). */
export function repositoryHeading(repo: RepoState): { title: string; note: string | null } {
  if (repo.kind === "tree") return { title: "Repository", note: null };
  return { title: "Repositories", note: `in ${repo.root}` };
}

/** The Linked row value: "Build · 14:06", or just the time when no agent was recorded. */
export function linkedLabel(link: WorkLink): string {
  const time = clockTime(link.added);
  return link.agent ? `${link.agent} · ${time}` : time;
}

/** The Watching row's value: the link's watch in WATCH_EVENTS order, lower case, "comment" as "comments"; null when nothing is watched. */
export function watchLabel(watch: readonly WatchEvent[] | undefined): string | null {
  const events = WATCH_EVENTS.filter((event) => watch?.includes(event) === true);
  if (events.length === 0) return null;
  return events.map((event) => (event === "comment" ? "comments" : event)).join(", ");
}
