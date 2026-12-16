import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildWatchQuery,
  parseWatchResponse,
  queryWatchRepository,
  readWatched,
  refKey,
} from "./watch-graphql";
import { installScriptedGh, recordedRepo } from "./watch-fixtures";

let dir: string;
const savedPath = process.env.PATH;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "watch-graphql-"));
});

afterEach(async () => {
  process.env.PATH = savedPath;
  await rm(dir, { recursive: true, force: true });
});

test("the query reads the viewer and every number of one repository in one document", () => {
  const query = buildWatchQuery({ repo: "Acme/Widget", numbers: [679, 12] });
  expect(
    query.startsWith('query { viewer { login } repository(owner: "Acme", name: "Widget") {'),
  ).toBe(true);
  expect(query).toContain("nameWithOwner");
  expect(query).toContain("r0: issueOrPullRequest(number: 679)");
  expect(query).toContain("r1: issueOrPullRequest(number: 12)");
  // One document: a single query, a single viewer, a single repository.
  expect(query.match(/\bquery\b/g)).toHaveLength(1);
  expect(query.match(/viewer \{/g)).toHaveLength(1);
  expect(query.match(/repository\(/g)).toHaveLength(1);
  // The link fields the card reads, plus the extra ones of a watch, on both kinds.
  for (const field of [
    "reviewDecision",
    "mergeStateStatus",
    "statusCheckRollup",
    "isDraft",
    "merged",
    "comments(last: 1) { totalCount nodes { author { login } } }",
  ])
    expect(query).toContain(field);
  expect(query.match(/comments\(last: 1\)/g)).toHaveLength(4);
  // Quoting keeps a hostile repository name inside its string.
  expect(buildWatchQuery({ repo: 'a/b"c', numbers: [1] })).toContain('name: "b\\"c"');
});

test("a recorded pull request reads as a snapshot with its comments and failed checks", () => {
  const body = recordedRepo("Acme/Widget", [
    [
      679,
      {
        kind: "pr",
        review: "CHANGES_REQUESTED",
        checks: [
          { name: "Build", conclusion: "FAILURE" },
          { name: "Lint", conclusion: "FAILURE" },
          { name: "Unit", conclusion: "SUCCESS" },
        ],
        comments: 3,
        lastCommentBy: "alice",
      },
    ],
  ]);
  const parsed = parseWatchResponse(body, { repo: "acme/widget", numbers: [679] });
  expect(parsed?.viewer).toBe("ragokan");
  expect(parsed?.readings).toEqual([
    {
      ref: "Acme/Widget#679",
      number: 679,
      kind: "pr",
      url: "https://github.com/Acme/Widget/pull/679",
      snapshot: {
        state: "open",
        checks: "fail",
        failed: ["Build", "Lint"],
        review: "changes",
        comments: 3,
        lastCommentBy: "alice",
        passed: 1,
        total: 3,
      },
    },
  ]);
});

test("pending checks, a merged pull request, a draft and a closed issue", () => {
  const body = recordedRepo("Acme/Widget", [
    [
      1,
      {
        kind: "pr",
        checks: [
          { name: "a", conclusion: "SUCCESS" },
          { name: "b", conclusion: null },
        ],
      },
    ],
    [
      2,
      {
        kind: "pr",
        state: "MERGED",
        review: "APPROVED",
        checks: [{ name: "a", conclusion: "SUCCESS" }],
      },
    ],
    [3, { kind: "pr", draft: true }],
    [4, { kind: "issue", state: "CLOSED", comments: 2, lastCommentBy: "bob" }],
    [5, { kind: "issue" }],
  ]);
  const parsed = parseWatchResponse(body, { repo: "Acme/Widget", numbers: [1, 2, 3, 4, 5] });
  const by = (number: number) => parsed?.readings.find((entry) => entry.number === number);
  expect(by(1)?.snapshot).toMatchObject({ state: "open", checks: "pending", passed: 1, total: 2 });
  expect(by(2)?.snapshot).toMatchObject({ state: "merged", checks: "pass", review: "approved" });
  expect(by(3)?.snapshot).toMatchObject({ state: "open", checks: null, total: 0 });
  expect(by(4)).toMatchObject({ kind: "issue" });
  expect(by(4)?.snapshot).toEqual({
    state: "closed",
    checks: null,
    failed: [],
    review: null,
    comments: 2,
    lastCommentBy: "bob",
    passed: 0,
    total: 0,
  });
  expect(by(5)?.snapshot).toMatchObject({ comments: 0, lastCommentBy: null });
});

test("a deleted account's comment has no author, and a null alias has no reading", () => {
  const body = recordedRepo("Acme/Widget", [
    [7, { kind: "issue", comments: 4, lastCommentBy: null }],
    [8, null],
  ]);
  const parsed = parseWatchResponse(body, { repo: "Acme/Widget", numbers: [7, 8] });
  expect(parsed?.readings).toHaveLength(1);
  expect(parsed?.readings[0]?.snapshot).toMatchObject({ comments: 4, lastCommentBy: null });
});

test("an answer without a repository, or without a viewer, is read as far as it goes", () => {
  expect(
    parseWatchResponse({ data: { repository: null } }, { repo: "a/b", numbers: [1] }),
  ).toBeNull();
  expect(parseWatchResponse({ errors: [] }, { repo: "a/b", numbers: [1] })).toBeNull();
  expect(parseWatchResponse("nope", { repo: "a/b", numbers: [1] })).toBeNull();
  const noViewer = parseWatchResponse(recordedRepo("a/b", [[1, { kind: "issue" }]], null), {
    repo: "a/b",
    numbers: [1],
  });
  expect(noViewer?.viewer).toBeNull();
  expect(noViewer?.readings).toHaveLength(1);
});

test("one gh call reads a repository, and a second repository is a second call", async () => {
  const gh = installScriptedGh(dir, [
    {
      includes: ['owner: "acme"'],
      stdout: JSON.stringify(
        recordedRepo("acme/widget", [
          [1, { kind: "pr" }],
          [2, { kind: "issue", comments: 1 }],
        ]),
      ),
    },
    {
      includes: ['owner: "other"'],
      stdout: JSON.stringify(recordedRepo("other/thing", [[9, { kind: "pr" }]], "ragokan")),
    },
  ]);
  process.env.PATH = gh.env.PATH;
  const read = await readWatched([
    "acme/widget#1",
    "acme/widget#2",
    "acme/widget#1",
    "other/thing#9",
  ]);
  expect(gh.calls()).toHaveLength(2);
  for (const call of gh.calls()) expect(call.slice(0, 3)).toEqual(["api", "graphql", "-f"]);
  expect(read.attempted).toBe(2);
  expect(read.failures).toEqual([]);
  expect(read.viewer).toBe("ragokan");
  expect([...read.readings.keys()].sort()).toEqual([
    "acme/widget#1",
    "acme/widget#2",
    "other/thing#9",
  ]);
  expect(read.readings.get(refKey("acme/widget#2"))?.snapshot.comments).toBe(1);
  expect(await readWatched([])).toEqual({
    readings: new Map(),
    viewer: null,
    attempted: 0,
    failures: [],
  });
  expect(gh.calls()).toHaveLength(2);
});

test("a ref's spelling does not matter: the reading is keyed by the lower-case canonical ref", async () => {
  const gh = installScriptedGh(dir, [
    { stdout: JSON.stringify(recordedRepo("Acme/Widget", [[5, { kind: "pr" }]])) },
  ]);
  process.env.PATH = gh.env.PATH;
  const read = await readWatched(["acme/widget#5"]);
  expect(read.readings.get(refKey("Acme/Widget#5"))?.ref).toBe("Acme/Widget#5");
});

test("junk refs are skipped without a call", async () => {
  const gh = installScriptedGh(dir, []);
  process.env.PATH = gh.env.PATH;
  const read = await readWatched(["nonsense", "a/b#0", "a/b#x", "#4", "a/b/c#4"]);
  expect(read.attempted).toBe(0);
  expect(gh.calls()).toEqual([]);
});

test("a ref that no longer resolves falls back to one read per ref, so the others still answer", async () => {
  const gh = installScriptedGh(dir, [
    {
      includes: ["number: 999"],
      stderr: "gh: Could not resolve to an Issue with the number of 999.\n",
      code: 1,
    },
    {
      includes: ['owner: "acme"'],
      stdout: JSON.stringify(recordedRepo("acme/widget", [[5, { kind: "pr", comments: 2 }]])),
    },
  ]);
  process.env.PATH = gh.env.PATH;
  const result = await queryWatchRepository({ repo: "acme/widget", numbers: [5, 999] });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.readings.map((entry) => entry.number)).toEqual([5]);
  expect(result.value.viewer).toBe("ragokan");
  // The failed batch, then each ref alone.
  expect(gh.calls()).toHaveLength(3);
  // A single missing ref is just not found.
  const alone = await queryWatchRepository({ repo: "acme/widget", numbers: [999] });
  expect(alone).toMatchObject({ ok: false, reason: "not-found" });
});

test("a repository that fails is reported without hiding the ones that answered; not-found is not a failure", async () => {
  const gh = installScriptedGh(dir, [
    { includes: ['owner: "down"'], stderr: "HTTP 502: Bad Gateway\n", code: 1 },
    {
      includes: ['owner: "gone"'],
      stderr: "gh: Could not resolve to a Repository with the name 'gone/x'.\n",
      code: 1,
    },
    {
      includes: ['owner: "up"'],
      stdout: JSON.stringify(recordedRepo("up/repo", [[3, { kind: "issue" }]])),
    },
  ]);
  process.env.PATH = gh.env.PATH;
  const read = await readWatched(["down/repo#1", "gone/x#2", "up/repo#3"]);
  expect(read.attempted).toBe(3);
  expect(read.failures).toHaveLength(1);
  expect(read.failures[0]).toMatchObject({ reason: "failed" });
  expect([...read.readings.keys()]).toEqual(["up/repo#3"]);
});

test("an unreadable answer and a signed-out gh are failures, and a missing gh does not throw", async () => {
  const gh = installScriptedGh(dir, [
    { includes: ['owner: "bad"'], stdout: "<html>" },
    {
      includes: ['owner: "out"'],
      stderr: "To get started with GitHub CLI, please run:  gh auth login\n",
      code: 4,
    },
  ]);
  process.env.PATH = gh.env.PATH;
  const read = await readWatched(["bad/repo#1", "out/repo#1"]);
  expect(read.failures.map((entry) => entry.reason).sort()).toEqual(["failed", "signed-out"]);
  process.env.PATH = dir + "/nowhere";
  const missing = await readWatched(["a/b#1"]);
  expect(missing.failures).toMatchObject([{ reason: "missing" }]);
});

test("at most four repositories are read at once", async () => {
  let active = 0;
  let peak = 0;
  const read = await readWatched(
    Array.from({ length: 10 }, (_, index) => `acme/repo${index}#1`),
    {
      query: async () => {
        active++;
        peak = Math.max(peak, active);
        await Bun.sleep(5);
        active--;
        return { ok: true, value: { viewer: "v", readings: [] } };
      },
    },
  );
  expect(read.attempted).toBe(10);
  expect(peak).toBeLessThanOrEqual(4);
  expect(peak).toBeGreaterThan(1);
});
