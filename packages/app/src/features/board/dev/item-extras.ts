// What the item page's tests need beyond the fake Board source (fixture.ts): an issue whose thread GitHub cuts, a merged pull request
// whose description is cut at 64 KB, a second session linking #702, and a host whose reads fail. Install before the fixture: the first
// handler to answer wins.
import { FakeCallError, fixtureTokens, type FakeTransport } from "../../../core/fixtures";
import type { SessionInfo } from "../../../core";
import { WORK_KEY } from "@hoorse/protocol/work";
import type { BoardComment, BoardItemDetail, BoardItemResponse } from "@hoorse/protocol/board";
import { BOARD_FIXTURE, BOARD_LOGIN } from "./fixture";

const MIN = 60_000;
const REPO = BOARD_FIXTURE.aurora;
export const EXTRA_REFS = {
  /** An open issue with 45 comments, the newest 30 in the thread, and a Status of Todo. */
  long: `${REPO}#388`,
  /** A merged pull request with a description cut at 64 KB and no checks. */
  clipped: `${REPO}#389`,
} as const;
/** A second session that links #702 (the fixture's own links #691 and #702). */
export const SECOND_SESSION = "ses_fx_board_702";

function detail(number: number, kind: "issue" | "pr", title: string, extra: Partial<BoardItemDetail>): BoardItemDetail {
  return {
    ref: `${REPO}#${number}`,
    kind,
    number,
    repo: REPO,
    title,
    url: `https://github.com/${REPO}/${kind === "pr" ? "pull" : "issues"}/${number}`,
    state: "open",
    assignees: [],
    labels: [],
    comments: 0,
    updated: Date.now() - 60 * MIN,
    id: `I_fx_${number}`,
    body: "",
    bodyClipped: false,
    thread: [],
    projects: [],
    subscription: "unsubscribed",
    canSubscribe: true,
    canUpdate: true,
    ...extra,
  };
}

function thread(count: number): BoardComment[] {
  return Array.from({ length: count }, (_, index) => ({
    author: index % 2 ? "mira" : BOARD_LOGIN,
    bot: false,
    body: `Comment ${46 - count + index} of 45.`,
    created: Date.now() - (count - index) * 30 * MIN,
    url: `https://github.com/${REPO}/issues/388#issuecomment-${index}`,
  }));
}

export interface ItemExtrasOptions {
  /** Every `board.item` read fails with this message (a 500). */
  fail?: string;
  /** Seeds a second session linking #702. */
  second?: boolean;
}

/** Answers the extra refs, and a failing host when asked; everything else falls through to the fixture. Returns the removal. */
export function installItemExtras(transport: FakeTransport, options: ItemExtrasOptions = {}): () => void {
  if (options.second) {
    const minute = Math.floor(Date.now() / MIN) * MIN;
    const session: SessionInfo = {
      id: SECOND_SESSION,
      projectID: "prj_aurora",
      title: "Review the move's pull request",
      agent: "build",
      cost: 0,
      tokens: fixtureTokens(),
      location: { directory: "/Users/demo/code/aurora" },
      time: { created: minute - 90 * MIN, updated: minute - 12 * MIN, busy: minute - 20 * MIN, idle: minute - 12 * MIN, viewed: minute - 12 * MIN },
      metadata: {
        [WORK_KEY]: { v: 1, sessionID: SECOND_SESSION, rev: 1, links: [{ ref: `${REPO}#702`, kind: "pr", title: "Move the product into apps/web (#691)", added: minute - 80 * MIN }], needs: [] },
      },
    };
    transport.sessions.set(SECOND_SESSION, session);
  }
  return transport.addRpcHandler((method, input) => {
    if (method !== "board.item") return undefined;
    if (options.fail) throw new FakeCallError(500, { _tag: "RpcError", type: "rpc.failed", message: options.fail });
    const ref = String(input?.ref ?? "").toLowerCase();
    const response = (item: BoardItemDetail): { output: BoardItemResponse } => ({ output: { gh: "ok", login: BOARD_LOGIN, fetched: Date.now(), item } });
    if (ref === EXTRA_REFS.long.toLowerCase()) {
      return response(detail(388, "issue", "Add a retry to the invoice export", { comments: 45, body: "The export fails once a week on a timeout. Retry it twice with a pause.", thread: thread(30) }));
    }
    if (ref === EXTRA_REFS.clipped.toLowerCase()) {
      const item = detail(389, "pr", "Auth reads, the long version", { state: "merged", closed: Date.now() - 3 * 24 * 60 * MIN, body: "A long description.\n\n".repeat(20), bodyClipped: true });
      return response({ ...item, pull: { item, checkRuns: [], reviews: [] } });
    }
    return undefined;
  });
}
