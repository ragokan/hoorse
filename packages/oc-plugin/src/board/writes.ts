// The Board's three writes (§1.11): a project Status, Assign to me, Watch on GitHub. Each is one
// `gh api graphql` mutation; a refusal is answered by its code so the app can say why.
import type { GhFailure } from "../work/gh";
import { parseRef } from "../work/refs";
import type { BoardDeps } from "./deps";
import { BoardPolicyError, writeRefusal } from "./errors";
import { graphql, type GraphResult } from "./gql";
import { assignMutation, NODE_QUERY, SET_STATUS, SUBSCRIBE } from "./query";
import type { BoardAssign, BoardStatusSet, BoardSubscribe } from "./shared";

function failureOf(
  result: GraphResult,
): GhFailure | { errors: readonly { type?: string; message: string }[] } | null {
  if (!result.ok) return result;
  return result.value.errors.length > 0 ? { errors: result.value.errors } : null;
}

async function mutate(
  query: string,
  vars: Record<string, string>,
  field: string,
): Promise<Record<string, unknown>> {
  const result = await graphql(query, vars);
  const failure = failureOf(result);
  if (failure) throw writeRefusal(failure);
  const data = result.ok ? result.value.data : null;
  const answer = data?.[field];
  if (!answer || typeof answer !== "object")
    throw new BoardPolicyError("failed", "GitHub did not confirm the change");
  return answer as Record<string, unknown>;
}

/** The node ids a write on `ref` needs: the item's and the viewer's. */
async function nodeOf(ref: string): Promise<{ item: string; viewer: string }> {
  const parsed = parseRef(ref);
  if (!parsed)
    throw new BoardPolicyError("invalid_input", "That is not a GitHub issue or pull request");
  const slash = parsed.repo.indexOf("/");
  const result = await graphql(NODE_QUERY, {
    owner: parsed.repo.slice(0, slash),
    name: parsed.repo.slice(slash + 1),
    number: parsed.number,
  });
  if (!result.ok) throw writeRefusal(result);
  const { data, errors } = result.value;
  const repository = data?.repository as
    | { issueOrPullRequest?: { id?: unknown } | null }
    | null
    | undefined;
  const viewer = data?.viewer as { id?: unknown } | null | undefined;
  const item = repository?.issueOrPullRequest?.id;
  if (typeof item !== "string" || typeof viewer?.id !== "string") {
    if (errors.length > 0 && !errors.every((error) => error.type === "NOT_FOUND"))
      throw writeRefusal({ errors });
    throw new BoardPolicyError("not_found", "That issue or pull request was not found");
  }
  return { item, viewer: viewer.id };
}

/** What a write changed is read again: the item, and every list it can be on. */
function changed(deps: BoardDeps, ref?: string) {
  const parsed = ref ? parseRef(ref) : null;
  deps.reader.forget(
    parsed ? `board:item:${parsed.repo.toLowerCase()}#${parsed.number}` : "board:item:",
  );
  deps.reader.forget("board:mine:");
  deps.reader.forget("board:project:");
}

export async function setStatus(deps: BoardDeps, input: BoardStatusSet): Promise<void> {
  await mutate(SET_STATUS, { ...input }, "updateProjectV2ItemFieldValue");
  // The item is not named: every item reading may show its Status.
  changed(deps);
}

export async function assignToMe(deps: BoardDeps, input: BoardAssign): Promise<void> {
  const { item, viewer } = await nodeOf(input.ref);
  await mutate(assignMutation(item, viewer), {}, "addAssigneesToAssignable");
  changed(deps, input.ref);
}

export async function subscribeTo(deps: BoardDeps, input: BoardSubscribe): Promise<void> {
  const { item } = await nodeOf(input.ref);
  await mutate(
    SUBSCRIBE,
    { subscribable: item, state: input.on ? "SUBSCRIBED" : "UNSUBSCRIBED" },
    "updateSubscription",
  );
  changed(deps, input.ref);
}
