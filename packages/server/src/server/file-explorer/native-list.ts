import "@hoorse/protocol/arktype.config";
import path from "path";
import { homedir } from "node:os";
import { readdir, realpath } from "node:fs/promises";
import { type } from "arktype";
import type { DaemonPermission } from "@hoorse/protocol/messages";
import {
  NOT_A_DIRECTORY_CODE,
  PATH_NOT_FOUND_CODE,
} from "@hoorse/protocol/file-explorer-error-codes";
import type { OpenCodeBridge } from "../../opencode/index.js";
import { expandUserPath } from "../path-utils.js";
import { isPathInsideRoot } from "../../utils/path.js";
import { RequestedPathError, type FileExplorerDirectory } from "./service.js";

/** One native `fs.list` read of a folder's directory, admitted like the app's own tunnel calls. */
export type ListFolder = (input: {
  directory: string;
  path: string;
}) => Promise<Array<{ path: string; type: "file" | "directory" }>>;

const NativeEntry = type({ path: "string", type: "'file' | 'directory'" });
export const NativeListSchema = type({ data: [NativeEntry, "[]"] });

export function nativeFolderList(
  bridge: Pick<OpenCodeBridge, "call">,
  permissions: () => readonly DaemonPermission[],
): ListFolder {
  return async ({ directory, path: listed }) => {
    const { payload } = await bridge.call(permissions(), {
      type: "opencode.call.request",
      requestId: crypto.randomUUID(),
      method: "GET",
      path: "/api/fs/list",
      query: { "location[directory]": directory, path: listed },
    });
    // Annotated, so ArkType's precompiler can tell no Type is read.
    const failure: { code: string; message: string } | null = payload.error;
    if (failure) {
      // The policy resolves the path before OpenCode sees it, so a missing path, or one under a
      // file, is refused here. The app asks about paths it is unsure of, such as a link target.
      if (failure.code === "bad_request" && failure.message === "File does not exist")
        throw new RequestedPathError(PATH_NOT_FOUND_CODE);
      throw new Error(failure.message);
    }
    // The policy has resolved the path to something that exists, so OpenCode's "Directory not
    // found" means it is a file.
    if (payload.status === 404) throw new RequestedPathError(NOT_A_DIRECTORY_CODE);
    if (payload.status !== 200 || payload.body.encoding !== "json")
      throw new Error(`OpenCode listing failed (HTTP ${payload.status})`);
    return NativeListSchema.assert(payload.body.data).data;
  };
}

/**
 * The tree's listing of one directory. OpenCode lists names and kinds only, so `size` and `modifiedAt`
 * are always empty; the tree sorts by name.
 */
export async function listFolderDirectory(
  list: ListFolder,
  root: string,
  relativePath: string,
): Promise<FileExplorerDirectory> {
  const directory = expandUserPath(root);
  // A native read starts an OpenCode Location in its folder, with its watcher and MCP servers.
  // Earlier apps list the home folder or the disk root to inspect a link outside the folder.
  if (directory === path.resolve(homedir()) || path.dirname(directory) === directory)
    throw new Error(OUTSIDE_FOLDER_MESSAGE);
  // "./~" names a child called "~"; the policy resolves the path inside the folder either way.
  const listed = path.posix.normalize(relativePath.trim() || ".").replace(/\/+$/, "") || ".";
  const rows = [
    ...(await list({ directory, path: listed })),
    ...(await linksInside(directory, listed)),
  ];
  const entries = rows.map((row) => {
    const name = path.posix.basename(row.path.replace(/\/+$/, ""));
    return {
      name,
      path: listed === "." ? name : `${listed}/${name}`,
      kind: row.type,
      // 0.1.4 peers require this; drop when the floor passes 0.1.4.
      size: 0,
      modifiedAt: "",
    };
  });
  return { path: listed, entries };
}

/**
 * OpenCode leaves symlinks out of its listing. A link that resolves inside the folder, such as
 * `AGENTS.md -> CLAUDE.md`, stays in the tree; one that leaves the folder or dangles does not.
 * Runs after OpenCode's listing, so the policy has already confined `listed` to the folder.
 */
async function linksInside(
  directory: string,
  listed: string,
): Promise<Array<{ path: string; type: "file" | "directory" }>> {
  const folder = await realpath(directory);
  const parent = path.resolve(directory, listed);
  const links = (await readdir(parent, { withFileTypes: true })).filter((entry) =>
    entry.isSymbolicLink(),
  );
  const rows = await Promise.all(
    links.map(async (link) => {
      const target = await realpath(path.join(parent, link.name)).catch(() => null);
      if (!target || !isPathInsideRoot(folder, target)) return null;
      const kind = await Bun.file(target)
        .stat()
        .catch(() => null);
      if (!kind) return null;
      return {
        path: link.name,
        type: kind.isDirectory() ? ("directory" as const) : ("file" as const),
      };
    }),
  );
  return rows.filter((row) => row !== null);
}

export const OUTSIDE_FOLDER_MESSAGE = "Only folders inside a project can be listed";
