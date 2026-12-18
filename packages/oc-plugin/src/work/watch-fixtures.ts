// Test helpers for the watch tests: recorded GraphQL answers and a scripted `gh` whose replies the test
// can change between calls. Not imported by product code.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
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
      "if (rule.delayMs) await new Promise((resolve) => setTimeout(resolve, rule.delayMs));",
      "if (rule.stdout) process.stdout.write(rule.stdout);",
      "if (rule.stderr) process.stderr.write(rule.stderr);",
      "process.exit(rule.code ?? 0);",
      "",
    ].join("\n"),
  );
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptFile)} "$@"\n`,
  );
  chmodSync(gh, 0o755);
  return {
    path: dir,
    env: { PATH: `${dir}:${process.env.PATH ?? ""}` },
    set,
    calls() {
      try {
        return readFileSync(callsFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[]);
      } catch {
        return [];
      }
    },
  };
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
  /** The item's project Status: a name, or null for a board item that has none. Absent: no project items at all. */
  status?: string | null;
}

/** The newest comment of a recorded node: by `lastCommentBy`, by nobody (null), or none at all. */
function commentNodes(node: FixtureNode) {
  if (!node.comments) return [];
  if (node.lastCommentBy === null) return [{ author: null }];
  return [{ author: { login: node.lastCommentBy ?? "alice" } }];
}

/** One recorded alias value, shaped like the answer to the watch query. */
export function recordedNode(repo: string, number: number, node: FixtureNode) {
  const base = {
    title: node.title ?? `Item ${number}`,
    url:
      node.url ?? `https://github.com/${repo}/${node.kind === "pr" ? "pull" : "issues"}/${number}`,
    state: node.state ?? "OPEN",
    comments: { totalCount: node.comments ?? 0, nodes: commentNodes(node) },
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
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
    baseRefName: "main",
    headRefName: `branch-${number}`,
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
