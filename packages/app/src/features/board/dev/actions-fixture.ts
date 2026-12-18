// The plugin's Board answers the item menu, Start session and the Status picker need, over the fake transport: the folder map,
// the item's detail with what GitHub lets this user do, the link into a session's Work card, and the three writes, each able to
// refuse as the plugin does. For this slice's tests and dev entry; the whole-Board fixture is dev/fixture.ts.
import { FakeCallError, FOLDERS, type FakeTransport } from "../../../core/fixtures";
import type { BoardItem, BoardItemDetail, BoardItemProject } from "@hoorse/protocol/board";
import type { WorkRecord } from "@hoorse/protocol/work";

export const ISSUE: BoardItem = {
  ref: "northwind/aurora#387",
  kind: "issue",
  number: 387,
  repo: "northwind/aurora",
  title: "Set the Vercel project's Root Directory for the preview build",
  url: "https://github.com/northwind/aurora/issues/387",
  state: "open",
  author: "demo-dev",
  assignees: [],
  labels: ["infra"],
  comments: 3,
  updated: Date.UTC(2026, 11, 17, 12, 0),
};

export const PULL: BoardItem = {
  ...ISSUE,
  ref: "northwind/aurora#702",
  kind: "pr",
  number: 702,
  title: "Read Better Auth sessions on the edge",
  url: "https://github.com/northwind/aurora/pull/702",
};

/** The project Status of ISSUE in "northwind/projects/1". */
export const STATUS_PROJECT: BoardItemProject = {
  projectId: "PVT_aurora",
  itemId: "PVTI_387",
  title: "Aurora v2",
  url: "https://github.com/orgs/northwind/projects/1",
  statusField: "PVTSSF_status",
  option: "opt_todo",
  options: [
    { id: "opt_backlog", name: "Backlog", color: "GRAY" },
    { id: "opt_todo", name: "Todo", color: "BLUE" },
    { id: "opt_progress", name: "In Progress", color: "YELLOW" },
    { id: "opt_review", name: "Code Review", color: "ORANGE" },
    { id: "opt_done", name: "Done", color: "GREEN" },
  ],
  canWrite: true,
};

/** A refusal as the plugin sends one: `board.policy` with a code. */
function policy(code: string, message: string): FakeCallError {
  return new FakeCallError(400, { _tag: "RpcError", type: "board.policy", message, data: { code } });
}

export interface ActionsFixtureOptions {
  /** The plugin predates the Board: every `board.*` method is an unknown method. */
  outdated?: boolean;
  /** folder → lower-cased `owner/repo` list `board.folders` answers (only for the folders it is asked about). */
  repos?: Record<string, string[]>;
  /** `board.link` refuses with this message. */
  linkRefused?: string;
  /** `board.folders` takes this long to answer. */
  foldersDelayMs?: number;
  /** What GitHub lets this user do with the item (default: everything, not yet assigned or watching). */
  detail?: Partial<Pick<BoardItemDetail, "canUpdate" | "canSubscribe" | "subscription" | "assignees">>;
  /** The login `board.item` answers for the viewer. */
  login?: string;
  /** The writes refuse with this code and message. */
  refuse?: { status?: [code: string, message: string]; assign?: [code: string, message: string]; subscribe?: [code: string, message: string] };
}

export interface ActionsFixture {
  /** Every `board.*` request, in order. */
  calls: { method: string; input: any }[];
  remove(): void;
}

/** The default folder map: the fixture home's `aurora` wraps the repository the way a user's `~/work` wraps a checkout. */
export const REPOS: Record<string, string[]> = {
  [FOLDERS.aurora]: ["northwind/aurora"],
  [`${FOLDERS.aurora}/web`]: ["northwind/aurora"],
  [FOLDERS.harbor]: ["acme/harbor-api"],
};

export function installActionsFixture(fake: FakeTransport, options: ActionsFixtureOptions = {}): ActionsFixture {
  const calls: ActionsFixture["calls"] = [];
  const login = options.login ?? "demo-dev";
  // What GitHub holds for the item: the writes change it, as they do there.
  const held = { subscription: options.detail?.subscription ?? null, assignees: [...(options.detail?.assignees ?? [])] };
  const remove = fake.addRpcHandler(async (method, input) => {
    if (!method.startsWith("board.")) return undefined;
    calls.push({ method, input });
    if (options.outdated)
      throw new FakeCallError(400, { _tag: "RpcError", type: "rpc.method_not_found", message: `Unknown RPC method: opencode-improved.${method}` });
    switch (method) {
      case "board.folders": {
        if (options.foldersDelayMs) await new Promise((resolve) => setTimeout(resolve, options.foldersDelayMs));
        const asked = new Set<string>(input.folders);
        const repos = Object.fromEntries(Object.entries(options.repos ?? REPOS).filter(([folder]) => asked.has(folder)));
        return { output: { gh: "ok", repos } };
      }
      case "board.item": {
        const known = [ISSUE, PULL].find((item) => item.ref === input.ref);
        if (!known) return { output: { gh: "ok", login, fetched: Date.now(), item: null } };
        const detail: BoardItemDetail = {
          ...known,
          id: `node_${known.number}`,
          body: "",
          bodyClipped: false,
          thread: [],
          projects: [STATUS_PROJECT],
          canSubscribe: true,
          canUpdate: true,
          ...options.detail,
          subscription: held.subscription,
          assignees: held.assignees,
        };
        return { output: { gh: "ok", login, fetched: Date.now(), item: detail } };
      }
      case "board.link": {
        if (options.linkRefused) throw policy("failed", options.linkRefused);
        const session = fake.sessions.get(input.sessionID);
        if (!session) throw policy("not_found", "Unknown session");
        const existing = session.metadata?.["opencode-improved.work"] as WorkRecord | undefined;
        const work: WorkRecord = {
          v: 1,
          sessionID: session.id,
          rev: (existing?.rev ?? 0) + 1,
          links: [...(existing?.links ?? []), { ref: input.ref, kind: input.kind, title: input.title, added: Date.now() }],
          needs: existing?.needs ?? [],
        };
        const metadata = { ...session.metadata, "opencode-improved.work": work };
        const saved = { ...session, metadata };
        fake.sessions.set(session.id, saved);
        const timeline = fake.timelines.get(session.id);
        if (timeline) fake.timelines.set(session.id, { ...timeline, info: saved });
        fake.emit("session.metadata.updated", { sessionID: session.id, metadata });
        return { output: { ok: true } };
      }
      case "board.status.set": {
        const refusal = options.refuse?.status;
        if (refusal) throw policy(refusal[0], refusal[1]);
        return { output: { ok: true } };
      }
      case "board.assign": {
        const refusal = options.refuse?.assign;
        if (refusal) throw policy(refusal[0], refusal[1]);
        if (!held.assignees.includes(login)) held.assignees.push(login);
        return { output: { ok: true } };
      }
      case "board.subscribe": {
        const refusal = options.refuse?.subscribe;
        if (refusal) throw policy(refusal[0], refusal[1]);
        held.subscription = input.on ? "subscribed" : "unsubscribed";
        return { output: { ok: true } };
      }
    }
    return undefined;
  });
  return { calls, remove };
}

