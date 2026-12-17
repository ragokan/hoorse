// A GitHub Project's items as columns (§1.5): every page read once, cached whole, and sliced per call.
import { isRecord } from "../shared/record";
import type { GhFailure, GhOk } from "../work/gh";
import { isProjectScopeError } from "../work/graphql";
import type { BoardDeps } from "./deps";
import { errorText, ghOf, graphql, type GraphAnswer } from "./gql";
import { parseDraft, parseItem, projectKeyOf, text } from "./parse";
import { cardsQuery, projectQuery } from "./query";
import {
  BOARD,
  type BoardColumn,
  type BoardDraft,
  type BoardItem,
  type BoardProjectInfo,
  type BoardProjectItem,
  type BoardProjectRequest,
  type BoardProjectResponse,
} from "./shared";

/** `owner/projects/N`, the one spelling the Board uses. */
export function parseProject(value: string): { owner: string; number: number } | null {
  const match = /^([\w.-]+)\/projects\/([1-9]\d{0,8})$/.exec(value.trim());
  return match ? { owner: match[1]!, number: Number(match[2]) } : null;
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

/** Cards are read this many to a call, and this many calls at a time. */
const CARDS_CHUNK = 50;
const CARDS_PARALLEL = 5;

/** The cards of `ids` by item id, read in parallel chunks; the first failure is the answer. */
async function readCards(
  ids: readonly string[],
  login: string,
  signal: AbortSignal,
): Promise<GhOk<Map<string, BoardItem | BoardDraft>> | GhFailure> {
  const chunks: string[][] = [];
  for (let at = 0; at < ids.length; at += CARDS_CHUNK) chunks.push(ids.slice(at, at + CARDS_CHUNK));
  const cards = new Map<string, BoardItem | BoardDraft>();
  let failure: GhFailure | undefined;
  let next = 0;
  const work = async () => {
    while (failure === undefined && next < chunks.length) {
      const result = await graphql(cardsQuery(chunks[next++]!), {}, { signal });
      if (!result.ok) {
        failure ??= result;
        return;
      }
      const nodes = result.value.data?.nodes;
      if (!Array.isArray(nodes)) {
        failure ??= {
          ok: false,
          reason: "failed",
          message: errorText(result.value.errors) || "GitHub returned no cards",
        };
        return;
      }
      for (const node of nodes) {
        const card = parseCard(node, login);
        if (card) cards.set(card[0], card[1]);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CARDS_PARALLEL, chunks.length) }, work));
  return failure ?? { ok: true, value: cards };
}

async function loadProject(
  deps: BoardDeps,
  project: { owner: string; number: number },
): Promise<Loaded> {
  const signal = AbortSignal.timeout(READ_BUDGET_MS);
  const entries: { id: string; option: string | null }[] = [];
  let found: ReturnType<typeof infoOf> | undefined;
  let login: string | null = null;
  let total = 0;
  let cursor: string | undefined;
  let truncated = false;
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
    entries.push(...nodes.flatMap((node) => listed(node) ?? []));
    const next = nextCursor(connection, cursor);
    if (next === undefined) break;
    if (entries.length >= BOARD.projectMaxItems) {
      truncated = true;
      break;
    }
    cursor = next;
  }
  const cards = await readCards(
    entries.map((entry) => entry.id),
    login ?? "",
    signal,
  );
  if (!cards.ok) return cards;
  const items = entries.flatMap((entry) => {
    const item = cards.value.get(entry.id);
    return item ? [{ ...entry, item }] : [];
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
      total,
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

/** The columns, and each column's newest items (all of `expand`'s), from a whole reading. */
function slice(
  reading: Extract<ProjectReading, { kind: "ok" }>,
  expand: string | undefined,
): Pick<BoardProjectResponse, "columns" | "items"> {
  const known = new Set(reading.options.map((option) => option.id));
  const groups = new Map<string | null, BoardProjectItem[]>();
  for (const entry of reading.items) {
    // An option the field no longer has reads as no Status.
    const column = entry.option !== null && known.has(entry.option) ? entry.option : null;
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
    });
    const whole = expand !== undefined && expand === (option ?? "");
    items.push(...(whole ? members : members.slice(0, BOARD.columnFirst)));
  };
  for (const option of reading.options) add(option.id, option.name, option.color);
  if (groups.has(null) || reading.options.length === 0) add(null, "No Status");
  return { columns, items };
}

export function projectKey(project: string): string {
  return `board:project:${project.toLowerCase()}`;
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
  const read = await deps.reader.read(projectKey(request.project), BOARD.cacheMs, () =>
    loadProject(deps, parsed),
  );
  if (!read.ok) return { gh: ghOf(read.failure), ...base, ...empty(), error: read.failure.message };
  const { value } = read;
  const { login, fetched } = value;
  if (value.kind === "scope") return { gh, ...base, login, fetched, scope: "missing", ...empty() };
  if (value.kind === "missing")
    return { gh, ...base, login, fetched, ...empty(), error: "Not found or no access" };
  return {
    gh,
    login,
    fetched,
    stale: read.stale,
    scope: "ok",
    project: value.info,
    ...slice(value, request.expand),
    total: value.total,
    truncated: value.truncated,
    ...(read.failure ? { error: read.failure.message } : {}),
  };
}
