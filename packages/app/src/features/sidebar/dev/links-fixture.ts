// Work links on sidebar fixtures: the record a session's Work card keeps in its metadata, which the row's links line
// reads (SessionRow's `LinksLine`).
//   "links": the default fixture's first rows with 0 links (Harden the webhook dispatcher), 1 (Migrate billing tables),
//   6 (Pick a caching strategy) and 8 under a long title (the review session).
//   "links-300": 300 idle sessions (200 Aurora, 100 harbor-api), every third with 1, 8 or 6 links in turn.
import { WORK_KEY, type WorkLink, type WorkRecord } from "@hoorse/protocol/work";
import { buildFixture, fixtureIds, type FixtureSnapshot } from "../../../core/fixtures";
import { buildLargeFixture } from "./large-fixture";

const REPO = "northwind/aurora";

type Spec = [number, WorkLink["kind"], string];

const LINKS: Record<string, Spec[]> = {
  [fixtureIds.needsPermission]: [[201, "pr", "Billing schema v2: tables and backfill"]],
  [fixtureIds.needsAnswer]: [
    [77, "issue", "Search results are slow on large tenants"],
    [80, "pr", "Cache search results in Redis"],
    [81, "pr", "Invalidate on index writes"],
    [82, "pr", "In-memory LRU for search"],
    [90, "issue", "Warm the cache on deploy"],
    [91, "pr", "Warm search cache after deploy"],
  ],
  [fixtureIds.readyToReview]: [
    [640, "issue", "Export invoices as CSV"],
    [702, "pr", "Export invoices as CSV from the reports app"],
    [703, "pr", "CSV export: keep the header order stable"],
    [706, "issue", "Exports time out on large tenants"],
    [712, "pr", "Stream the export instead of buffering it"],
    [713, "pr", "Export: page through invoices 500 at a time"],
    [715, "issue", "Export progress in the reports app"],
    [718, "pr", "Show export progress"],
  ],
};

/** The long title, on the 3-link review session. */
export const LINKS_LONG_TITLE = "Investigate why the nightly invoice export times out on large tenant workspaces after the queue migration";

/** A Work record with `links`. */
export function workRecord(sessionID: string, links: readonly Spec[], at = Date.now()): WorkRecord {
  return { v: 1, sessionID, rev: 1, links: links.map(([n, kind, title]) => ({ ref: `${REPO}#${n}`, kind, title, added: at })), needs: [] };
}

function withLinks(data: FixtureSnapshot, linksOf: (id: string, index: number) => Spec[] | undefined): FixtureSnapshot {
  data.sessions = data.sessions.map((session, index) => {
    const links = linksOf(session.id, index);
    return links ? { ...session, metadata: { ...session.metadata, [WORK_KEY]: workRecord(session.id, links) } } : session;
  });
  return data;
}

export function buildLinksFixture(): FixtureSnapshot {
  const data = withLinks(buildFixture(), (id) => LINKS[id]);
  data.sessions = data.sessions.map((session) => (session.id === fixtureIds.readyToReview ? { ...session, title: LINKS_LONG_TITLE } : session));
  return data;
}

const CYCLE: Spec[][] = [LINKS[fixtureIds.needsPermission]!, LINKS[fixtureIds.readyToReview]!, LINKS[fixtureIds.needsAnswer]!];

export function buildLinks300Fixture(): FixtureSnapshot {
  const data = buildLargeFixture(Date.now(), { aurora: 200, harbor: 100, labDone: 0 });
  let added = 0;
  return withLinks(data, (id) => {
    if (!/^ses_fx_(aurora|harbor)_/.test(id)) return undefined;
    const at = added++;
    return at % 3 === 0 ? CYCLE[(at / 3) % 3] : undefined;
  });
}
