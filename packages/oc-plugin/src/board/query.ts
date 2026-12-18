// The GraphQL text of every Board read and write. The Work card's field selection (`refFields`) is the
// base of every item; what the Board adds is composed on top of it, never copied.
import { PROJECT_FIELDS, quote, refFields } from "../work/graphql";
import { BOARD, boardOwnerQualifier, type BoardSources } from "./shared";

const ACTOR = "login __typename";
const LOGINS = "nodes { login }";

// A project's URL names its owner and number (`/orgs/<owner>/projects/<n>`); it merges with the
// Status selection of `refFields`, which reads only the title.
const PROJECT_URLS = "projectItems(first: 5) { nodes { project { url } } }";

/** What an issue and a pull request share. */
const COMMON = [
  "number",
  "repository { nameWithOwner }",
  `author { ${ACTOR} }`,
  `assignees(first: 5) { ${LOGINS} }`,
  "labels(first: 5) { nodes { name } }",
  "comments { totalCount }",
  "updatedAt closedAt",
].join(" ");

const REQUESTED =
  "reviewRequests(first: 5) { nodes { requestedReviewer { ... on User { login } ... on Team { combinedSlug } ... on Bot { login } } } }";
const CLOSING =
  "closingIssuesReferences(first: 3) { nodes { number repository { nameWithOwner } } }";

const PULL = [
  "additions deletions mergedAt",
  REQUESTED,
  `latestReviews(first: 10) { nodes { author { ${ACTOR} } state submittedAt } }`,
  "reviewThreads(first: 50) { nodes { isResolved } }",
  CLOSING,
].join(" ");

// A check summary by counts: no names, but a fraction of the cost of reading every context.
const COUNTS =
  "statusCheckRollup { contexts(first: 1) { checkRunCountsByState { state count } statusContextCountsByState { state count } } }";

const CLOSED_BY = [
  "closedByPullRequestsReferences(first: 3, includeClosedPrs: true) {",
  "nodes { number state isDraft merged reviewDecision repository { nameWithOwner }",
  `author { ${ACTOR} }`,
  COUNTS,
  "} }",
].join(" ");

/**
 * One item with everything a row or card shows: `refFields` (state, checks, review, merge, the project
 * Status) plus authors, assignees, labels, review requests, threads and the issue/PR links. Without
 * `projects` the project fields are left out (a token without `read:project`).
 */
export function itemFields(projects = true): string {
  const urls = projects ? PROJECT_URLS : "";
  return [
    refFields(projects),
    `... on Issue { ${COMMON} ${CLOSED_BY} ${urls} }`,
    `... on PullRequest { ${COMMON} ${PULL} ${urls} }`,
  ].join(" ");
}

/**
 * The lighter item of the Shipped searches: no checks, review threads or closing pull requests, which
 * a finished item doesn't show, and so a fraction of the query cost.
 */
export function shippedFields(projects = true): string {
  const board = projects ? `${PROJECT_FIELDS} ${PROJECT_URLS}` : "";
  return [
    "__typename",
    `... on Issue { title url state ${COMMON} ${board} }`,
    `... on PullRequest { title url state isDraft merged additions deletions mergedAt ${CLOSING} ${COMMON} ${board} }`,
  ].join(" ");
}

/** A pull request's card part: what `cardFields` and `pullCardFields` share. */
const PULL_CARD = `title url state isDraft merged reviewDecision additions deletions mergedAt ${COUNTS} ${COMMON}`;

/**
 * A project card: what the board shows of an item and nothing GitHub is slow to compute. A project reads a
 * hundred items a page, and with every check run, review thread and the merge state of each, the second page
 * of a large project came back as a 502; this reads in a few seconds a page.
 */
export function cardFields(): string {
  return [
    "__typename",
    `... on Issue { title url state ${COMMON} ${CLOSED_BY} }`,
    `... on PullRequest { ${PULL_CARD} }`,
  ].join(" ");
}

/**
 * A pull request in the Pull requests pipeline: its card, plus who is asked to review, each reviewer's latest
 * review and the threads still open, which place it in a stage and write its note. Selected on a
 * `PullRequest` (a repository's `pullRequests`, or a search's `... on PullRequest`).
 */
export function pullCardFields(): string {
  return [
    "__typename",
    PULL_CARD,
    REQUESTED,
    `latestReviews(first: 5) { nodes { author { ${ACTOR} } state submittedAt } }`,
    "reviewThreads(first: 50) { nodes { isResolved } }",
  ].join(" ");
}

// ---- My work ----

export type MineAlias = "assigned" | "authored" | "requested" | "reviewed" | "merged" | "done";

/** The device's local midnight as ISO 8601 with an offset (UTC, so the same on every host). */
export function sinceIso(since: number): string {
  return new Date(since).toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

/**
 * The six searches, each present when its `Your items` source is on. With `owners` each ends in a `user:`
 * qualifier per owner (GitHub matches users and organizations alike, and several combine as OR).
 */
export function mineSearches(
  since: number,
  mine: BoardSources["mine"],
  owners?: readonly string[],
): { alias: MineAlias; query: string }[] {
  const iso = sinceIso(since);
  const open = "archived:false sort:updated-desc";
  const all: { alias: MineAlias; on: boolean; query: string }[] = [
    { alias: "assigned", on: mine.assigned, query: `is:open assignee:@me ${open}` },
    { alias: "authored", on: mine.authored, query: `is:open is:pr author:@me ${open}` },
    { alias: "requested", on: mine.reviews, query: `is:open is:pr review-requested:@me ${open}` },
    {
      alias: "reviewed",
      on: mine.reviews,
      query: `is:open is:pr reviewed-by:@me -author:@me ${open}`,
    },
    { alias: "merged", on: mine.authored, query: `is:pr is:merged author:@me merged:>=${iso}` },
    {
      alias: "done",
      on: mine.assigned,
      query: `is:issue is:closed reason:completed assignee:@me closed:>=${iso}`,
    },
  ];
  const only = boardOwnerQualifier(owners);
  return all
    .filter((entry) => entry.on)
    .map(({ alias, query }) => ({ alias, query: query + only }));
}

/** The one query of `board.mine`: the viewer and every source's search. */
export function mineQuery(
  since: number,
  mine: BoardSources["mine"],
  projects = true,
  owners?: readonly string[],
): { query: string; aliases: MineAlias[] } {
  const searches = mineSearches(since, mine, owners);
  const fields = (alias: MineAlias) =>
    alias === "merged" || alias === "done" ? shippedFields(projects) : itemFields(projects);
  const body = searches.map(
    ({ alias, query }) =>
      `${alias}: search(type: ISSUE, first: ${BOARD.searchFirst}, query: ${quote(query)}) { nodes { ${fields(alias)} } }`,
  );
  return {
    query: `query BoardMine { ${["viewer { login id }", ...body].join(" ")} }`,
    aliases: searches.map((entry) => entry.alias),
  };
}

/** The project each of the viewer's open items is on: enough to suggest the project to read. */
export function suggestQuery(owners?: readonly string[]): string {
  const only = boardOwnerQualifier(owners);
  const node = `number repository { nameWithOwner } updatedAt ${PROJECT_URLS}`;
  const fields = `__typename ... on Issue { ${node} } ... on PullRequest { ${node} }`;
  const search = (alias: string, query: string) =>
    `${alias}: search(type: ISSUE, first: ${BOARD.searchFirst}, query: ${quote(query)}) { nodes { ${fields} } }`;
  return [
    "query BoardSuggest { viewer { login }",
    search("assigned", "is:open assignee:@me archived:false sort:updated-desc" + only),
    search("authored", "is:open is:pr author:@me archived:false sort:updated-desc" + only),
    "}",
  ].join(" ");
}

// ---- A project ----

const OPTIONS = "... on ProjectV2SingleSelectField { id options { id name color } }";

/**
 * One page of a project's items: node ids and Status options only. A page of a hundred full cards took
 * ten seconds, and the second page of a large project came back as a 502; ids come back in about a
 * second, and the cards are read by id (`cardsQuery`) in parallel.
 */
export function projectQuery(): string {
  return [
    "query BoardProject($owner: String!, $number: Int!, $cursor: String) {",
    "viewer { login }",
    "repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) {",
    "id title url viewerCanUpdate",
    `field(name: "Status") { ${OPTIONS} }`,
    `items(first: ${BOARD.projectPage}, after: $cursor) {`,
    "totalCount pageInfo { hasNextPage endCursor }",
    "nodes { id",
    'fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId } }',
    "} }",
    "} } }",
    "}",
  ].join(" ");
}

/** The cards of the project items with these node ids (GitHub allows a hundred). */
export function cardsQuery(ids: readonly string[]): string {
  const content = [
    cardFields(),
    `... on DraftIssue { title updatedAt assignees(first: 5) { ${LOGINS} } }`,
  ].join(" ");
  return `query BoardCards { nodes(ids: [${ids.map(quote).join(", ")}]) { ... on ProjectV2Item { id content { ${content} } } } }`;
}

// ---- One item ----

const PROJECT_DETAIL = [
  "projectItems(first: 5) { nodes { id",
  `project { id title url viewerCanUpdate field(name: "Status") { ${OPTIONS} } }`,
  'fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId name } }',
  "} }",
].join(" ");

const CHECK_RUNS =
  "statusCheckRollup { contexts(first: 100) { nodes { __typename ... on CheckRun { name status conclusion startedAt completedAt detailsUrl } ... on StatusContext { context state targetUrl } } } }";

/** The item page's one read, by repository and number. */
export function itemQuery(projects = true): string {
  const detail = [
    "id body viewerCanUpdate viewerCanSubscribe viewerSubscription",
    // Aliased: `comments { totalCount }` of the item's own fields takes no arguments.
    `thread: comments(last: ${BOARD.commentsLast}) { nodes { author { ${ACTOR} } body createdAt url } }`,
    projects ? PROJECT_DETAIL : "",
  ].join(" ");
  const pull = `headRefName baseRefName changedFiles ${CHECK_RUNS}`;
  return [
    "query BoardItem($owner: String!, $name: String!, $number: Int!) {",
    "viewer { login id }",
    "repository(owner: $owner, name: $name) { nameWithOwner",
    "issueOrPullRequest(number: $number) {",
    itemFields(projects),
    `... on Issue { ${detail} }`,
    `... on PullRequest { ${detail} ${pull} }`,
    "} }",
    "}",
  ].join(" ");
}

// ---- Writes ----

/** The node id of an issue or pull request and the viewer's id: what the assign and watch writes need. */
export const NODE_QUERY =
  "query BoardNode($owner: String!, $name: String!, $number: Int!) { viewer { id } repository(owner: $owner, name: $name) { issueOrPullRequest(number: $number) { __typename ... on Issue { id } ... on PullRequest { id } } } }";

export const SET_STATUS =
  "mutation BoardStatus($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) { updateProjectV2ItemFieldValue(input: {projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: {singleSelectOptionId: $optionId}}) { projectV2Item { id } } }";

/** Node ids come from GitHub and are quoted, never concatenated bare. */
export function assignMutation(assignable: string, assignee: string): string {
  return `mutation BoardAssign { addAssigneesToAssignable(input: {assignableId: ${quote(assignable)}, assigneeIds: [${quote(assignee)}]}) { clientMutationId } }`;
}

export const SUBSCRIBE =
  "mutation BoardSubscribe($subscribable: ID!, $state: SubscriptionState!) { updateSubscription(input: {subscribableId: $subscribable, state: $state}) { subscribable { viewerSubscription } } }";
