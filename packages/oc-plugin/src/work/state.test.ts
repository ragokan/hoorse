import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clearWorkCache } from "./cache";
import { installFakeGh } from "./fake-gh";
import {
  addWorktree,
  createFixtureRepo,
  createPlainFolder,
  createWorkTreeFixture,
  fixtureGit,
  fixtureRoot,
} from "./repo-fixtures";
import type { LinkReading } from "./graphql";
import { createWorkState, linkedPrFor, WorkStateError, type WorkStateSession } from "./state";
import { WORK_KEY, type WorkLink, type WorkRecord } from "./shared";

let root: string;
const savedPath = process.env.PATH;

beforeEach(async () => {
  root = await fixtureRoot("work-state-unit-");
  clearWorkCache();
});

afterEach(async () => {
  process.env.PATH = savedPath;
  clearWorkCache();
  await rm(root, { recursive: true, force: true });
});

function deps(
  session: WorkStateSession | (() => Promise<WorkStateSession>),
  gh: () => Promise<"ok" | "missing" | "signed-out">,
  budgetMs?: number,
) {
  return {
    ownService: async () => ({
      session: {
        get: async () => (typeof session === "function" ? session() : session),
      },
    }),
    ghStatus: gh,
    budgetMs,
  };
}

function record(sessionID: string, links: WorkRecord["links"] = []): WorkRecord {
  return { v: 1, sessionID, rev: 1, links, needs: [] };
}

test("an unknown session is a WorkStateError with code session_not_found", async () => {
  const handler = createWorkState(
    deps(
      () =>
        Promise.reject(
          Object.assign(new Error("nope"), {
            _tag: "SessionNotFoundError",
            name: "SessionNotFoundError",
          }),
        ),
      async () => "ok",
    ),
  );
  await expect(handler({ sessionID: "ses_missing" })).rejects.toBeInstanceOf(WorkStateError);
  await expect(handler({ sessionID: "ses_missing" })).rejects.toMatchObject({
    code: "session_not_found",
  });
});

test("the answer carries the record's canonical links, the repo and gh; a plain folder has repo null", async () => {
  const folder = await createPlainFolder(root, "plain");
  const session: WorkStateSession = { id: "ses_1", location: { directory: folder }, metadata: {} };
  const handler = createWorkState(deps(session, async () => "ok"));
  expect(await handler({ sessionID: "ses_1" })).toEqual({ links: {}, repo: null, gh: "ok" });
});

test("a link whose ref was never read is absent when gh fails; the cached link stays stale", async () => {
  const folder = await createPlainFolder(root, "plain");
  const bin = join(root, "bin");
  const ok = installFakeGh(bin, {
    "auth status": { stdout: "Logged in\n" },
    "api graphql": {
      stdout: JSON.stringify({
        data: {
          repository: {
            nameWithOwner: "acme/widget",
            r0: {
              __typename: "Issue",
              title: "An issue",
              url: "https://github.com/acme/widget/issues/1",
              state: "OPEN",
            },
          },
        },
      }),
    },
  });
  process.env.PATH = ok.env.PATH;
  const session: WorkStateSession = {
    id: "ses_1",
    location: { directory: folder },
    metadata: {
      [WORK_KEY]: record("ses_1", [
        { ref: "acme/widget#1", kind: "issue", title: "An issue", added: 1 },
      ]),
    },
  };
  const handler = createWorkState(deps(session, async () => "ok", 2_000));
  const first = await handler({ sessionID: "ses_1" });
  expect(first.links["acme/widget#1"]?.stale).toBe(false);
  installFakeGh(bin, { "api graphql": { stderr: "HTTP 500: boom\n", code: 1 } });
  // Force expiry by clearing the process cache: the ref is due again.
  clearWorkCache();
  const second = await handler({ sessionID: "ses_1" });
  // After a clear the last value is gone; gh failure leaves the ref absent, never throws.
  expect(second.links).toEqual({});
  expect(second.gh).toBe("ok");
});

test("a work tree repo is answered even when gh is slow but inside the budget", async () => {
  const fixture = await createWorkTreeFixture(root, "tree");
  const session: WorkStateSession = {
    id: "ses_1",
    location: { directory: fixture.dir },
    metadata: {},
  };
  const slow = () => new Promise<"ok">((resolve) => setTimeout(() => resolve("ok"), 200));
  const handler = createWorkState(deps(session, slow, 5_000));
  const answer = await handler({ sessionID: "ses_1" });
  expect(answer.gh).toBe("ok");
  expect(answer.repo?.kind).toBe("tree");
  expect(answer.links).toEqual({});
});

test("git is read while gh status is still pending, not after it", async () => {
  const fixture = await createWorkTreeFixture(root, "tree");
  const session: WorkStateSession = {
    id: "ses_1",
    location: { directory: fixture.dir },
    metadata: {},
  };
  const started: string[] = [];
  const spawn = Bun.spawn;
  const spy = spyOn(Bun, "spawn").mockImplementation(((command: string[], ...rest: unknown[]) => {
    started.push(command[0]!);
    return (spawn as (...args: unknown[]) => unknown)(command, ...rest);
  }) as typeof Bun.spawn);
  let overlapped = false;
  const gh = async () => {
    // A gh that answers once git has started; one that is asked first waits out the bound.
    for (let waited = 0; waited < 3_000 && !started.includes("git"); waited += 10)
      await Bun.sleep(10);
    overlapped = started.includes("git");
    return "ok" as const;
  };
  try {
    const answer = await createWorkState(deps(session, gh, 10_000))({ sessionID: "ses_1" });
    expect(answer.repo?.kind).toBe("tree");
  } finally {
    spy.mockRestore();
  }
  expect(overlapped).toBe(true);
});

test("a gh process that never answers does not hold the call past its budget", async () => {
  const fixture = await createWorkTreeFixture(root, "tree");
  const session: WorkStateSession = {
    id: "ses_1",
    location: { directory: fixture.dir },
    metadata: {},
  };
  const hanging = () => new Promise<"ok">(() => {});
  const handler = createWorkState(deps(session, hanging, 600));
  const started = Date.now();
  const answer = await handler({ sessionID: "ses_1" });
  expect(Date.now() - started).toBeLessThan(2_000);
  // gh never answered: it does not claim missing or signed-out; the call still answers.
  expect(answer.gh).toBe("ok");
  expect(answer.links).toEqual({});
});

test("gh missing: no GraphQL read and links is empty", async () => {
  const folder = await createPlainFolder(root, "plain");
  const session: WorkStateSession = {
    id: "ses_1",
    location: { directory: folder },
    metadata: {
      [WORK_KEY]: record("ses_1", [
        { ref: "acme/widget#1", kind: "issue", title: "An issue", added: 1 },
      ]),
    },
  };
  const handler = createWorkState(deps(session, async () => "missing"));
  expect(await handler({ sessionID: "ses_1" })).toEqual({ links: {}, repo: null, gh: "missing" });
});

const prLink = (ref: string, added: number): WorkLink => ({ ref, kind: "pr", title: "t", added });
const reading = (ref: string, headBranch: string | null, title = "Add the card"): LinkReading => ({
  ref,
  kind: "pr",
  headBranch,
  baseBranch: "main",
  state: {
    title,
    state: "open",
    url: `https://github.com/${ref.replace("#", "/pull/")}`,
    checks: { passed: 7, total: 9, state: "fail", failed: ["unit"] },
    fetched: 1,
    stale: false,
  },
});

test("linkedPrFor shows the linked pull request of the checkout's repository and branch, with its checks", () => {
  const checkout = { branch: "feature/card", remote: "Acme/Widget" };
  expect(
    linkedPrFor(
      checkout,
      [prLink("acme/widget#680", 1)],
      [reading("acme/widget#680", "feature/card")],
    ),
  ).toEqual({
    ref: "acme/widget#680",
    number: 680,
    state: "open",
    url: "https://github.com/acme/widget/pull/680",
    title: "Add the card",
    checks: { passed: 7, total: 9, state: "fail", failed: ["unit"] },
  });
  const long = linkedPrFor(
    checkout,
    [prLink("acme/widget#680", 1)],
    [reading("acme/widget#680", null, "x".repeat(200))],
  );
  expect(Array.from(long!.title!)).toHaveLength(120);
});

test("linkedPrFor shows nothing without a matching link: none, another repository, another head branch, an issue", () => {
  const checkout = { branch: "feature/card", remote: "acme/widget" };
  expect(linkedPrFor(checkout, [], [])).toBeUndefined();
  expect(
    linkedPrFor(checkout, [prLink("acme/other#1", 1)], [reading("acme/other#1", "feature/card")]),
  ).toBeUndefined();
  expect(
    linkedPrFor(checkout, [prLink("acme/widget#5", 1)], [reading("acme/widget#5", "someone-else")]),
  ).toBeUndefined();
  expect(
    linkedPrFor(
      checkout,
      [{ ref: "acme/widget#6", kind: "issue", title: "t", added: 1 }],
      [reading("acme/widget#6", null)],
    ),
  ).toBeUndefined();
  // A pull request not read yet has no state to show.
  expect(linkedPrFor(checkout, [prLink("acme/widget#7", 1)], [])).toBeUndefined();
  // A checkout without a GitHub remote has no repository to match.
  expect(
    linkedPrFor(
      { branch: "feature/card", remote: undefined },
      [prLink("acme/widget#680", 1)],
      [reading("acme/widget#680", "feature/card")],
    ),
  ).toBeUndefined();
});

test("linkedPrFor prefers a named head branch over an unknown one, then the latest link", () => {
  const checkout = { branch: "feature/card", remote: "acme/widget" };
  const links = [
    prLink("acme/widget#1", 1),
    prLink("acme/widget#2", 2),
    prLink("acme/widget#3", 3),
  ];
  const readings = [
    reading("acme/widget#1", "feature/card"),
    reading("acme/widget#2", "feature/card"),
    reading("acme/widget#3", null),
  ];
  expect(linkedPrFor(checkout, links, readings)?.number).toBe(2);
  expect(linkedPrFor(checkout, links.slice(2), readings.slice(2))?.number).toBe(3);
});

test("a work tree's PR row comes from the linked pull request, and without links gh is not asked", async () => {
  const fixture = await createWorkTreeFixture(root, "tree");
  const bin = join(root, "bin");
  const graphql = {
    data: {
      repository: {
        nameWithOwner: "acme/widget",
        r0: {
          __typename: "PullRequest",
          title: "Add the card",
          url: "https://github.com/acme/widget/pull/680",
          state: "OPEN",
          isDraft: false,
          merged: false,
          baseRefName: "main",
          headRefName: "feature/card",
        },
      },
    },
  };
  const fake = installFakeGh(bin, {
    "auth status": { stdout: "Logged in to github.com\n" },
    "api graphql": { stdout: JSON.stringify(graphql) },
  });
  process.env.PATH = fake.env.PATH;
  const unlinked: WorkStateSession = {
    id: "ses_1",
    location: { directory: fixture.dir },
    metadata: {},
  };
  const none = await createWorkState(deps(unlinked, async () => "ok"))({ sessionID: "ses_1" });
  expect(none.repo?.kind).toBe("tree");
  if (none.repo?.kind === "tree") {
    expect(none.repo.checkout.pr).toBeUndefined();
    expect(none.repo.checkout.branch).toBe("feature/card");
  }
  // No link, no gh read of any kind: nothing looks the branch's pull request up.
  expect(fake.calls().filter((call) => call[0] === "api")).toEqual([]);

  const linked: WorkStateSession = {
    ...unlinked,
    metadata: {
      [WORK_KEY]: record("ses_1", [
        { ref: "acme/widget#680", kind: "pr", title: "Add the card", added: 1 },
      ]),
    },
  };
  const answer = await createWorkState(deps(linked, async () => "ok"))({ sessionID: "ses_1" });
  expect(answer.repo?.kind === "tree" && answer.repo.checkout.pr).toMatchObject({
    ref: "acme/widget#680",
    number: 680,
    state: "open",
  });
  expect(fake.calls().filter((call) => call[0] === "api")).toHaveLength(1);
});

function prNode(number: number, head: string) {
  return {
    __typename: "PullRequest",
    title: "Review me",
    url: `https://github.com/acme/app-next/pull/${number}`,
    state: "OPEN",
    isDraft: false,
    merged: false,
    reviewDecision: "APPROVED",
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
    baseRefName: "main",
    headRefName: head,
    statusCheckRollup: {
      contexts: {
        nodes: [
          { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
        ],
      },
    },
  };
}

test("a work tree with nested checkouts shows each one's linked pull request, and gh is asked for the links only", async () => {
  const own = await createFixtureRepo(root, "outer", {
    origin: "https://github.com/acme/outer.git",
  });
  const reviewed = await createFixtureRepo(own, "app-next", {
    branch: "chore/x",
    origin: "https://github.com/acme/app-next.git",
  });
  await writeFile(join(reviewed, "wip.txt"), "work in progress\n");
  const worktree = await addWorktree(reviewed, join(own, "trees", "chore-x-2"), "chore/x-2");
  await writeFile(join(worktree, "wip.txt"), "work in progress\n");
  const detached = await createFixtureRepo(own, "detached-one", {
    origin: "https://github.com/acme/detached-one.git",
  });
  await fixtureGit(detached, "checkout", "--detach");
  await writeFile(join(detached, "wip.txt"), "work in progress\n");
  const local = await createFixtureRepo(own, "local-one");
  await writeFile(join(local, "wip.txt"), "work in progress\n");
  const graphql = {
    data: {
      repository: {
        nameWithOwner: "acme/app-next",
        r0: prNode(701, "chore/x"),
        r1: prNode(702, "chore/x-2"),
      },
    },
  };
  const fake = installFakeGh(join(root, "bin"), {
    "api graphql": { stdout: JSON.stringify(graphql) },
  });
  process.env.PATH = fake.env.PATH;
  const session: WorkStateSession = {
    id: "ses_1",
    location: { directory: own },
    metadata: {
      [WORK_KEY]: record("ses_1", [
        { ref: "acme/app-next#701", kind: "pr", title: "Review me", added: 1 },
        { ref: "acme/app-next#702", kind: "pr", title: "Review me", added: 2 },
      ]),
    },
  };
  const answer = await createWorkState(deps(session, async () => "ok", 10_000))({
    sessionID: "ses_1",
  });
  if (answer.repo?.kind !== "checkouts")
    throw new Error(`expected checkouts, got ${answer.repo?.kind}`);
  const byName = new Map(answer.repo.shown.map((checkout) => [checkout.name, checkout]));
  // The tree's own repository follows the checkouts nested in it, though it has a GitHub remote.
  expect(answer.repo.shown.at(-1)?.name).toBe("outer");
  expect([...byName.keys()].toSorted()).toEqual(["app-next", "detached-one", "local-one", "outer"]);
  // The tree's own repository: nothing linked for it, so no PR row.
  expect(byName.get("outer")?.pr).toBeUndefined();
  // The reviewed clone's worktree with work has a full row too, with the pull request linked for its own branch.
  expect(byName.get("app-next")?.worktreeList?.[0]).toMatchObject({
    name: "chore-x-2",
    branch: "chore/x-2",
    files: 1,
    added: 1,
    removed: 0,
    pr: { ref: "acme/app-next#702", number: 702, checks: { passed: 1, total: 1, state: "pass" } },
  });
  expect(byName.get("app-next")?.pr).toMatchObject({
    ref: "acme/app-next#701",
    number: 701,
    state: "open",
    title: "Review me",
    checks: { passed: 1, total: 1, state: "pass" },
  });
  // A detached HEAD has no branch to match, and a clone without a GitHub remote no repository.
  expect(byName.get("detached-one")?.pr).toBeUndefined();
  expect(byName.get("local-one")?.pr).toBeUndefined();
  // One query for the one repository the links name: nothing looks a branch's pull request up.
  expect(fake.calls().filter((call) => call[0] === "api")).toHaveLength(1);
}, 60_000);
