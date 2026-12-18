// The Board's calls: typed `board.*` plugin RPCs on the reader host's tunnel, and the one mapping every
// surface uses for a failure. Contract: packages/oc-plugin/src/board/shared.ts (docs/board.md).
import type {
  BoardAssign,
  BoardAvatarsRequest,
  BoardAvatarsResponse,
  BoardFoldersRequest,
  BoardFoldersResponse,
  BoardItemRequest,
  BoardItemResponse,
  BoardItemsRequest,
  BoardItemsResponse,
  BoardLink,
  BoardMineRequest,
  BoardMineResponse,
  BoardProjectRequest,
  BoardProjectResponse,
  BoardPullsResponse,
  BoardSourcesResponse,
  BoardSourcesSetRequest,
  BoardStatusSet,
  BoardSubscribe,
  BoardWriteResult,
  GhStatus,
} from "@hoorse/protocol/board";
import { ApiError, errorMessage, UnsupportedPluginMethodError, type HostStore } from "../../core";
import { APP_NAME } from "../../core/native/app-channel";

/** The one line an older host shows where the Board's content goes. */
export const BOARD_OUTDATED = `Update ${APP_NAME} on this host to use the Board`;

export interface BoardApi {
  mine(input: BoardMineRequest, signal?: AbortSignal): Promise<BoardMineResponse>;
  project(input: BoardProjectRequest, signal?: AbortSignal): Promise<BoardProjectResponse>;
  item(input: BoardItemRequest, signal?: AbortSignal): Promise<BoardItemResponse>;
  folders(input: BoardFoldersRequest, signal?: AbortSignal): Promise<BoardFoldersResponse>;
  sources(signal?: AbortSignal): Promise<BoardSourcesResponse>;
  saveSources(input: BoardSourcesSetRequest, signal?: AbortSignal): Promise<BoardSourcesResponse>;
  setStatus(input: BoardStatusSet, signal?: AbortSignal): Promise<BoardWriteResult>;
  assign(input: BoardAssign, signal?: AbortSignal): Promise<BoardWriteResult>;
  subscribe(input: BoardSubscribe, signal?: AbortSignal): Promise<BoardWriteResult>;
  link(input: BoardLink, signal?: AbortSignal): Promise<BoardWriteResult>;
  /** The Sessions board's link summaries (v2 hosts). */
  items(input: BoardItemsRequest, signal?: AbortSignal): Promise<BoardItemsResponse>;
  /** The pull request pipeline (v2 hosts). */
  pulls(signal?: AbortSignal): Promise<BoardPullsResponse>;
  /** Avatar images (v2 hosts). */
  avatars(input: BoardAvatarsRequest, signal?: AbortSignal): Promise<BoardAvatarsResponse>;
}

export function boardApi(host: HostStore): BoardApi {
  const rpc = <T>(method: string, input: unknown, signal?: AbortSignal) => host.api.rpc<T>(method, input, undefined, signal);
  return {
    mine: (input, signal) => rpc("board.mine", input, signal),
    project: (input, signal) => rpc("board.project", input, signal),
    item: (input, signal) => rpc("board.item", input, signal),
    folders: (input, signal) => rpc("board.folders", input, signal),
    sources: (signal) => rpc("board.sources.get", {}, signal),
    saveSources: (input, signal) => rpc("board.sources.set", input, signal),
    setStatus: (input, signal) => rpc("board.status.set", input, signal),
    assign: (input, signal) => rpc("board.assign", input, signal),
    subscribe: (input, signal) => rpc("board.subscribe", input, signal),
    link: (input, signal) => rpc("board.link", input, signal),
    items: (input, signal) => rpc("board.items", input, signal),
    pulls: (signal) => rpc("board.pulls", {}, signal),
    avatars: (input, signal) => rpc("board.avatars", input, signal),
  };
}

/**
 * A failed `board.*` call as the Board shows it. `outdated`: the plugin doesn't know the method, or the daemon's
 * allowlist doesn't hold it (an older host either way). `refused`: the plugin's `board.policy` refusal and its `code`
 * (`scope`, `forbidden`, `not_found`, `failed`, `stale_rev`, `cancelled` or a work-area code).
 */
export type BoardFailure =
  | { kind: "outdated" }
  | { kind: "refused"; code: string; message: string }
  | { kind: "error"; message: string };

export function boardFailure(error: unknown): BoardFailure {
  if (error instanceof UnsupportedPluginMethodError) return { kind: "outdated" };
  if (error instanceof ApiError) {
    // Only board.* calls come here, so the daemon's allowlist refusal means it predates the Board.
    if (error.code === "not_allowed") return { kind: "outdated" };
    const body = error.data as { type?: unknown; code?: unknown; data?: { code?: unknown } } | undefined;
    const code = body?.data?.code ?? body?.code;
    if (typeof code === "string") return { kind: "refused", code, message: errorMessage(error) };
  }
  return { kind: "error", message: errorMessage(error) };
}

/** What the Board says when gh can't read on the reader host; null when gh is ready. */
export function boardGhNote(gh: GhStatus, hostName: string): string | null {
  if (gh === "missing") return `gh isn't installed on ${hostName}`;
  if (gh === "signed-out") return `gh isn't signed in on ${hostName}. Run gh auth login there`;
  return null;
}