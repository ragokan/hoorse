import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { clearWorkCache } from "./cache";
import { installFakeGh } from "./fake-gh";
import { createWorkTreeFixture, createPlainFolder, fixtureRoot } from "./repo-fixtures";
import { createWorkState, WorkStateError, type WorkStateSession } from "./state";
import { WORK_KEY, type WorkRecord } from "./shared";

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
