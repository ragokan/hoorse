// What a household member's connection may ask the daemon (docs/trustme.md#what-a-member-may-ask). The maintainer's own
// connection has none of these rules. A request type without a rule here fails the typecheck, and one this build doesn't
// know is refused.
import { readlink, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { SessionInboundMessage } from "@hoorse/protocol/messages";
import { isScopeFolder, type MemberRules } from "../../packages/server/src/opencode/scope";
import { resolvePathFromBase } from "../../packages/server/src/server/path-utils";

/** `folder`: only with one of the member's agent folders itself as `cwd`, and a `path` that never leaves it. */
type Rule = "always" | "folder" | "never";

export const MEMBER_REQUESTS: Readonly<Record<SessionInboundMessage["type"], Rule>> = {
  // The OpenCode bridge holds these to the folders itself.
  "opencode.call.request": "always",
  "opencode.call.cancel.request": "always",
  "opencode.events.subscribe.request": "always",

  "subscription.release.request": "always",
  client_heartbeat: "always",
  ping: "always",
  register_push_token: "always",
  "push.unregister.request": "always",
  "daemon.get_status.request": "always",
  // Writes only into a new folder under the daemon's uploads.
  "file.upload.request": "always",

  file_explorer_request: "folder",
  "fs.file.subscribe.request": "folder",
  "fs.entry.delete.request": "folder",
  file_download_token_request: "folder",
  directory_suggestions_request: "folder",

  // The app's Files creates nothing.
  "fs.entry.create.request": "never",

  // Git, in an agent folder too: a repository's configuration can name programs the host runs.
  "git.branch.checkout.request": "never",
  "git.branches.request": "never",
  "git.commit.request": "never",
  "git.commitDiff.request": "never",
  "git.commits.request": "never",
  "git.diff.request": "never",
  "git.discard.request": "never",
  "git.repos.request": "never",
  "git.stage.request": "never",
  "git.stash.request": "never",
  "git.status.request": "never",
  "git.sync.request": "never",
  "git.unstage.request": "never",

  // The daemon and the machine are the maintainer's.
  "daemon.clients.subscribe.request": "never",
  "daemon.config.reload.request": "never",
  "daemon.logs.clear.request": "never",
  "daemon.logs.delete.request": "never",
  "daemon.logs.list.request": "never",
  get_daemon_config_request: "never",
  restart_server_request: "never",
  "machine.icon.request": "never",
  "machine.list.request": "never",
  "machine.remote.snapshot.request": "never",
  "machine.snapshot.request": "never",
  "usage.opendesign.get.request": "never",
};

/**
 * Whether `path`, followed from `folder` a name at a time as the file system would, stays in it at every step, links
 * included. It answers the same whether or not anything is where a link points, so it says nothing about the host.
 */
async function staysInFolder(folder: string, path: string): Promise<boolean> {
  const root = await realpath(folder).catch(() => folder);
  // As the daemon's file service reads a path (path-utils) and as OpenCode's file routes do: each reading must stay.
  for (const named of new Set([resolvePathFromBase(folder, path), resolve(folder, path)]))
    if (!(await walksInside(folder, root, named))) return false;
  return true;
}

async function walksInside(folder: string, root: string, named: string): Promise<boolean> {
  // An absolute path, or a link's absolute target, has to begin in the folder.
  const below = (target: string) => {
    for (const start of [root, folder.replace(/(?<=.)\/+$/, "")])
      if (target === start || target.startsWith(`${start}/`))
        return target.slice(start.length).split("/");
    return null;
  };
  const rest = below(named);
  if (!rest) return false;
  const walked: string[] = [];
  let links = 0;
  while (rest.length > 0) {
    const name = rest.shift() ?? "";
    if (name === "" || name === ".") continue;
    if (name === "..") {
      if (walked.pop() === undefined) return false;
      continue;
    }
    const target = await readlink(join(root, ...walked, name)).catch(() => null);
    if (target === null) walked.push(name);
    else if (++links > 40) return false;
    else if (!isAbsolute(target)) rest.unshift(...target.split("/"));
    else {
      const from = below(target);
      if (!from) return false;
      walked.length = 0;
      rest.unshift(...from);
    }
  }
  return true;
}

/** A member's rules over the agent folders they see now, so a sharing change applies to the next request. */
export function memberRules(folders: () => ReadonlySet<string>, uploads: string): MemberRules {
  const opens = async (folder: string, path?: string) =>
    (await isScopeFolder(folder, folders())) &&
    (path === undefined || (await staysInFolder(folder, path)));
  return {
    allowsRequest(message) {
      const rule = MEMBER_REQUESTS[message.type];
      if (rule !== "folder") return rule === "always";
      const cwd = "cwd" in message ? message.cwd : undefined;
      const path = "path" in message ? message.path : undefined;
      return typeof cwd === "string"
        ? opens(cwd, typeof path === "string" ? path : undefined)
        : false;
    },
    opens,
    uploads,
  };
}
