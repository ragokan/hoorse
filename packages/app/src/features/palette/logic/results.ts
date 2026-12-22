// Uses compareText in place of localeCompare; `compareResultSections` is exported for the NSH Command items.
import { compareText, type SessionInfo, type SessionNode } from "../../../core";
import { scoreMatch, tokenizeQuery } from "@hoorse/protocol/search/text-match";
import type { CommandCenterContribution } from "./contributions";

/** Sections that reorder by how well they match the query. */
const CONTRIBUTION_SECTION_BAND = 0;
/** Sections pinned below every contribution section regardless of match quality. */
export const PINNED_SECTION_BAND = 1;

/** Every query token matched something the user can read on the row. */
const VISIBLE_FIELD_RANK = 0;
/** At least one token only matched a hidden keyword. */
const KEYWORD_FIELD_RANK = 1;

const FIELD_START_RANK = 0;
const WORD_START_RANK = 1;
const INSIDE_WORD_RANK = 2;
const SCATTERED_RANK = 3;

interface CommandCenterScore {
  /** VISIBLE_FIELD_RANK or KEYWORD_FIELD_RANK. Compared before match quality. */
  fieldRank: number;
  matchRank: number;
  /** The loosest token's match class, with field and word starts treated alike. */
  matchClass: number;
}

/**
 * Rank by which fields matched before ranking by how well they matched. A row whose visible
 * label matches always outranks one that only matches through a hidden keyword, however good
 * the keyword match is.
 *
 * This keeps aliases such as "schedule", "repo", and "hotkeys" searchable without giving
 * them precedence over controls that display those words.
 */
function compareCommandCenterScores(left: CommandCenterScore, right: CommandCenterScore): number {
  return left.fieldRank - right.fieldRank || left.matchRank - right.matchRank;
}

interface CommandCenterFolderProject {
  projectId: string;
  name: string;
  iconDataUri: string | null;
  projectDirectory?: string;
  iconColor?: string;
}

export interface CommandCenterFolderResult {
  kind: "folder";
  id: string;
  title: string;
  subtitle: string;
  serverId: string;
  directory: string;
  project: CommandCenterFolderProject;
  activityAt: Date | null;
  archivedOnly?: boolean;
  sessionTitles?: readonly string[];
  run(): void;
}

export interface CommandCenterSessionResult {
  kind: "session";
  id: string;
  session: SessionInfo;
  serverId: string;
  /** Its subtree, for the row's status: a nested child's failure shows on the child and its parent. */
  node: SessionNode;
  title: string;
  subtitle: string;
  activityAt: Date | null;
  run(): void;
}

/** A session a pasted ID, mention or link names, on one host. Its subtitle names the host. */
export interface CommandCenterSessionIdResult {
  kind: "session-id";
  id: string;
  session: SessionInfo;
  serverId: string;
  title: string;
  subtitle: string;
  activityAt: Date | null;
  run(): void;
}

export interface CommandCenterFileResult {
  kind: "file";
  id: string;
  filePath: string;
  title: string;
  subtitle: string;
  run(): void;
}

interface CommandCenterContributionResult {
  kind: "contribution";
  id: string;
  contribution: CommandCenterContribution;
  /** How well this row matches the query. Absent when the query is empty. */
  score?: CommandCenterScore;
  run(): void | Promise<void>;
}

export type CommandCenterResult =
  | CommandCenterFolderResult
  | CommandCenterSessionResult
  | CommandCenterSessionIdResult
  | CommandCenterFileResult
  | CommandCenterContributionResult;

export interface CommandCenterResultSection {
  id: string;
  /** CONTRIBUTION_SECTION_BAND or PINNED_SECTION_BAND. Compared before anything else. */
  band: number;
  priority?: "normal" | "primary";
  rank: number;
  title?: string;
  /** Best score among this section's results. Absent when the query is empty. */
  score?: CommandCenterScore;
  results: readonly CommandCenterResult[];
}

interface MutableCommandCenterResultSection {
  id: string;
  band: number;
  priority?: "normal" | "primary";
  rank: number;
  title?: string;
  score?: CommandCenterScore;
  results: CommandCenterResult[];
}

/**
 * Fields a row can be matched on, split by whether the user can read them. A row that matches
 * only through `hidden` still matches, but always ranks below one whose `visible` text did.
 */
export interface CommandCenterSearchFields {
  visible: readonly string[];
  hidden: readonly string[];
}

function scoreTokenAtLeftEdge(token: string, field: string): number | null {
  // The shared matcher can pick a later whole word over a leading prefix.
  // Ending a word must not promote a result while the user is still typing.
  if (field.toLowerCase().startsWith(token)) return FIELD_START_RANK;
  const score = scoreMatch(token, field);
  if (!score) return null;
  // With the leading prefix checked, tiers 1–3 imply a word start; 4 is inside a word.
  if (score.tier <= 3) return WORD_START_RANK;
  return score.tier === 4 ? INSIDE_WORD_RANK : SCATTERED_RANK;
}

function scoreFields(
  tokens: readonly string[],
  fields: readonly string[],
  fieldRank: number,
): CommandCenterScore | null {
  let matchRank = 0;
  let matchClass = WORD_START_RANK;
  for (const token of tokens) {
    let best = Infinity;
    for (const field of fields) {
      const rank = scoreTokenAtLeftEdge(token, field);
      if (rank !== null) best = Math.min(best, rank);
      if (best === FIELD_START_RANK) break;
    }
    if (best === Infinity) return null;
    matchRank += best;
    matchClass = Math.max(matchClass, best);
  }
  return { fieldRank, matchRank, matchClass };
}

/**
 * The one definition of "how well did this row match", shared by every scored row kind. Null
 * means the row is filtered out, so scoring and filtering are the same pass — a separate boolean
 * predicate would throw this result away and force the token scan a second time.
 *
 * Matching is per-token (split on whitespace; every token must land in
 * some field), so token order does not matter and `lab des` finds "Label as Design". This can
 * only ever widen the result set: tokens hold no whitespace, so any token that was found in the
 * old space-joined haystack lies entirely within one field and is still found here.
 *
 * Subsequence matches stay within each word, so `lbl dsgn` finds "Label as Design"
 * while `labdes` cannot assemble a match across those words.
 */
function scoreSearchFields(
  tokens: readonly string[],
  fields: CommandCenterSearchFields,
): CommandCenterScore | null {
  const visible = scoreFields(tokens, fields.visible, VISIBLE_FIELD_RANK);
  if (visible) return visible;
  if (fields.hidden.length === 0) return null;
  return scoreFields(tokens, [...fields.visible, ...fields.hidden], KEYWORD_FIELD_RANK);
}

/** A disabled row stays in the list so search finds it, but selecting it does nothing. */
export function isCommandCenterResultDisabled(result: CommandCenterResult): boolean {
  return result.kind === "contribution" && result.contribution.disabled === true;
}

/** Join non-empty subtitle parts with " · ", dropping null/undefined/empty. */
export function joinSubtitleParts(parts: readonly (string | null | undefined)[]): string {
  return parts.filter((part): part is string => Boolean(part)).join(" · ");
}

/**
 * Field order carries no meaning: every token is scored against each field on its own, so
 * ["Mode", "Auto mode"] and its reverse both match "mode auto" and "auto mode".
 */
function contributionSearchFields(
  contribution: CommandCenterContribution,
): CommandCenterSearchFields {
  const visible =
    contribution.presentation.kind === "action"
      ? [contribution.presentation.title, contribution.presentation.subtitle ?? ""]
      : [...contribution.presentation.path];
  return { visible, hidden: contribution.keywords };
}

/**
 * `next` with the rows `previous` listed keeping their order, section by section; new rows follow them. Command scrolls
 * to the highlighted row whenever its place changes, so an open list keeps its order while live activity would re-sort it.
 */
export function keepResultOrder(
  previous: readonly CommandCenterResultSection[],
  next: readonly CommandCenterResultSection[],
): CommandCenterResultSection[] {
  const places = new Map(previous.flatMap((section) => section.results.map((result, at) => [result.id, at] as const)));
  const place = (result: CommandCenterResult) => places.get(result.id) ?? Number.MAX_SAFE_INTEGER;
  return next.map((section) => ({ ...section, results: [...section.results].sort((a, b) => place(a) - place(b)) }));
}

/**
 * Order two sections. Total and transitive: the mixed case (one score present, one absent)
 * cannot occur, because scores exist exactly on band-0 sections with a non-empty query, band is
 * compared first so cross-band pairs never reach the score clause, and within band 0 either
 * every section has a score or none does.
 */
export function compareResultSections(
  left: CommandCenterResultSection,
  right: CommandCenterResultSection,
): number {
  if (left.band !== right.band) return left.band - right.band;
  const priorityDelta = Number(right.priority === "primary") - Number(left.priority === "primary");
  if (priorityDelta !== 0) return priorityDelta;
  if (left.score && right.score) {
    const delta = compareCommandCenterScores(left.score, right.score);
    if (delta !== 0) return delta;
  }
  return left.rank - right.rank || compareText(left.id, right.id);
}

function resultScore(result: CommandCenterResult): CommandCenterScore | undefined {
  return result.kind === "contribution" ? result.score : undefined;
}

/** Rows shown when nothing has been typed, per pinned category. */
const DEFAULT_CATEGORY_RESULT_LIMIT = 5;

/** A built-in row (folder or agent) that orders by how recently it saw activity. */
export interface CommandCenterRecentRow {
  activityAt: Date | null;
}

/** Most recent first. A row with no timestamp sorts after every row that has one. */
function compareByRecency(left: CommandCenterRecentRow, right: CommandCenterRecentRow) {
  return (right.activityAt?.getTime() ?? 0) - (left.activityAt?.getTime() ?? 0);
}

/**
 * Built-in rows with the same field visibility and match class sort directly by recency.
 * The position of a matching word in a title should not make it jump past a newer row.
 */
function compareBuiltInScores(left: CommandCenterScore, right: CommandCenterScore): number {
  return left.fieldRank - right.fieldRank || left.matchClass - right.matchClass;
}

/**
 * Filter and rank already-built rows. Rows in, rows out — building them needs translations,
 * navigation callbacks and the project tree, none of which matching cares about, so that stays
 * with the caller and this stays testable without mounting React.
 *
 * Rows rank by `compareBuiltInScores`; rows that rank equally, including every row of an empty
 * query, go most recent first.
 */
export function filterAndRankBuiltInResults<Row extends CommandCenterRecentRow>(
  rows: readonly Row[],
  query: string,
  fieldsOf: (row: Row) => CommandCenterSearchFields,
  emptyLimit = DEFAULT_CATEGORY_RESULT_LIMIT,
): Row[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) {
    return [...rows].sort(compareByRecency).slice(0, emptyLimit);
  }

  const scored: { row: Row; score: CommandCenterScore }[] = [];
  for (const row of rows) {
    const score = scoreSearchFields(tokens, fieldsOf(row));
    if (score) scored.push({ row, score });
  }
  scored.sort(
    (left, right) =>
      compareBuiltInScores(left.score, right.score) || compareByRecency(left.row, right.row),
  );
  return scored.map((entry) => entry.row);
}

export function buildContributionSections(
  contributions: readonly CommandCenterContribution[],
  query: string,
  options: { includeQueryOnly?: boolean } = {},
): CommandCenterResultSection[] {
  const groups = new Map<string, MutableCommandCenterResultSection>();
  const registryIndexById = new Map<string, number>();
  const tokens = tokenizeQuery(query);
  const hasQuery = tokens.length > 0;

  for (const [index, contribution] of contributions.entries()) {
    if (contribution.visibility === "query" && !hasQuery && !options.includeQueryOnly) continue;
    let score: CommandCenterScore | undefined;
    if (hasQuery) {
      // The score is the filter: null means no token found a home, so the row is out.
      const matched = scoreSearchFields(tokens, contributionSearchFields(contribution));
      if (!matched) continue;
      score = matched;
    }
    const existing = groups.get(contribution.group);
    const title =
      contribution.presentation.kind === "action"
        ? contribution.presentation.sectionTitle
        : undefined;
    const section: MutableCommandCenterResultSection = existing ?? {
      id: contribution.group,
      band: CONTRIBUTION_SECTION_BAND,
      rank: contribution.groupRank,
      title,
      results: [],
    };
    registryIndexById.set(contribution.id, index);
    if (contribution.priority === "primary") section.priority = "primary";
    section.results.push({
      kind: "contribution",
      id: contribution.id,
      contribution,
      score,
      run: contribution.run,
    });
    if (score && (!section.score || compareCommandCenterScores(score, section.score) < 0)) {
      section.score = score;
    }
    groups.set(contribution.group, section);
  }

  const sections = [...groups.values()];
  for (const section of sections) {
    section.results.sort((left, right) => {
      const leftPriority = left.kind === "contribution" && left.contribution.priority === "primary";
      const rightPriority =
        right.kind === "contribution" && right.contribution.priority === "primary";
      const priorityDelta = Number(rightPriority) - Number(leftPriority);
      if (priorityDelta !== 0) return priorityDelta;
      const leftScore = resultScore(left);
      const rightScore = resultScore(right);
      const delta = leftScore && rightScore ? compareCommandCenterScores(leftScore, rightScore) : 0;
      if (delta !== 0) return delta;
      return (registryIndexById.get(left.id) ?? 0) - (registryIndexById.get(right.id) ?? 0);
    });
  }
  if (hasQuery) return sections.sort(compareResultSections);
  return sections.sort(
    (left, right) => Number(right.priority === "primary") - Number(left.priority === "primary"),
  );
}

export function preserveActiveResultId(
  activeId: string | null,
  results: readonly CommandCenterResult[],
): string | null {
  if (activeId && results.some((result) => result.id === activeId)) return activeId;
  return results[0]?.id ?? null;
}

export function moveActiveResultId(
  activeId: string | null,
  results: readonly CommandCenterResult[],
  direction: "next" | "previous",
): string | null {
  if (results.length === 0) return null;
  const current = results.findIndex((result) => result.id === activeId);
  const delta = direction === "next" ? 1 : -1;
  let start = current;
  if (current < 0 && direction === "previous") start = 0;
  const next = (start + delta + results.length) % results.length;
  return results[next]!.id;
}
