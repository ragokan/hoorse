// Test helpers for the watch tests: recorded GraphQL answers and a scripted `gh` whose replies the test
// can change between calls. Not imported by product code.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readGhCalls, writeGhShim } from "./fake-gh";
import type { WatchSnapshot } from "./watch-diff";

export interface GhRule {
  /** Every string must appear in the call's joined arguments. An empty list matches every call. */
  includes?: string[];
  stdout?: string;
  stderr?: string;
  code?: number;
  delayMs?: number;
}

export interface ScriptedGh {
  path: string;
  env: { PATH: string };
  /** Replace the rules; the first rule that matches a call answers it. */
  set(rules: GhRule[]): void;
  calls(): string[][];
}

/** An executable `gh` that reads `rules.json` on every call, so a test can change what GitHub says. */
export function installScriptedGh(dir: string, rules: GhRule[] = []): ScriptedGh {
  mkdirSync(dir, { recursive: true });
  const rulesFile = join(dir, ".rules.json");
  const callsFile = join(dir, ".calls.jsonl");
  rmSync(callsFile, { force: true });
  const set = (next: GhRule[]) => writeFileSync(rulesFile, JSON.stringify(next));
  set(rules);
  const scriptFile = join(dir, ".scripted-gh.mjs");
  writeFileSync(
    scriptFile,
    [
      "import { appendFileSync, readFileSync } from 'node:fs';",
      `const rulesFile = ${JSON.stringify(rulesFile)};`,
      `const callsFile = ${JSON.stringify(callsFile)};`,
      "const args = process.argv.slice(2);",
      "const joined = args.join(' ');",
      "appendFileSync(callsFile, JSON.stringify(args) + '\\n');",
      "const rules = JSON.parse(readFileSync(rulesFile, 'utf8'));",
      "const rule = rules.find((entry) => (entry.includes ?? []).every((part) => joined.includes(part)));",
      "if (!rule) {",
      "  process.stderr.write('scripted gh: no rule for ' + joined.slice(0, 200) + '\\n');",
      "  process.exit(1);",
      "}",
      "if (rule.delayMs) await Bun.sleep(rule.delayMs);",
      "if (rule.stdout) process.stdout.write(rule.stdout);",
      "if (rule.stderr) process.stderr.write(rule.stderr);",
      "process.exit(rule.code ?? 0);",
      "",
    ].join("\n"),
  );
  return { ...writeGhShim(dir, scriptFile), set, calls: () => readGhCalls(callsFile) };
}

export interface FixtureCheck {
  name: string;
  conclusion: "SUCCESS" | "FAILURE" | "NEUTRAL" | null;
}

export interface FixtureNode {
  kind: "pr" | "issue";
  title?: string;
  url?: string;
  state?: "OPEN" | "CLOSED" | "MERGED";
  draft?: boolean;
  review?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  checks?: FixtureCheck[];
  comments?: number;
  lastCommentBy?: string | null;
  /** The comments themselves, `made` and `edited` in minutes; absent: `comments` of them are made up. */
  thread?: { id: string; by: string | null; made: number; edited?: number }[];
  /** A pull request's reviews, `made` in minutes. */
  reviews?: { id: string; by: string; state: string; made: number }[];
  /** The pull request's head commit; absent: one per number. */
  head?: string;
  /** The item's project Status: a name, or null for a board item that has none. Absent: no project items at all. */
  status?: string | null;
}

/** The time of a recorded comment or review, `minute` minutes into the fixture's day. */
export function stamp(minute: number): string {
  return new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString();
}

/** A recorded node's comments: its `thread`, else `comments` of them, the newest by `lastCommentBy`. */
function commentsOf(number: number, node: FixtureNode) {
  const made =
    node.thread ??
    Array.from({ length: node.comments ?? 0 }, (_, index) => ({
      id: `IC_${number}_${index}`,
      by:
        index + 1 === node.comments && node.lastCommentBy !== undefined
          ? node.lastCommentBy
          : "alice",
      made: index,
      edited: undefined,
    }));
  return {
    nodes: made.map((comment) => ({
      id: comment.id,
      author: comment.by === null ? null : { login: comment.by },
      createdAt: stamp(comment.made),
      updatedAt: stamp(comment.edited ?? comment.made),
      lastEditedAt: comment.edited === undefined ? null : stamp(comment.edited),
    })),
  };
}

/** One recorded alias value, shaped like the answer to the watch query. */
export function recordedNode(repo: string, number: number, node: FixtureNode) {
  const base = {
    title: node.title ?? `Item ${number}`,
    url:
      node.url ?? `https://github.com/${repo}/${node.kind === "pr" ? "pull" : "issues"}/${number}`,
    state: node.state ?? "OPEN",
    comments: commentsOf(number, node),
    ...(node.status === undefined
      ? {}
      : {
          projectItems: {
            nodes: [
              {
                project: { title: "Rendair v2" },
                fieldValueByName: node.status === null ? null : { name: node.status },
              },
            ],
          },
        }),
  };
  if (node.kind === "issue") return { __typename: "Issue", ...base };
  return {
    __typename: "PullRequest",
    ...base,
    isDraft: node.draft ?? false,
    merged: node.state === "MERGED",
    reviewDecision: node.review ?? null,
    reviews: {
      nodes: (node.reviews ?? []).map((review) => ({
        id: review.id,
        author: { login: review.by },
        state: review.state,
        submittedAt: stamp(review.made),
      })),
    },
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
    baseRefName: "main",
    headRefName: `branch-${number}`,
    headRefOid: node.head ?? `head-${number}`,
    statusCheckRollup: node.checks
      ? {
          contexts: {
            nodes: node.checks.map((check) => ({
              __typename: "CheckRun",
              name: check.name,
              status: check.conclusion === null ? "IN_PROGRESS" : "COMPLETED",
              conclusion: check.conclusion,
            })),
          },
        }
      : null,
  };
}

/** GitHub's error for an alias it could not resolve, as gh prints it with the partial data. */
export function notFoundError(index: number, number: number) {
  return {
    type: "NOT_FOUND",
    path: ["repository", `r${index}`],
    message: `Could not resolve to an issue or pull request with the number of ${number}.`,
  };
}

/**
 * A recorded answer for one repository: the numbers in alias order r0, r1, … as the query asks. A null
 * node is an alias GitHub could not resolve; `errors` are the GraphQL errors that came with it.
 */
export function recordedRepo(
  repo: string,
  nodes: [number, FixtureNode | null][],
  viewer: string | null = "ragokan",
  errors: unknown[] = [],
) {
  const repository: Record<string, unknown> = { nameWithOwner: repo };
  nodes.forEach(([number, node], index) => {
    repository[`r${index}`] = node === null ? null : recordedNode(repo, number, node);
  });
  return {
    data: { ...(viewer === null ? {} : { viewer: { login: viewer } }), repository },
    ...(errors.length > 0 ? { errors } : {}),
  };
}

/** `comments` of a thread, the newest by `lastCommentBy`. */
export type SnapInput = Partial<WatchSnapshot> & {
  comments?: number;
  lastCommentBy?: string | null;
};

/** An open pull request with a check still running and `over` applied; its thread follows `comments`. */
export function snap({ comments = 0, lastCommentBy, ...over }: SnapInput = {}): WatchSnapshot {
  return {
    state: "open",
    checks: "pending",
    failed: [],
    review: "required",
    status: null,
    passed: 3,
    total: 9,
    ...over,
    thread: over.thread ?? thread(comments, lastCommentBy),
  };
}

/** `count` comments as a reading lists them, the newest by `last`. */
export function thread(count: number, last: string | null | undefined): WatchSnapshot["thread"] {
  return Array.from({ length: count }, (_, index) => ({
    id: `c${index}`,
    by: index + 1 === count && last !== undefined ? last : "alice",
    made: index + 1,
    at: index + 1,
  }));
}
