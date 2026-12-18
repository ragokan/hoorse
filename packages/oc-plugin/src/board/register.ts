// The Board's RPCs on the one `opencode-improved` registration. Like `work.state` they answer from gh and
// never throw for it: a gh failure is an answer (`gh`, `error`, `stale`). A refusal, an unknown session, a
// stale revision or a write GitHub declined is a `board.policy` error with a code.
import type { Plugin } from "@opencode/plugin";
import type { RpcCallContext, RpcHandlers } from "@opencode/plugin/promise/rpc";
import type { RpcContribution } from "../index";
import { OwnServiceError } from "../runtime/own-service";
import { workCache, type WorkCache } from "../work/cache";
import { ghStatus, type GhFailure } from "../work/gh";
import { folderRepos, type FolderRepos } from "../work/search";
import { applyWorkOps } from "../work/writer";
import type { BoardDeps } from "./deps";
import { BoardPolicyError } from "./errors";
import { readFolders } from "./folders";
import { knownGhStatus } from "./gql";
import { readItem } from "./item";
import { linkItem, type WriteWork } from "./link";
import { readMine } from "./mine-read";
import { readProject } from "./project";
import { boardMethods } from "./rpc";
import { createReader, KEPT_SLOTS } from "./reader";
import { getSources, setSources, storedSources } from "./sources";
import { BOARD } from "./shared";
import type {
  BoardAssign,
  BoardFoldersRequest,
  BoardItemRequest,
  BoardLink,
  BoardMineRequest,
  BoardProjectRequest,
  BoardSourcesSetRequest,
  BoardStatusSet,
  BoardSubscribe,
  GhStatus,
} from "./shared";
import { assignToMe, setStatus, subscribeTo } from "./writes";

export interface BoardRpcOptions {
  ghStatus?: (signal?: AbortSignal) => Promise<GhStatus>;
  now?: () => number;
  cache?: WorkCache;
  folderRepos?: FolderRepos;
  writeWork?: WriteWork;
}

type PolicyContext = RpcCallContext<{
  input: {};
  output: {};
  errors: (typeof boardMethods)["board.mine"]["errors"];
}>;

const failuresKey = Symbol.for("opencode-improved.board.failures.v1");
const globals = globalThis as typeof globalThis & { [failuresKey]?: Map<string, GhFailure> };

export function createBoardRpc(
  ctx: Plugin.Context,
  options: BoardRpcOptions = {},
): RpcContribution {
  const cache = options.cache ?? workCache();
  // Every Location registers this area; the reason a read failed is remembered for all of them.
  const failures = (globals[failuresKey] ??= new Map());
  const deps: BoardDeps = {
    // Known once it has answered, and across a restart: a read doesn't wait on `gh auth status` (0.7 s).
    ghStatus: options.ghStatus ?? knownGhStatus(ghStatus, ctx.storage),
    now: options.now ?? Date.now,
    // A view polling once a minute gets the last reading at once and a new one behind it.
    // The last reading of the project and of My work outlives a restart, in plugin storage.
    reader: createReader(cache, failures, {
      now: options.now,
      reuseMs: BOARD.pollMs,
      keep: { storage: ctx.storage, slots: KEPT_SLOTS },
    }),
    cache,
    folderRepos: options.folderRepos ?? folderRepos(),
  };
  const writeWork: WriteWork =
    options.writeWork ??
    ((sessionID, ops, signal) => applyWorkOps(sessionID, ops, signal, ctx.storage));

  async function policy<T>(context: PolicyContext, run: () => Promise<T>) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof BoardPolicyError)
        return context.error("board.policy", error.message, { code: error.code });
      if (error instanceof OwnServiceError)
        return context.error("board.policy", error.code, { code: error.code });
      if (context.signal.aborted)
        return context.error("board.policy", "The GitHub call was cancelled", {
          code: "cancelled",
        });
      throw error;
    }
  }
  const ok = { ok: true } as const;

  const handlers: RpcHandlers<{
    id: "opencode-improved";
    methods: typeof boardMethods;
    events: {};
  }> = {
    "board.mine": (input, context) =>
      policy(context, async () =>
        readMine(deps, input as BoardMineRequest, await storedSources(ctx.storage), context.signal),
      ),
    "board.project": (input, context) =>
      policy(context, () => readProject(deps, input as BoardProjectRequest, context.signal)),
    "board.item": (input, context) =>
      policy(context, () => readItem(deps, input as BoardItemRequest, context.signal)),
    "board.folders": (input, context) =>
      policy(context, () => readFolders(deps, input as BoardFoldersRequest, context.signal)),
    "board.sources.get": (_input, context) => policy(context, () => getSources(deps, ctx.storage)),
    "board.sources.set": (input, context) =>
      policy(context, () => setSources(deps, ctx.storage, input as BoardSourcesSetRequest)),
    "board.status.set": (input, context) =>
      policy(context, async () => {
        await setStatus(deps, input as BoardStatusSet);
        return ok;
      }),
    "board.assign": (input, context) =>
      policy(context, async () => {
        await assignToMe(deps, input as BoardAssign);
        return ok;
      }),
    "board.subscribe": (input, context) =>
      policy(context, async () => {
        await subscribeTo(deps, input as BoardSubscribe);
        return ok;
      }),
    "board.link": (input, context) =>
      policy(context, async () => {
        await linkItem(writeWork, input as BoardLink, context.signal);
        return ok;
      }),
  };
  return { methods: boardMethods, handlers };
}
