// The fake `board.items` (PLAN-v2 §1.4), and the Sessions board's sessions: mockup screen 03's cards over the fixture's
// made-up repositories. `itemsAnswer` gives each asked ref its fixture item, or null when the fixture has none.
// `installSessionsFixture` seeds sessions that link (or name in their title) items in every column, and answers
// `work.search` (Link…'s search) from the fixture's items.
import { boardOwnerAllowed, type BoardItem, type BoardItemsRequest, type BoardItemsResponse, type GhStatus } from "@hoorse/protocol/board";
import { WORK_KEY, type WorkLink, type WorkRecord } from "@hoorse/protocol/work";
import { fixtureTokens, FOLDERS, type FakeTransport } from "../../../core/fixtures";
import type { SessionInfo } from "../../../core";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const AURORA = "northwind/aurora";
const HARBOR = "northwind/harbor-api";
const SITE = "aurora/site";

export interface ItemsFixture {
  now: number;
  gh: GhStatus;
  login: string;
  /** The fixture's items by canonical ref. */
  items: ReadonlyMap<string, BoardItem>;
  /** The host's owners: like the plugin, refs of other owners are left out of the answer. */
  owners?: readonly string[];
}

/** Sessions the Sessions board fixture seeds, by what they show. */
export const SESSIONS_FIXTURE = {
  /** Links four harbor-api pull requests, three still open: Waiting, "Review required". */
  harbor: "ses_fx_sb_harbor",
  /** "Review #701": a bare #701 in an aurora title, approved: Waiting, "Approved · waiting to merge". */
  review: "ses_fx_sb_701",
  /** Links #675 and its three merged pull requests: Merged. */
  auth: "ses_fx_sb_675",
  /** "Aurora #673 …": a title ref to a closed issue, not linked: Merged, with Link on its row. */
  video: "ses_fx_sb_673",
  /** "Aurora #663 …": the same, older. */
  files: "ses_fx_sb_663",
  /** Links an open issue of another owner (aurora/site): Waiting, and hidden when the host lists only northwind. */
  site: "ses_fx_sb_site",
} as const;

/** Items the Board's own fixture doesn't hold: the closed issues two session titles name. */
function extraItems(now: number): BoardItem[] {
  const issue = (number: number, title: string, closed: number): BoardItem => ({
    ref: `${AURORA}#${number}`,
    kind: "issue",
    number,
    repo: AURORA,
    title,
    url: `https://github.com/${AURORA}/issues/${number}`,
    state: "closed",
    assignees: [],
    labels: [],
    comments: 1,
    updated: closed,
    closed,
  });
  return [
    issue(673, "Video: the new model in the generator", now - 2 * DAY),
    issue(663, "Files keep working when a network blocks the CDN", now - 3 * DAY),
    {
      ref: `${SITE}#14`,
      kind: "issue",
      number: 14,
      repo: SITE,
      title: "Pricing page: the yearly toggle",
      url: `https://github.com/${SITE}/issues/14`,
      state: "open",
      assignees: [],
      labels: [],
      comments: 0,
      updated: now - DAY,
    },
  ];
}

function known(fx: ItemsFixture): Map<string, BoardItem> {
  const all = new Map<string, BoardItem>();
  for (const item of [...fx.items.values(), ...extraItems(fx.now)]) all.set(item.ref.toLowerCase(), item);
  return all;
}

export function itemsAnswer(input: BoardItemsRequest, fx: ItemsFixture): BoardItemsResponse {
  const shell = { gh: fx.gh, login: fx.gh === "ok" ? fx.login : null, fetched: fx.now, stale: false, items: {} };
  if (fx.gh !== "ok") return shell;
  const all = known(fx);
  const items: Record<string, BoardItem | null> = {};
  for (const ref of input?.refs ?? []) {
    if (!boardOwnerAllowed(fx.owners, ref.slice(0, ref.indexOf("#")))) continue;
    items[ref.toLowerCase()] = all.get(ref.toLowerCase()) ?? null;
  }
  return { ...shell, items };
}

function session(id: string, directory: string, projectID: string, title: string, updated: number): SessionInfo {
  return {
    id,
    projectID,
    title,
    agent: "build",
    cost: 0,
    tokens: fixtureTokens(),
    location: { directory },
    time: { created: updated - 2 * HOUR, updated, idle: updated, viewed: updated },
  };
}

function withLinks(info: SessionInfo, links: Omit<WorkLink, "added">[]): SessionInfo {
  const record: WorkRecord = { v: 1, sessionID: info.id, rev: 1, links: links.map((link) => ({ ...link, added: info.time.created })), needs: [] };
  return { ...info, metadata: { ...info.metadata, [WORK_KEY]: record } };
}

/** Seeds the Sessions board's sessions and answers `work.search` from `items`. Returns the removal of the handler. */
export function installSessionsFixture(transport: FakeTransport, now: number, items: ReadonlyMap<string, BoardItem>): () => void {
  const pr = (repo: string, number: number, title: string) => ({ ref: `${repo}#${number}`, kind: "pr" as const, title });
  const seeded = [
    withLinks(session(SESSIONS_FIXTURE.harbor, FOLDERS.harbor, "prj_harbor", "Harbor API updates", now - 2 * HOUR - 40 * MIN), [
      pr(HARBOR, 1129, "Upload resume: keep the offset after a reconnect"),
      pr(HARBOR, 1078, "Search: debounce the index rebuild"),
      pr(HARBOR, 1077, "Settings sync: first pass"),
      pr(HARBOR, 1075, "Logs: rotate at 10 MB"),
    ]),
    session(SESSIONS_FIXTURE.review, FOLDERS.aurora, "prj_aurora", "Review #701", now - 2 * HOUR),
    withLinks(session(SESSIONS_FIXTURE.auth, FOLDERS.aurora, "prj_aurora", "Aurora #675 Auth reads branch", now - 4 * HOUR), [
      { ref: `${AURORA}#675`, kind: "issue", title: "Auth reads: one light read library replaces the adapter reads" },
      pr(AURORA, 677, "Auth reads, part 1 of 3 (#675)"),
      pr(AURORA, 679, "Auth reads, part 2 of 3 (#675)"),
      pr(AURORA, 680, "Auth reads, part 3 of 3 (#675)"),
    ]),
    session(SESSIONS_FIXTURE.video, FOLDERS.aurora, "prj_aurora", "Aurora #673 Video model", now - 10 * HOUR),
    session(SESSIONS_FIXTURE.files, FOLDERS.aurora, "prj_aurora", "Aurora #663 - Files over a blocked network", now - DAY - 12 * HOUR),
    withLinks(session(SESSIONS_FIXTURE.site, FOLDERS.aurora, "prj_aurora", "Pricing page toggle", now - 5 * HOUR), [{ ref: `${SITE}#14`, kind: "issue", title: "Pricing page: the yearly toggle" }]),
  ];
  for (const info of seeded) if (!transport.sessions.has(info.id)) transport.sessions.set(info.id, info);
  const all = [...items.values(), ...extraItems(now)];
  return transport.addRpcHandler((method, input) => {
    if (method !== "work.search") return undefined;
    const query = String(input?.query ?? "").toLowerCase();
    const found = all
      .filter((item) => item.state === "open" || item.state === "draft")
      .filter((item) => String(item.number).startsWith(query) || item.title.toLowerCase().includes(query))
      .map((item) => ({ repo: item.repo, number: item.number, kind: item.kind, state: item.state, title: item.title, url: item.url }));
    return { output: { gh: "ok", repos: 2, searched: 2, failed: 0, items: found } };
  });
}