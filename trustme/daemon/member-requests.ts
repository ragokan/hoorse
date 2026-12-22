// What a household member's connection may ask the daemon (docs/trustme.md#what-a-member-may-ask). The maintainer's own
// connection has none of these rules. A request type without a rule here fails the typecheck, and one this build doesn't
// know is refused.
import type { SessionInboundMessage } from "@hoorse/protocol/messages";
import { isScopeFolder, type MemberRules } from "../../packages/server/src/opencode/scope";

/** `folder`: only when the request's `cwd` is one of the member's agent folders itself. */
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

/** A member's rules over the agent folders they see now, so a sharing change applies to the next request. */
export function memberRules(folders: () => ReadonlySet<string>, uploads: string): MemberRules {
  return {
    allowsRequest(message) {
      const rule = MEMBER_REQUESTS[message.type];
      if (rule !== "folder") return rule === "always";
      const cwd = "cwd" in message ? message.cwd : undefined;
      return typeof cwd === "string" ? isScopeFolder(cwd, folders()) : false;
    },
    uploads,
  };
}
