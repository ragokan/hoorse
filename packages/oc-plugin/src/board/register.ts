// The Board's RPCs on the one `opencode-improved` registration. Like `work.state` they answer from gh and
// never throw for it: a gh failure is an answer (`gh`, `error`, `stale`). A refusal, an unknown session, a
// stale revision or a write GitHub declined is a `board.policy` error with a code.
import type { Plugin } from "@opencode/plugin";
import type { RpcCallContext } from "@opencode/plugin/promise/rpc";
import type { RpcContribution } from "../index";
import { OwnServiceError } from "../runtime/own-service";
import { area } from "../runtime/rpc";
import { applyWorkOps } from "../work/writer";
import { createBoardDeps, type BoardDepsOptions } from "./deps";
import { BoardPolicyError } from "./errors";
import { configureBoardEnv } from "./env";
import { readFolders } from "./folders";
import { readAvatars } from "./avatars";
import { readItem } from "./item";
import { linkItem, type WriteWork } from "./link";
import { readMine } from "./mine-read";
import { readProject } from "./project";
import { boardRefreshRunning } from "./refresh";
import { boardMethods } from "./rpc";
import { getSources, setSources, storedSources } from "./sources";
import { assignToMe, setStatus, subscribeTo } from "./writes";

export interface BoardRpcOptions extends BoardDepsOptions {
  writeWork?: WriteWork;
}

type PolicyContext = RpcCallContext<{
  input: {};
  output: {};
  errors: (typeof boardMethods)["board.mine"]["errors"];
}>;

export function createBoardRpc(
  ctx: Plugin.Context,
  options: BoardRpcOptions = {},
): RpcContribution {
  // The plugin options may name a settings file with the user's GitHub token (board/env.ts).
  configureBoardEnv(ctx.options);
  const deps = createBoardDeps(ctx, options);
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

  return area(boardMethods, {
    "board.mine": ({ since }, context) =>
      policy(context, async () =>
        readMine(deps, { since }, await storedSources(ctx.storage), context.signal),
      ),
    "board.project": (input, context) =>
      policy(context, () => readProject(deps, input, context.signal)),
    "board.item": (input, context) => policy(context, () => readItem(deps, input, context.signal)),
    "board.folders": (input, context) =>
      policy(context, () => readFolders(deps, input, context.signal)),
    "board.sources.get": (_input, context) =>
      policy(context, async () => ({
        ...(await getSources(deps, ctx.storage)),
        // Devices look for the host that keeps the Board fresh (the one that runs the background refresh).
        ...(boardRefreshRunning() ? { refresh: true } : {}),
      })),
    "board.sources.set": (input, context) =>
      policy(context, () => setSources(deps, ctx.storage, input)),
    "board.status.set": (input, context) =>
      policy(context, async () => {
        await setStatus(deps, input);
        return ok;
      }),
    "board.assign": (input, context) =>
      policy(context, async () => {
        await assignToMe(deps, input);
        return ok;
      }),
    "board.subscribe": (input, context) =>
      policy(context, async () => {
        await subscribeTo(deps, input);
        return ok;
      }),
    "board.link": (input, context) =>
      policy(context, async () => {
        await linkItem(writeWork, input, context.signal);
        return ok;
      }),
    "board.avatars": (input, context) =>
      policy(context, () => readAvatars(deps, input, context.signal)),
  });
}
