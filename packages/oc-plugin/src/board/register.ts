// The Board's RPCs on the one `opencode-improved` registration. Like `work.state` they answer from gh and
// never throw for it: a gh failure is an answer (`gh`, `error`, `stale`). A refusal, an unknown session, a
// stale revision or a write GitHub declined is a `board.policy` error with a code.
import type { Plugin } from "@opencode/plugin";
import type { RpcCallContext, RpcHandlers } from "@opencode/plugin/promise/rpc";
import type { RpcContribution } from "../index";
import { OwnServiceError } from "../runtime/own-service";
import { isRecord } from "../shared/record";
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
import type {
  BoardLink,
  BoardProjectRequest,
  BoardSourcesSetRequest,
  BoardStatusSet,
} from "./shared";
import { assignToMe, setStatus, subscribeTo } from "./writes";

export interface BoardRpcOptions extends BoardDepsOptions {
  writeWork?: WriteWork;
}

type PolicyContext = RpcCallContext<{
  input: {};
  output: {};
  errors: (typeof boardMethods)["board.mine"]["errors"];
}>;

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isProject(input: unknown): input is BoardProjectRequest {
  if (!isRecord(input) || typeof input.project !== "string") return false;
  const { expand, filter } = input;
  if (expand !== undefined && typeof expand !== "string") return false;
  return (
    filter === undefined ||
    (isRecord(filter) &&
      (filter.text === undefined || typeof filter.text === "string") &&
      (filter.labels === undefined || strings(filter.labels)) &&
      (filter.assignees === undefined || strings(filter.assignees)))
  );
}

function isSources(input: unknown): input is BoardSourcesSetRequest {
  if (!isRecord(input) || typeof input.rev !== "number" || !isRecord(input.sources)) return false;
  const { project, mine } = input.sources;
  return (
    (project === null || typeof project === "string") &&
    isRecord(mine) &&
    typeof mine.assigned === "boolean" &&
    typeof mine.authored === "boolean" &&
    typeof mine.reviews === "boolean"
  );
}

function isStatus(input: unknown): input is BoardStatusSet {
  return (
    isRecord(input) &&
    boardMethods["board.status.set"].input.required.every((key) => typeof input[key] === "string")
  );
}

function isLink(input: unknown): input is BoardLink {
  return (
    isRecord(input) &&
    typeof input.sessionID === "string" &&
    typeof input.ref === "string" &&
    (input.kind === "issue" || input.kind === "pr") &&
    typeof input.title === "string"
  );
}

function requireInput(valid: boolean): asserts valid {
  if (!valid) throw new BoardPolicyError("invalid_input");
}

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

  const handlers: RpcHandlers<{
    id: "opencode-improved";
    methods: typeof boardMethods;
    events: {};
  }> = {
    "board.mine": (input, context) =>
      policy(context, async () => {
        requireInput(isRecord(input) && typeof input.since === "number");
        return readMine(
          deps,
          { since: input.since },
          await storedSources(ctx.storage),
          context.signal,
        );
      }),
    "board.project": (input, context) =>
      policy(context, () => {
        requireInput(isProject(input));
        return readProject(deps, input, context.signal);
      }),
    "board.item": (input, context) =>
      policy(context, () => {
        requireInput(isRecord(input) && typeof input.ref === "string");
        return readItem(deps, { ref: input.ref }, context.signal);
      }),
    "board.folders": (input, context) =>
      policy(context, () => {
        requireInput(isRecord(input) && strings(input.folders));
        return readFolders(deps, { folders: input.folders }, context.signal);
      }),
    "board.sources.get": (_input, context) =>
      policy(context, async () => ({
        ...(await getSources(deps, ctx.storage)),
        // Devices look for the host that keeps the Board fresh (the one that runs the background refresh).
        ...(boardRefreshRunning() ? { refresh: true } : {}),
      })),
    "board.sources.set": (input, context) =>
      policy(context, () => {
        requireInput(isSources(input));
        return setSources(deps, ctx.storage, input);
      }),
    "board.status.set": (input, context) =>
      policy(context, async () => {
        requireInput(isStatus(input));
        await setStatus(deps, input);
        return ok;
      }),
    "board.assign": (input, context) =>
      policy(context, async () => {
        requireInput(isRecord(input) && typeof input.ref === "string");
        await assignToMe(deps, { ref: input.ref });
        return ok;
      }),
    "board.subscribe": (input, context) =>
      policy(context, async () => {
        requireInput(
          isRecord(input) && typeof input.ref === "string" && typeof input.on === "boolean",
        );
        await subscribeTo(deps, { ref: input.ref, on: input.on });
        return ok;
      }),
    "board.link": (input, context) =>
      policy(context, async () => {
        requireInput(isLink(input));
        await linkItem(writeWork, input, context.signal);
        return ok;
      }),
    "board.avatars": (input, context) =>
      policy(context, () => {
        requireInput(isRecord(input) && strings(input.logins));
        return readAvatars(deps, { logins: input.logins }, context.signal);
      }),
  };
  return { methods: boardMethods, handlers };
}
