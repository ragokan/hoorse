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
import type { ColorToken } from "../../ui/text";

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

/**
 * What a link row shows besides its title: words (a pull request's state and review with its failing checks, an issue's project
 * Status), an issue's merged/total children and the checks. The three one-word kinds are the composer's `#` list, which knows only a state.
 */
export interface StatusFigures {
  kind: "status";
  /** "Changes requested · 1 failing", "Ready for review"; null when there are none (an issue with children only). */
  words: string | null;
  /** The words without the failing count ("Changes requested"), drawn where the full words would not fit; absent when they are the same. */
  brief?: string;
  /** An issue parent's merged and total children. */
  count: { merged: number; total: number } | null;
  checks: { state: ChecksSummary["state"]; label: string } | null;
  /** The words' colour: a pull request's state, an issue's project Status colour; absent for the secondary text colour. */
  tone?: ColorToken;
}

export type StatusPart = StatusFigures | { kind: "merged" } | { kind: "draft" } | { kind: "closed" } | { kind: "none" };

/** How many checks failed. */
export function failingCount(checks: ChecksSummary | undefined): number {
  if (checks?.state !== "fail") return 0;
  return checks.failing ?? Math.max(1, checks.failed?.length ?? 0);
}

const REVIEW_WORDS = { approved: "Approved", changes: "Changes requested", required: "Review required", none: "Ready" } as const;

/**
 * A pull request's state in words: Draft, Ready, Review required, Changes requested, Approved, Merged or Closed, and for an
 * open one the number of failing checks ("Changes requested · 1 failing").
 */
export function pullWords(pull: { state: LinkState["state"]; review?: LinkState["review"]; checks?: ChecksSummary }): string {
  const head = pullHead(pull);
  const failing = pull.state === "merged" || pull.state === "closed" ? 0 : failingCount(pull.checks);
  return failing > 0 ? `${head} · ${failing} failing` : head;
}

function pullHead(pull: { state: LinkState["state"]; review?: LinkState["review"] }): string {
  if (pull.state === "merged") return "Merged";
  if (pull.state === "closed") return "Closed";
  return pull.state === "draft" ? "Draft" : REVIEW_WORDS[pull.review ?? "none"];
}

/** A pull request's words in GitHub's colours: green while open and ready or approved, red for changes requested or failing checks. */
export function pullTone(pull: { state: LinkState["state"]; review?: LinkState["review"]; checks?: ChecksSummary }): ColorToken {
  if (pull.state === "merged") return "status-merged";
  if (pull.state === "closed") return "status-pill-danger";
  if (pull.state === "draft") return "foreground-muted";
  if (failingCount(pull.checks) > 0 || pull.review === "changes") return "status-pill-danger";
  return pull.review === "required" ? "status-pill-warning" : "status-pill-success";
}

/**
 * The colour of an item's own glyph, GitHub's for its state: green while open, purple for a merged pull request or a closed issue, red for
 * a closed pull request, muted for a draft or a state not read yet.
 */
export function stateColor(kind: WorkLink["kind"], state: LinkState["state"] | undefined): ColorToken {
  if (state === undefined || state === "draft") return "foreground-muted";
  if (state === "open") return "status-dot-success";
  return kind === "pr" && state === "closed" ? "status-dot-danger" : "status-merged";
}

const PROJECT_TONES: Record<string, ColorToken> = {
  GREEN: "status-pill-success",
  RED: "status-pill-danger",
  ORANGE: "status-pill-warning",
  YELLOW: "status-pill-idle",
  BLUE: "status-pill-running",
  PURPLE: "status-merged",
  PINK: "identity-fg-pink",
};

/** A project Status option's colour (GRAY … PURPLE) as the words' colour; grey or an unknown colour keeps the secondary text colour. */
export function projectTone(color: string | undefined): ColorToken | undefined {
  return color ? PROJECT_TONES[color.toUpperCase()] : undefined;
}

function pullStatus(pull: { state: LinkState["state"]; review?: LinkState["review"]; checks?: ChecksSummary }): StatusPart {
  const open = pull.state !== "merged" && pull.state !== "closed";
  const label = open ? checksLabel(pull.checks) : null;
  const words = pullWords(pull);
  const head = pullHead(pull);
  return {
    kind: "status",
    words,
    ...(head === words ? {} : { brief: head }),
    count: null,
    checks: pull.checks && label ? { state: pull.checks.state, label } : null,
    tone: pullTone(pull),
  };
}

/** A pull request's state, review and checks; none when the live state is not read. */
export function prStatus(state: LinkState | undefined): StatusPart {
  return state ? pullStatus(state) : { kind: "none" };
}

/** A branch pull request's state, review and checks (the Repository PR row); its review is the linked pull request's. */
export function branchPrStatus(pr: BranchPr, state?: LinkState): StatusPart {
  return pullStatus({ state: pr.state, review: state?.review, checks: pr.checks ?? state?.checks });
}

/** A link's row status: a StatusPart (an issue parent's merged/total children are its `count`). */
export type LinkRowStatus = StatusPart;

/**
 * The Links row status of a link: a pull request's state words and checks; an issue its project Status and, with children, their
 * merged/total count; a closed issue "Closed". Nothing when there is nothing to say.
 */
export function linkStatus(
  link: WorkLink,
  links: readonly WorkLink[],
  states: Readonly<Record<string, LinkState>>,
): LinkRowStatus {
  const state = states[link.ref];
  if (link.kind !== "issue") return prStatus(state);
  const children = links.filter((candidate) => candidate.parent === link.ref);
  const words = state?.project?.status ?? null;
  const tone = projectTone(state?.project?.color);
  const toned = tone ? { tone } : {};
  if (children.length > 0) {
    const merged = children.filter((child) => states[child.ref]?.state === "merged").length;
    return { kind: "status", words, count: { merged, total: children.length }, checks: null, ...toned };
  }
  if (!state) return { kind: "none" };
  if (state.state === "closed") return { kind: "closed" };
  if (state.state === "merged") return { kind: "merged" };
  return words ? { kind: "status", words, count: null, checks: null, ...toned } : { kind: "none" };
}

/** A status read aloud and in the row's label: "Changes requested · 1 failing, 14 of 15 checks". */
export function statusText(status: LinkRowStatus): string {
  switch (status.kind) {
    case "none":
      return "";
    case "status": {
      const parts: string[] = [];
      if (status.words) parts.push(status.words);
      if (status.count) parts.push(`${status.count.merged} of ${status.count.total} merged`);
      if (status.checks) parts.push(`checks ${status.checks.label}`);
      return parts.join(" · ");
    }
    case "merged":
      return "Merged";
    case "draft":
      return "Draft";
    case "closed":
      return "Closed";
  }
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

/**
 * The branch says no more than a worktree's folder name: its last part is the name ("fix/token-xyz" for "token-xyz") or ends
 * it after a dash, as folders named after their repository do ("chat-width" for "hoorse-chat-width").
 */
export function branchRepeatsName(branch: string | null, name: string): boolean {
  if (branch === null) return false;
  const leaf = branch.slice(branch.lastIndexOf("/") + 1);
  return leaf === name || name.endsWith(`-${leaf}`);
}

/** "N more checkout(s)". */
export function moreCheckoutsLabel(count: number): string {
  return `${count} more ${count === 1 ? "checkout" : "checkouts"}`;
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
