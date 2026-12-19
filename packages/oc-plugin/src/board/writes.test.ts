import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { resetProjectScope } from "../work/graphql";
import { BoardPolicyError, writeRefusal, type BoardPolicyCode } from "./errors";
import { boardDeps, detail, fakeGhHarness, issueNode, prNode } from "./fixtures";
import { readItem } from "./item";
import { assignToMe, setStatus, subscribeTo } from "./writes";

const harness = fakeGhHarness();
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(() => harness.cleanup());

const REPO = "acme-co/acme-web";
const items = {
  [`${REPO}#387`.toLowerCase()]: detail(issueNode({ number: 387, repo: REPO }), {
    id: "ISSUE_387",
  }),
  [`${REPO}#702`.toLowerCase()]: detail(prNode({ number: 702, repo: REPO }), { id: "PR_702" }),
};
const status = {
  projectId: "PVT_1",
  itemId: "PVTI_387",
  fieldId: "F_status",
  optionId: "opt_done",
};

async function refusal(run: () => Promise<unknown>): Promise<BoardPolicyError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(BoardPolicyError);
    if (error instanceof BoardPolicyError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

test("the Status write is one mutation with the ids as variables", async () => {
  const gh = await harness.install({ items });
  await setStatus(boardDeps(), status);
  expect(gh.calls()).toHaveLength(1);
  const [call] = gh.calls();
  expect(call.op).toBe("BoardStatus");
  expect(call.vars).toEqual(status);
  expect(call.query).toContain(
    "updateProjectV2ItemFieldValue(input: {projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: {singleSelectOptionId: $optionId}})",
  );
  expect(call.query).toContain("projectV2Item { id }");
});

test("assign reads the item's and your node id, then adds you as an assignee", async () => {
  const gh = await harness.install({ items });
  await assignToMe(boardDeps(), { ref: `${REPO}#387` });
  expect(gh.ops()).toEqual(["BoardNode", "BoardAssign"]);
  expect(gh.calls()[0].vars).toEqual({
    owner: "acme-co",
    name: "acme-web",
    number: "387",
  });
  const mutation = gh.calls()[1].query;
  expect(mutation).toContain(
    'addAssigneesToAssignable(input: {assignableId: "ISSUE_387", assigneeIds: ["U_viewer"]})',
  );
});

test("watch on and off is updateSubscription with the state", async () => {
  const gh = await harness.install({ items });
  const deps = boardDeps();
  await subscribeTo(deps, { ref: `${REPO}#702`, on: true });
  await subscribeTo(deps, { ref: `${REPO}#702`, on: false });
  expect(gh.ops()).toEqual(["BoardNode", "BoardSubscribe", "BoardNode", "BoardSubscribe"]);
  expect(gh.calls()[1].vars).toEqual({ subscribable: "PR_702", state: "SUBSCRIBED" });
  expect(gh.calls()[3].vars).toEqual({ subscribable: "PR_702", state: "UNSUBSCRIBED" });
  expect(gh.calls()[1].query).toContain(
    "updateSubscription(input: {subscribableId: $subscribable, state: $state})",
  );
});

// What GitHub refuses a write with, and the code the app shows it under.
const refusals: {
  name: string;
  error: { type?: string; message: string };
  code: BoardPolicyCode;
}[] = [
  {
    name: "a token without the project scope",
    error: {
      type: "INSUFFICIENT_SCOPES",
      message: "Your token has not been granted the required scopes: ['project']",
    },
    code: "scope",
  },
  {
    name: "no write access",
    error: { type: "FORBIDDEN", message: "You don't have permission to update this project" },
    code: "forbidden",
  },
  {
    name: "a node that is gone",
    error: { type: "NOT_FOUND", message: "Could not resolve to a node" },
    code: "not_found",
  },
  {
    name: "an unlabelled scope message",
    error: { message: "The token lacks the required scopes" },
    code: "scope",
  },
  {
    name: "an unlabelled 403",
    error: { message: "Resource not accessible by personal access token" },
    code: "forbidden",
  },
  {
    name: "anything else",
    error: { message: "Something went wrong while executing your query" },
    code: "failed",
  },
];

for (const { name, error, code } of refusals) {
  test(`a refusal for ${name} is ${code}, with GitHub's words`, async () => {
    const gh = await harness.install({ items, writeError: error });
    const refused = await refusal(() => setStatus(boardDeps(), status));
    expect(refused).toMatchObject({ code, message: error.message });
    expect(gh.ops()).toEqual(["BoardStatus"]);
    const assign = await refusal(() => assignToMe(boardDeps(), { ref: `${REPO}#387` }));
    expect(assign.code).toBe(code);
    const watch = await refusal(() => subscribeTo(boardDeps(), { ref: `${REPO}#387`, on: true }));
    expect(watch.code).toBe(code);
  });
}

test("a write that cannot reach GitHub is failed with what gh said", async () => {
  await harness.install({ items, down: true });
  const refused = await refusal(() => setStatus(boardDeps(), status));
  expect(refused.code).toBe("failed");
  expect(refused.message).toContain("502");
});

test("an item that isn't there is not_found; a bad ref is invalid", async () => {
  await harness.install({ items: {} });
  expect((await refusal(() => assignToMe(boardDeps(), { ref: `${REPO}#9` }))).code).toBe(
    "not_found",
  );
  expect((await refusal(() => subscribeTo(boardDeps(), { ref: "nope", on: true }))).code).toBe(
    "invalid_input",
  );
});

test("a write forgets what it changed: the item, My work and the project are read again", async () => {
  const gh = await harness.install({ items, mine: {}, projects: {} });
  const deps = boardDeps();
  const ref = `${REPO}#387`;
  await readItem(deps, { ref });
  await readItem(deps, { ref });
  expect(gh.ops()).toEqual(["BoardItem"]);
  // Another item's entry stays; this one's goes.
  await readItem(deps, { ref: `${REPO}#702` });
  await assignToMe(deps, { ref });
  await readItem(deps, { ref });
  await readItem(deps, { ref: `${REPO}#702` });
  expect(gh.ops()).toEqual(["BoardItem", "BoardItem", "BoardNode", "BoardAssign", "BoardItem"]);
  // A Status write names no item, so every item is read again.
  await setStatus(deps, status);
  await readItem(deps, { ref: `${REPO}#702` });
  expect(gh.ops().at(-1)).toBe("BoardItem");
});

test("write refusals read from the failure shapes directly", () => {
  expect(
    writeRefusal({
      ok: false,
      reason: "failed",
      message: "gh: Your token has not been granted the required scopes",
    }).code,
  ).toBe("scope");
  expect(writeRefusal({ ok: false, reason: "failed", message: "HTTP 403: Forbidden" }).code).toBe(
    "forbidden",
  );
  expect(
    writeRefusal({
      ok: false,
      reason: "not-found",
      message: "That GitHub issue or pull request was not found",
    }).code,
  ).toBe("not_found");
  expect(
    writeRefusal({ ok: false, reason: "missing", message: "gh isn't installed on this host" }),
  ).toMatchObject({ code: "failed", message: "gh isn't installed on this host" });
  expect(
    writeRefusal({ ok: false, reason: "signed-out", message: "gh isn't signed in on this host" })
      .code,
  ).toBe("failed");
});
