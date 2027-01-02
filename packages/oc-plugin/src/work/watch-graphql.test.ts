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
import { diffSnapshots } from "./watch-diff";
import {
  installScriptedGh,
  notFoundError,
  recordedRepo,
  stamp,
  type FixtureNode,
} from "./watch-fixtures";
import { REF_FIELDS, resetProjectScope } from "./graphql";

let dir: string;
const savedPath = process.env.PATH;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "watch-graphql-"));
  resetProjectScope();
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
  const comments =
    "comments(last: 10, orderBy: {field: UPDATED_AT, direction: ASC}) { nodes { id author { login } createdAt updatedAt lastEditedAt } }";
  const reviews = "reviews(last: 20) { nodes { id author { login } state submittedAt } }";
  // The link fields graphql.ts reads, then the comments on both kinds, in every alias.
  for (const [alias, number] of [
    ["r0", 679],
    ["r1", 12],
  ] as const)
    expect(query).toContain(
      `${alias}: issueOrPullRequest(number: ${number}) { ${REF_FIELDS} ... on Issue { ${comments} } ... on PullRequest { headRefOid ${comments} ${reviews} } }`,
    );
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
    "lastEditedAt",
    "submittedAt",
  ])
    expect(query).toContain(field);
  expect(query.match(/comments\(last: 10/g)).toHaveLength(4);
  expect(query.match(/reviews\(last: 20/g)).toHaveLength(2);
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
        status: null,
        passed: 1,
        total: 3,
        pending: 0,
        head: "head-679",
        thread: expect.any(Array),
        reviews: [],
      },
    },
  ]);
  expect(parsed?.readings[0]?.snapshot.thread?.map((note) => note.by)).toEqual(
    Array(3).fill("alice"),
  );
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
    status: null,
    thread: expect.any(Array),
    passed: 0,
    total: 0,
  });
  expect(by(4)?.snapshot.thread?.map((note) => note.by)).toEqual(["alice", "bob"]);
  expect(by(5)?.snapshot.thread).toEqual([]);
});

test("a deleted account's comment has no author, and a null alias has no reading", () => {
  const body = recordedRepo("Acme/Widget", [
    [7, { kind: "issue", comments: 4, lastCommentBy: null }],
    [8, null],
  ]);
  const parsed = parseWatchResponse(body, { repo: "Acme/Widget", numbers: [7, 8] });
  expect(parsed?.readings).toHaveLength(1);
  const authors = parsed?.readings[0]?.snapshot.thread?.map((note) => note.by);
  expect(authors).toEqual(["alice", "alice", "alice", null]);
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
  expect(read.readings.get(refKey("acme/widget#2"))?.snapshot.thread).toHaveLength(1);
  expect(await readWatched([])).toEqual({
    readings: new Map(),
    missing: new Set(),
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

test("a ref that no longer resolves is a definite miss; the others in the answer are read, in one call", async () => {
  // gh exits 1 for the GraphQL error and still prints the partial answer.
  const gh = installScriptedGh(dir, [
    {
      stdout: JSON.stringify(
        recordedRepo(
          "acme/widget",
          [
            [5, { kind: "pr", comments: 2 }],
            [999, null],
          ],
          "ragokan",
          [notFoundError(1, 999)],
        ),
      ),
      stderr: "gh: Could not resolve to an issue or pull request with the number of 999.\n",
      code: 1,
    },
  ]);
  process.env.PATH = gh.env.PATH;
  const result = await queryWatchRepository({ repo: "acme/widget", numbers: [5, 999] });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.readings.map((entry) => entry.number)).toEqual([5]);
  expect(result.value.missing).toEqual([999]);
  expect(result.value.viewer).toBe("ragokan");
  // No per-ref fan-out: the one batched read is the only call.
  expect(gh.calls()).toHaveLength(1);
  const read = await readWatched(["acme/widget#5", "acme/widget#999"]);
  expect(gh.calls()).toHaveLength(2);
  expect([...read.readings.keys()]).toEqual(["acme/widget#5"]);
  expect([...read.missing]).toEqual(["acme/widget#999"]);
  expect(read.failures).toEqual([]);
});

test("a transport failure with no data is one failed read: no misses, no fan-out", async () => {
  const gh = installScriptedGh(dir, [{ stderr: "HTTP 502: Bad Gateway\n", code: 1 }]);
  process.env.PATH = gh.env.PATH;
  const result = await queryWatchRepository({ repo: "acme/widget", numbers: [1, 2, 3, 4, 5, 6] });
  expect(result).toMatchObject({ ok: false, reason: "failed" });
  expect(gh.calls()).toHaveLength(1);
  const read = await readWatched(["acme/widget#1", "acme/widget#2", "acme/widget#3"]);
  expect(gh.calls()).toHaveLength(2);
  expect(read.failures).toHaveLength(1);
  expect(read.missing.size).toBe(0);
  expect(read.readings.size).toBe(0);
  // A body that is not JSON (an error page) is the same.
  const page = installScriptedGh(dir, [
    { stdout: "<html>bad gateway</html>", stderr: "HTTP 502\n", code: 1 },
  ]);
  process.env.PATH = page.env.PATH;
  expect(await queryWatchRepository({ repo: "acme/widget", numbers: [1, 2] })).toMatchObject({
    ok: false,
    reason: "failed",
  });
  expect(page.calls()).toHaveLength(1);
});

test("a repository that does not exist is one not-found read, not a miss for each ref", async () => {
  const gh = installScriptedGh(dir, [
    {
      stdout: JSON.stringify({
        data: { viewer: { login: "ragokan" }, repository: null },
        errors: [
          {
            type: "NOT_FOUND",
            path: ["repository"],
            message: "Could not resolve to a Repository with the name 'gone/x'.",
          },
        ],
      }),
      stderr: "gh: Could not resolve to a Repository with the name 'gone/x'.\n",
      code: 1,
    },
  ]);
  process.env.PATH = gh.env.PATH;
  const result = await queryWatchRepository({ repo: "gone/x", numbers: [1, 2, 3] });
  expect(result).toMatchObject({ ok: false, reason: "not-found" });
  expect(gh.calls()).toHaveLength(1);
  const read = await readWatched(["gone/x#1", "gone/x#2"]);
  expect(read.missing.size).toBe(0);
  expect(read.failures).toEqual([]);
  expect(gh.calls()).toHaveLength(2);
});

test("an item GitHub refused is not read as deleted through gh's answer", async () => {
  const forbidden = {
    type: "FORBIDDEN",
    path: ["repository", "r0"],
    message: "Resource protected by organization SAML enforcement.",
  };
  const gh = installScriptedGh(dir, [
    {
      stdout: JSON.stringify(recordedRepo("a/b", [[1, null]], "ragokan", [forbidden])),
      stderr: `gh: ${forbidden.message}\n`,
      code: 1,
    },
  ]);
  process.env.PATH = gh.env.PATH;
  expect(await queryWatchRepository({ repo: "a/b", numbers: [1] })).toMatchObject({
    ok: true,
    value: { missing: [], readings: [] },
  });
});

test("only a not-found alias is a miss: a null one GitHub refused for another reason is not", () => {
  const forbidden = {
    type: "FORBIDDEN",
    path: ["repository", "r0"],
    message: "Resource protected by organization SAML enforcement.",
  };
  const refused = parseWatchResponse(recordedRepo("a/b", [[1, null]], "ragokan", [forbidden]), {
    repo: "a/b",
    numbers: [1],
  });
  expect(refused?.missing).toEqual([]);
  expect(refused?.readings).toEqual([]);
  // A null with no error at all, and one only the message calls not found, are misses.
  expect(
    parseWatchResponse(recordedRepo("a/b", [[1, null]]), { repo: "a/b", numbers: [1] })?.missing,
  ).toEqual([1]);
  const byMessage = {
    path: ["repository", "r1"],
    message: "Could not resolve to an issue or pull request with the number of 9.",
  };
  expect(
    parseWatchResponse(
      recordedRepo(
        "a/b",
        [
          [1, { kind: "issue" }],
          [9, null],
        ],
        "ragokan",
        [byMessage],
      ),
      { repo: "a/b", numbers: [1, 9] },
    )?.missing,
  ).toEqual([9]);
  // An error on one alias is not read as a miss of another.
  expect(
    parseWatchResponse(
      recordedRepo(
        "a/b",
        [
          [1, null],
          [2, null],
        ],
        "ragokan",
        [forbidden],
      ),
      { repo: "a/b", numbers: [1, 2] },
    )?.missing,
  ).toEqual([2]);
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
        return { ok: true, value: { viewer: "v", readings: [], missing: [] } };
      },
    },
  );
  expect(read.attempted).toBe(10);
  expect(peak).toBeLessThanOrEqual(4);
  expect(peak).toBeGreaterThan(1);
});

test("a watched item's project Status is in its snapshot, from the same one query", async () => {
  const gh = installScriptedGh(dir, [
    {
      includes: ["api", "graphql"],
      stdout: JSON.stringify(
        recordedRepo("acme/widget", [
          [691, { kind: "issue", status: "Ready for review" }],
          [702, { kind: "pr", review: "CHANGES_REQUESTED", status: "Code Review" }],
          [703, { kind: "pr" }],
        ]),
      ),
    },
  ]);
  process.env.PATH = gh.env.PATH;
  const read = await readWatched(["acme/widget#691", "acme/widget#702", "acme/widget#703"]);
  expect(gh.calls()).toHaveLength(1);
  expect(read.readings.get("acme/widget#691")?.snapshot.status).toBe("Ready for review");
  expect(read.readings.get("acme/widget#702")?.snapshot).toMatchObject({
    status: "Code Review",
    review: "changes",
  });
  expect(read.readings.get("acme/widget#703")?.snapshot.status).toBeNull();
});

test("a token without read:project reads the watched items again without the board, once", async () => {
  const refused = {
    data: { viewer: { login: "ragokan" }, repository: { nameWithOwner: "acme/widget", r0: null } },
    errors: [
      {
        type: "INSUFFICIENT_SCOPES",
        path: ["repository", "r0", "projectItems"],
        message: "The 'projectItems' field requires one of the following scopes: ['read:project']",
      },
    ],
  };
  const gh = installScriptedGh(dir, [
    { includes: ["projectItems"], stdout: JSON.stringify(refused), code: 1 },
    {
      includes: ["api", "graphql"],
      stdout: JSON.stringify(recordedRepo("acme/widget", [[691, { kind: "issue" }]])),
    },
  ]);
  process.env.PATH = gh.env.PATH;
  const first = await readWatched(["acme/widget#691"]);
  expect(gh.calls()).toHaveLength(2);
  expect(first.failures).toEqual([]);
  expect(first.readings.get("acme/widget#691")?.snapshot.status).toBeNull();
  // The next poll does not ask for the board again.
  await readWatched(["acme/widget#691"]);
  expect(gh.calls()).toHaveLength(3);
  expect(gh.calls()[2].join(" ")).not.toContain("projectItems");
});

/** The snapshot of one recorded pull request. */
function seen(node: Omit<FixtureNode, "kind">) {
  const body = recordedRepo("a/b", [[1, { kind: "pr", ...node }]]);
  return parseWatchResponse(body, { repo: "a/b", numbers: [1] })!.readings[0].snapshot;
}

const WATCHED = ["checks", "review", "comment"] as const;

test("a reviewer's comment is told although the viewer commented after it", () => {
  const first = { id: "c1", by: "alice", made: 1 };
  const before = seen({ thread: [first] });
  const after = seen({
    thread: [first, { id: "c2", by: "rev", made: 2 }, { id: "c3", by: "ragokan", made: 3 }],
  });
  expect(diffSnapshots(before, after, WATCHED, "RagoKan").changes).toEqual({
    comments: { added: 1, by: "rev" },
  });
  // One deleted, one new: the count stands still and the comment is new all the same.
  const swapped = seen({ thread: [{ id: "c4", by: "bob", made: 4 }] });
  expect(diffSnapshots(before, swapped, WATCHED, "ragokan").changes).toEqual({
    comments: { added: 1, by: "bob" },
  });
  // Deleting a comment lets an older one into the window: it is not new.
  const two = seen({ thread: [first, { id: "c5", by: "bob", made: 5 }] });
  const slid = seen({ thread: [{ id: "c0", by: "alice", made: 0 }, first] });
  expect(diffSnapshots(two, slid, WATCHED, "ragokan").changes).toEqual({});
});

test("inline reviews, a second request for changes and an edited comment are told; the viewer's are not", () => {
  const summary = { id: "c1", by: "codex", made: 1 };
  const asked = { id: "r1", by: "rev", state: "CHANGES_REQUESTED", made: 2 };
  const before = seen({ review: "CHANGES_REQUESTED", thread: [summary], reviews: [asked] });
  const after = seen({
    review: "CHANGES_REQUESTED",
    thread: [{ ...summary, edited: 9 }],
    reviews: [
      asked,
      { id: "r2", by: "rev", state: "CHANGES_REQUESTED", made: 6 },
      { id: "r3", by: "ragokan", state: "COMMENTED", made: 7 },
      { id: "r4", by: "carol", state: "COMMENTED", made: 8 },
      { id: "r5", by: "carol", state: "PENDING", made: 8 },
    ],
  });
  expect(diffSnapshots(before, after, WATCHED, "ragokan").changes).toEqual({
    edited: { count: 1, by: "codex" },
    reviews: { added: 2, by: "carol", verdict: "commented" },
  });
  expect(diffSnapshots(after, after, WATCHED, "ragokan").changes).toEqual({});
});

test("a snapshot saved before comments and reviews were kept: only what came after it is new", () => {
  const old = seen({
    comments: 1,
    reviews: [{ id: "r1", by: "rev", state: "COMMENTED", made: 1 }],
  });
  delete old.thread;
  delete old.reviews;
  const next = seen({
    thread: [
      { id: "c1", by: "alice", made: 1, edited: 2 },
      { id: "c2", by: "bob", made: 7 },
    ],
    reviews: [
      { id: "r1", by: "rev", state: "COMMENTED", made: 1 },
      { id: "r2", by: "rev", state: "COMMENTED", made: 6 },
    ],
  });
  const since = Date.parse(stamp(5));
  expect(diffSnapshots(old, next, WATCHED, "ragokan", since).changes).toEqual({
    comments: { added: 1, by: "bob" },
    reviews: { added: 1, by: "rev", verdict: "commented" },
  });
  expect(diffSnapshots(old, next, WATCHED, "ragokan", Date.parse(stamp(8))).changes).toEqual({});
});
