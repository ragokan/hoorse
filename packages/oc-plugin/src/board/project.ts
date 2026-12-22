// A GitHub Project's items as columns (§1.5): every page read once, cached whole, and sliced per call.
import { isRecord } from "../shared/record";
import type { GhFailure, GhOk } from "../work/gh";
import { isProjectScopeError } from "../work/graphql";
import type { BoardDeps } from "./deps";
import { boardOwners, ownersKeyPart } from "./env";
import { completeBoardChecks, errorText, ghOf, graphql, type GraphAnswer } from "./gql";
import { parseDraft, parseItem, projectKeyOf, text } from "./parse";
import { cardsQuery, projectQuery } from "./query";
import {
  BOARD,
  boardFacets,
  boardItemMatches,
  boardOwnerAllowed,
  type BoardColumn,
  type BoardDraft,
  type BoardFilter,
  type BoardItem,
  type BoardProjectInfo,
  type BoardProjectItem,
  type BoardProjectRequest,
  type BoardProjectResponse,
  NO_ASSIGNEE,
} from "./shared";

/** `owner/projects/N`, the one spelling the Board uses. */
export function parseProject(value: string): { owner: string; number: number } | null {
  const match = /^([\w.-]+)\/projects\/([1-9]\d{0,8})$/.exec(value.trim());
  return match ? { owner: match[1], number: Number(match[2]) } : null;
}

interface StatusOption {
  id: string;
  name: string;
  color?: string;
}

type ProjectReading =
  | { kind: "scope"; login: string | null; fetched: number }
  | { kind: "missing"; login: string | null; fetched: number }
  | {
      kind: "ok";
      login: string | null;
      fetched: number;
      info: BoardProjectInfo;
      options: StatusOption[];
      items: BoardProjectItem[];
      total: number;
      truncated: boolean;
    };

type Loaded = GhOk<ProjectReading> | GhFailure;

/** A reading kept in plugin storage that still has the shape this plugin reads. */
function isProjectReading(value: unknown): value is ProjectReading {
  if (!isRecord(value) || typeof value.fetched !== "number") return false;
  if (value.kind === "scope" || value.kind === "missing") return true;
  return (
    value.kind === "ok" &&
    isRecord(value.info) &&
    Array.isArray(value.options) &&
    Array.isArray(value.items) &&
    typeof value.total === "number" &&
    typeof value.truncated === "boolean"
  );
}

/** A project read bounds its pages together: the RPC allows a minute. */
const READ_BUDGET_MS = 55_000;

function optionsOf(field: unknown): StatusOption[] {
  if (!isRecord(field) || !Array.isArray(field.options)) return [];
  return field.options.filter(isRecord).flatMap((option): StatusOption[] => {
    const id = text(option.id);
    const name = text(option.name);
    if (!id || name === null) return [];
    const color = text(option.color);
    return [color ? { id, name, color } : { id, name }];
  });
}

function infoOf(page: Record<string, unknown>, owner: string, number: number) {
  const field = isRecord(page.field) && text(page.field.id) ? page.field : null;
  const url = text(page.url) ?? "";
  const key = projectKeyOf(url);
  const info: BoardProjectInfo = {
    id: text(page.id) ?? "",
    owner: key ? key.slice(0, key.indexOf("/")) : owner,
    number,
    title: text(page.title) ?? "",
    url,
    statusField: field ? text(field.id) : null,
    canWrite: page.viewerCanUpdate === true,
  };
  return { info, options: optionsOf(field) };
}

/** One project item of a page: its node id and its Status option. */
function listed(node: unknown): { id: string; option: string | null } | null {
  if (!isRecord(node)) return null;
  const id = text(node.id);
  if (!id) return null;
  return {
    id,
    option: isRecord(node.fieldValueByName) ? text(node.fieldValueByName.optionId) : null,
  };
}

/** The issue, pull request or draft a project item holds; null when it has no content to show. */
function parseCard(node: unknown, login: string): [string, BoardItem | BoardDraft] | null {
  if (!isRecord(node)) return null;
  const id = text(node.id);
  const content = node.content;
  if (!id || !isRecord(content)) return null;
  const item =
    content.__typename === "DraftIssue" ? parseDraft(content) : parseItem(content, login);
  return item ? [id, item] : null;
}

const isFailure = (value: unknown): value is GhFailure => isRecord(value) && value.ok === false;

/** The `projectV2` of an answer, or why there is none: the token lacks the scope, or the project isn't there. */
function pageOf(answer: GraphAnswer): Record<string, unknown> | "scope" | "missing" | GhFailure {
  const { data, errors } = answer;
  const owner = data && isRecord(data.repositoryOwner) ? data.repositoryOwner : null;
  if (owner && isRecord(owner.projectV2)) return owner.projectV2;
  if (isProjectScopeError({ errors })) return "scope";
  // A project or owner that isn't there is an answer; any other error is a failed read.
  if (errors.some((error) => error.type !== "NOT_FOUND"))
    return { ok: false, reason: "failed", message: errorText(errors) };
  return "missing";
}

/** The cursor of the next page, or undefined when this was the last (or the cursor didn't move). */
function nextCursor(connection: Record<string, unknown>, current: string | undefined) {
  const paging = isRecord(connection.pageInfo) ? connection.pageInfo : {};
  const next = text(paging.endCursor);
  return paging.hasNextPage === true && next && next !== current ? next : undefined;
}

/**
 * Cards are read this many to a call, and this many calls at a time. A call's time grows with its cards
 * (10 in 1.2 s, 25 in 2 s, 50 in 2.5 s, 100 in 6 s), so smaller calls side by side finish sooner.
 */
const CARDS_CHUNK = 25;
const CARDS_PARALLEL = 8;

/**
 * The cards of a project read by id while its pages of ids still arrive: `add` queues a page's ids and
 * returns at once, `done` waits for every card asked for. The first failure is the answer, and no call
 * starts after it.
 */
function cardReader(login: () => string, signal: AbortSignal) {
  const cards = new Map<string, BoardItem | BoardDraft>();
  const queue: string[][] = [];
  const running = new Set<Promise<void>>();
  let failure: GhFailure | undefined;
  const fail = (value: GhFailure) => {
    failure ??= value;
  };
  const failed = () => failure !== undefined;
  const call = async (ids: string[]) => {
    const result = await graphql(cardsQuery(ids), {}, { signal });
    if (!result.ok) return fail(result);
    const nodes = result.value.data?.nodes;
    if (!Array.isArray(nodes))
      return fail({
        ok: false,
        reason: "failed",
        message: errorText(result.value.errors) || "GitHub returned no cards",
      });
    await completeBoardChecks(nodes, signal);
    for (const node of nodes) {
      const card = parseCard(node, login());
      if (card) cards.set(card[0], card[1]);
    }
  };
  const pump = () => {
    while (!failed() && running.size < CARDS_PARALLEL && queue.length > 0) {
      const task: Promise<void> = call(queue.shift()!).finally(() => {
        running.delete(task);
        pump();
      });
      running.add(task);
    }
  };
  return {
    add(ids: readonly string[]) {
      for (let at = 0; at < ids.length; at += CARDS_CHUNK)
        queue.push(ids.slice(at, at + CARDS_CHUNK));
      pump();
    },
    async done(): Promise<GhOk<Map<string, BoardItem | BoardDraft>> | GhFailure> {
      while (running.size > 0) await Promise.all(running);
      return failure ?? { ok: true, value: cards };
    },
  };
}

async function loadProject(
  deps: BoardDeps,
  project: { owner: string; number: number },
  owners: readonly string[] | undefined,
): Promise<Loaded> {
  // A page that fails stops the cards already asked for.
  const stop = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(READ_BUDGET_MS), stop.signal]);
  try {
    return await readPages(deps, project, owners, signal);
  } finally {
    stop.abort();
  }
}

async function readPages(
  deps: BoardDeps,
  project: { owner: string; number: number },
  owners: readonly string[] | undefined,
  signal: AbortSignal,
): Promise<Loaded> {
  const entries: { id: string; option: string | null }[] = [];
  let found: ReturnType<typeof infoOf> | undefined;
  let login: string | null = null;
  let total = 0;
  let cursor: string | undefined;
  let truncated = false;
  // Each page's cards are asked for as it arrives, beside the next page of ids.
  const cards = cardReader(() => login ?? "", signal);
  for (;;) {
    const result = await graphql(
      projectQuery(),
      { owner: project.owner, number: project.number, cursor },
      { signal },
    );
    if (!result.ok) return result;
    const viewer = result.value.data?.viewer;
    if (isRecord(viewer)) login = text(viewer.login) ?? login;
    const page = pageOf(result.value);
    if (page === "scope" || page === "missing")
      return { ok: true, value: { kind: page, login, fetched: deps.now() } };
    if (isFailure(page)) return page;
    found ??= infoOf(page, project.owner, project.number);
    const connection = isRecord(page.items) ? page.items : null;
    if (!connection) return { ok: false, reason: "failed", message: "GitHub returned no items" };
    if (typeof connection.totalCount === "number") total = connection.totalCount;
    const nodes = Array.isArray(connection.nodes) ? connection.nodes : [];
    const ids = nodes.flatMap((node) => listed(node) ?? []);
    entries.push(...ids);
    cards.add(ids.map((entry) => entry.id));
    const next = nextCursor(connection, cursor);
    if (next === undefined) break;
    if (entries.length >= BOARD.projectMaxItems) {
      truncated = true;
      break;
    }
    cursor = next;
  }
  const read = await cards.done();
  if (!read.ok) return read;
  // A project's items can't be searched by owner: the cards of other owners' repositories are dropped here,
  // drafts stay, and the project's total is GitHub's less what was dropped.
  let dropped = 0;
  const items = entries.flatMap((entry) => {
    const item = read.value.get(entry.id);
    if (!item) return [];
    if (!boardOwnerAllowed(owners, item.kind === "draft" ? null : item.repo)) {
      dropped++;
      return [];
    }
    return [{ ...entry, item }];
  });
  return {
    ok: true,
    value: {
      kind: "ok",
      login,
      fetched: deps.now(),
      info: found.info,
      options: found.options,
      items,
      total: Math.max(0, total - dropped),
      truncated,
    },
  };
}

const same = (a: string | undefined, b: string | null) =>
  a !== undefined && b !== null && a.toLowerCase() === b.toLowerCase();

/** Assigned to the viewer, or the viewer's pull request when it has no assignee. */
function isMine(item: BoardItem | BoardDraft, login: string | null): boolean {
  if (login === null) return false;
  if (item.assignees.some((name) => same(name, login))) return true;
  return item.kind === "pr" && item.assignees.length === 0 && same(item.author, login);
}

const newest = (a: BoardProjectItem, b: BoardProjectItem) => b.item.updated - a.item.updated;

/** The Board's Not assigned: the filter rule's "no assignee". */
const UNASSIGNED: BoardFilter = { assignees: [NO_ASSIGNEE] };

/**
 * A reading's cards: every item but the pull requests that show inside an issue's card, which are those an issue on
 * the board names among its closers (`closedBy`, its first three). So counts, Mine, facets and filters see the issue
 * alone, and its pull requests follow it. A pull request that closes an issue which doesn't name it back (a fourth
 * closer) stays a card, so none goes missing.
 */
function cardsOf(items: readonly BoardProjectItem[]): BoardProjectItem[] {
  const inside = new Set<string>();
  for (const { item } of items)
    if (item.kind === "issue")
      for (const pull of item.closedBy ?? []) inside.add(pull.ref.toLowerCase());
  return items.filter(({ item }) => item.kind !== "pr" || !inside.has(item.ref.toLowerCase()));
}

/** Whether `filter` asks for anything: an empty one is no filter. */
function isFilter(filter: BoardFilter | undefined): filter is BoardFilter {
  return Boolean(
    filter && (filter.text?.trim() || filter.labels?.length || filter.assignees?.length),
  );
}

/**
 * The columns, and each column's newest items (all of `expand`'s), from a whole reading's cards. With a filter the
 * columns are the same and their counts, mine and items are the matches': what's listed doesn't move while typing.
 */
function slice(
  reading: Extract<ProjectReading, { kind: "ok" }>,
  cards: readonly BoardProjectItem[],
  expand: string | undefined,
  filter?: BoardFilter,
): Pick<BoardProjectResponse, "columns" | "items"> & { matched?: number } {
  const known = new Set(reading.options.map((option) => option.id));
  const groups = new Map<string | null, BoardProjectItem[]>();
  const present = new Set<string | null>();
  let matched = 0;
  for (const entry of cards) {
    // An option the field no longer has reads as no Status.
    const column = entry.option !== null && known.has(entry.option) ? entry.option : null;
    present.add(column);
    if (filter && !boardItemMatches(entry.item, filter)) continue;
    matched += 1;
    groups.set(column, [...(groups.get(column) ?? []), entry]);
  }
  const columns: BoardColumn[] = [];
  const items: BoardProjectItem[] = [];
  const add = (option: string | null, name: string, color?: string) => {
    const members = (groups.get(option) ?? []).sort(newest);
    columns.push({
      option,
      name,
      ...(color ? { color } : {}),
      count: members.length,
      mine: members.filter((entry) => isMine(entry.item, reading.login)).length,
      unassigned: members.filter((entry) => boardItemMatches(entry.item, UNASSIGNED)).length,
    });
    const whole = expand !== undefined && expand === (option ?? "");
    items.push(...(whole ? members : members.slice(0, BOARD.columnFirst)));
  };
  for (const option of reading.options) add(option.id, option.name, option.color);
  if (present.has(null) || reading.options.length === 0) add(null, "No Status");
  return { columns, items, ...(filter ? { matched } : {}) };
}

/** The reading's key: the project and, when set, the owners it was read under. */
export function projectKey(project: string, owners?: readonly string[]): string {
  return `board:project:${project.toLowerCase()}${ownersKeyPart(owners)}`;
}

/** The project of a key `projectKey` made, as `owner/projects/N`; undefined for any other key. */
export function parseProjectKey(key: string): string | undefined {
  const prefix = "board:project:";
  // The owners the reading was read under are the key's last part.
  const project = key.startsWith(prefix)
    ? (key.slice(prefix.length).split(":owners=")[0] ?? "")
    : "";
  return parseProject(project) ? project : undefined;
}

/**
 * The background refresh's read of a project: now, whatever is cached, joining a read already running, and not
 * an ask, under the owners the host is limited to now. Undefined when `project` isn't a project or is another
 * owner's (which reads as unset).
 */
export async function refreshProject(deps: BoardDeps, project: string) {
  const parsed = parseProject(project);
  if (!parsed) return undefined;
  const owners = await boardOwners();
  if (!boardOwnerAllowed(owners, `${parsed.owner}/projects/${parsed.number}`)) return undefined;
  return deps.reader.read(
    projectKey(project, owners),
    BOARD.cacheMs,
    () => loadProject(deps, parsed, owners),
    { keep: isProjectReading, fresh: true },
  );
}

const empty = () => ({ columns: [], items: [], total: 0, truncated: false });

/** `board.project`: the whole project from the cache for a minute, cut to columns per call. */
export async function readProject(
  deps: BoardDeps,
  request: BoardProjectRequest,
  signal?: AbortSignal,
): Promise<BoardProjectResponse> {
  const gh = await deps.ghStatus(signal);
  const base = {
    login: null,
    fetched: deps.now(),
    stale: false,
    scope: "ok",
    project: null,
  } as const;
  if (gh !== "ok") return { gh, ...base, ...empty() };
  const parsed = parseProject(request.project);
  if (!parsed)
    return {
      gh,
      ...base,
      ...empty(),
      error: "That is not a GitHub project (owner/projects/number)",
    };
  const owners = await boardOwners();
  // Another owner's project reads as unset.
  if (!boardOwnerAllowed(owners, `${parsed.owner}/projects/${parsed.number}`))
    return { gh, ...base, ...empty(), error: "Not in the Board's owners" };
  const read = await deps.reader.read(
    projectKey(request.project, owners),
    BOARD.cacheMs,
    () => loadProject(deps, parsed, owners),
    { reuse: true, keep: isProjectReading },
  );
  if (!read.ok) return { gh: ghOf(read.failure), ...base, ...empty(), error: read.failure.message };
  const { value } = read;
  const { login, fetched } = value;
  if (value.kind === "scope") return { gh, ...base, login, fetched, scope: "missing", ...empty() };
  if (value.kind === "missing")
    return { gh, ...base, login, fetched, ...empty(), error: "Not found or no access" };
  const shown = cardsOf(value.items);
  return {
    gh,
    login,
    fetched,
    stale: read.stale,
    scope: "ok",
    project: value.info,
    ...slice(value, shown, request.expand, isFilter(request.filter) ? request.filter : undefined),
    facets: boardFacets(shown.map((entry) => entry.item)),
    total: value.total,
    truncated: value.truncated,
    ...(read.failure ? { error: read.failure.message } : {}),
  };
}
