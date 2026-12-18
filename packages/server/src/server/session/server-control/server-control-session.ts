import "@hoorse/protocol/arktype.config";
import { isAbsolute, join, relative, resolve, sep } from "path";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import {
  type SessionOutboundMessage,
  type DirectorySuggestionsRequest,
} from "@hoorse/protocol/messages";
import { normalizeClientRestartRpcReason } from "../../lifecycle-reasons.js";
import { isPathInsideRoot } from "../../../utils/path.js";
import { expandUserPath } from "../../path-utils.js";
import {
  searchDirectoryEntries,
  type DirectorySuggestionEntry,
} from "../../../utils/directory-suggestions.js";
import type { Logger } from "../../logger.js";
import { NativeListSchema } from "../../file-explorer/native-list.js";
import type { DaemonPermission } from "@hoorse/protocol/messages";
import type { OpenCodeBridge } from "../../../opencode/index.js";
import { getErrorMessage } from "@hoorse/protocol/error-utils";
export interface SessionLifecycleIntent {
  type: "restart";
  clientId: string;
  requestId: string;
  reason: string;
}

export interface ServerControlSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

/** One native `fs.find` read, admitted like the app's own tunnel calls. */
export type FindInFolder = (input: {
  directory: string;
  query: string;
  type?: "file" | "directory";
  limit: number;
}) => Promise<Array<{ path: string; type: "file" | "directory" }>>;

export interface ServerControlSessionOptions {
  host: ServerControlSessionHost;
  clientId: string;
  onLifecycleIntent: ((intent: SessionLifecycleIntent) => void) | null;
  sessionLogger: Logger;
  findInFolder?: FindInFolder;
}

export class ServerControlSession {
  private readonly host: ServerControlSessionHost;
  private readonly clientId: string;
  private readonly onLifecycleIntent: ((intent: SessionLifecycleIntent) => void) | null;
  private readonly sessionLogger: Logger;
  private readonly findInFolder: FindInFolder | undefined;

  constructor(options: ServerControlSessionOptions) {
    this.host = options.host;
    this.clientId = options.clientId;
    this.onLifecycleIntent = options.onLifecycleIntent;
    this.sessionLogger = options.sessionLogger;
    this.findInFolder = options.findInFolder;
  }

  async handleRestartServerRequest(requestId: string, reason?: string): Promise<void> {
    const lifecycleReason = normalizeClientRestartRpcReason(reason);
    const payload: { status: string } & Record<string, unknown> = {
      status: "restart_requested",
      clientId: this.clientId,
    };
    if (reason && reason.trim().length > 0) {
      payload.reason = reason;
    }
    payload.requestId = requestId;

    this.sessionLogger.debug(
      { reason: lifecycleReason, requestId, phase: "accepted" },
      "Restart requested via websocket",
    );
    this.host.emit({
      type: "status",
      payload,
    });

    this.emitLifecycleIntent({
      type: "restart",
      clientId: this.clientId,
      requestId,
      reason: lifecycleReason,
    });
  }

  private emitLifecycleIntent(intent: SessionLifecycleIntent): void {
    if (!this.onLifecycleIntent) {
      this.sessionLogger.warn(
        { requestId: intent.requestId, type: intent.type },
        "Lifecycle intent has no handler",
      );
      return;
    }
    try {
      this.onLifecycleIntent(intent);
    } catch (error) {
      this.sessionLogger.error({ err: error, intent }, "Lifecycle intent handler failed");
    }
  }

  async handleDirectorySuggestionsRequest(msg: DirectorySuggestionsRequest): Promise<void> {
    const { requestId } = msg;
    try {
      const folder = msg.cwd?.trim();
      // The Files filter and file links search a session folder for files. Add project and the
      // folder pickers ask for directories only, under any folder the user types.
      const entries =
        folder && msg.includeFiles
          ? await this.searchFolder(msg, expandUserPath(folder))
          : await this.searchDirectories(msg, folder ? expandUserPath(folder) : undefined);
      this.host.emit({
        type: "directory_suggestions_response",
        payload: {
          directories: entries.filter((entry) => entry.kind === "directory").map((e) => e.path),
          entries,
          error: null,
          requestId,
        },
      });
    } catch (error) {
      this.host.emit({
        type: "directory_suggestions_response",
        payload: {
          directories: [],
          entries: [],
          error: getErrorMessage(error),
          requestId,
        },
      });
    }
  }

  // Add project browses the home folder, or the folder an absolute path names (it sends that as
  // `cwd` and the last name as the query). A native read there would start an OpenCode Location
  // in an arbitrary folder, so the daemon walks it. Reading these folders during discovery can
  // block on macOS consent; access stays opt-in through an explicitly typed path.
  private async searchDirectories(
    msg: DirectorySuggestionsRequest,
    parent: string | undefined,
  ): Promise<DirectorySuggestionEntry[]> {
    const homeRoot = process.env.HOME ?? homedir();
    const entries = await searchDirectoryEntries({
      root: parent ?? homeRoot,
      // A typed folder with nothing after its slash lists that folder's children.
      query: parent && !msg.query.trim() ? "." : msg.query,
      rootAliases: parent ? [] : ["~"],
      // A typed absolute path arrives as its parent folder plus the last segment: complete
      // that segment among the parent's children instead of walking the parent's subtree.
      listRootChildren: parent && !/[\\/]/.test(msg.query) ? true : undefined,
      confidentResultScanThreshold: 5_000,
      timeoutMs: 2_000,
      excludedDiscoveryPaths: ["Library", "Desktop", "Documents", "Downloads"].map((name) =>
        join(homeRoot, name),
      ),
      includeFiles: msg.includeFiles,
      includeDirectories: msg.includeDirectories,
      limit: msg.limit,
    });
    // Under a typed folder the app joins each row to that folder, so rows are relative to it.
    if (!parent) return entries;
    // The walk names rows under the folder's real path.
    const root = await realpath(parent).catch(() => parent);
    return entries.map((entry) => ({ path: relative(root, entry.path), kind: entry.kind }));
  }

  // A session folder's search is OpenCode's: `fs.find` respects .gitignore and ranks fuzzily.
  // File links ask for "suffix" matches, whole trailing path segments, so they filter the rows.
  private async searchFolder(
    msg: DirectorySuggestionsRequest,
    directory: string,
  ): Promise<DirectorySuggestionEntry[]> {
    if (!this.findInFolder) throw new Error("OpenCode is unavailable");
    const files = msg.includeFiles ?? false;
    const directories = msg.includeDirectories ?? true;
    const typed = msg.query.trim();
    const query = (isAbsolute(typed) ? relative(directory, typed) : typed).replace(/^\.\/+/, "");
    if ((!files && !directories) || !query) return [];
    const limit = Math.max(1, Math.min(100, msg.limit ?? 30));
    const suffix = msg.matchMode === "suffix";
    // A path the link names exactly opens even when Git ignores it; native search skips those.
    const exact = suffix ? await exactEntry(directory, query) : null;
    if (exact && (exact.kind === "file" ? files : directories)) return [exact];
    const rows = await this.findInFolder({
      directory,
      query,
      type: findType(files, directories),
      limit: suffix ? 100 : limit,
    });
    const wanted = suffix ? query.toLowerCase().split("/").filter(Boolean) : null;
    return rows
      .map((row): DirectorySuggestionEntry => ({
        path: row.path.replace(/\/+$/, ""),
        kind: row.type,
      }))
      .filter(({ path }) => path && path !== "." && (!wanted || endsWith(path, wanted)))
      .slice(0, limit);
  }
}

function endsWith(path: string, wanted: string[]): boolean {
  const segments = path.toLowerCase().split("/");
  const offset = segments.length - wanted.length;
  return offset >= 0 && wanted.every((segment, index) => segments[offset + index] === segment);
}

async function exactEntry(
  directory: string,
  query: string,
): Promise<DirectorySuggestionEntry | null> {
  try {
    const root = await realpath(directory);
    const named = resolve(root, query);
    const target = await realpath(named);
    if (!isPathInsideRoot(root, named) || !isPathInsideRoot(root, target)) return null;
    const kind = entryKind(await Bun.file(target).stat());
    const path = relative(root, named).split(sep).join("/");
    return kind && path ? { path, kind } : null;
  } catch {
    return null;
  }
}

function entryKind(info: { isFile(): boolean; isDirectory(): boolean }) {
  if (info.isFile()) return "file";
  return info.isDirectory() ? "directory" : null;
}

function findType(files: boolean, directories: boolean): "file" | "directory" | undefined {
  if (files === directories) return undefined;
  return files ? "file" : "directory";
}

/** `fs.find` through the bridge, admitted exactly as the app's own tunnel call would be. */
export function nativeFolderFind(
  bridge: Pick<OpenCodeBridge, "call">,
  permissions: () => readonly DaemonPermission[],
): FindInFolder {
  return async ({ directory, query, type, limit }) => {
    const search: Record<string, string> = {
      "location[directory]": directory,
      query,
      limit: String(limit),
    };
    if (type) search.type = type;
    const { payload } = await bridge.call(permissions(), {
      type: "opencode.call.request",
      requestId: crypto.randomUUID(),
      method: "GET",
      path: "/api/fs/find",
      query: search,
    });
    // Annotated, so ArkType's precompiler can tell no Type is read.
    const failure: { message: string } | null = payload.error;
    if (failure) throw new Error(failure.message);
    if (payload.status !== 200 || payload.body.encoding !== "json")
      throw new Error(`OpenCode search failed (HTTP ${payload.status})`);
    return NativeListSchema.assert(payload.body.data).data;
  };
}
