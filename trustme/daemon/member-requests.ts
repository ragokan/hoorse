// What a household member's connection may ask the daemon (docs/trustme.md#what-a-member-may-ask). The maintainer's own
// connection has none of these rules. A request type without a rule here fails the typecheck, and one this build doesn't
// know is refused.
import { readlink, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { field } from "@hoorse/protocol/guards";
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
  "git.worktree.unreachable.request": "never",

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

/** Whether a call is a member's: always, never, or as far as its body allows. */
type CallRule = boolean | ((body: unknown) => boolean);

// A member picks neither the agent a session runs as nor what it may do without asking.
const newSession: CallRule = (body) =>
  field(body, "permissions") === undefined && field(body, "agent") === undefined;
const sessionChange: CallRule = (body) => field(body, "permissions") === undefined;

// A member's schedule prompts a session on a clock. Shell and code actions run on the host, a subagent is a choice of
// agent, and an event trigger runs a host server's tools.
const prompts = (action: unknown) =>
  field(action, "type") === "prompt" && field(field(action, "to"), "subagent") === undefined;
const onClock = (trigger: unknown) => {
  const type = field(trigger, "type");
  return type === "at" || type === "every" || type === "cron";
};
const newSchedule: CallRule = (body) =>
  prompts(field(body, "action")) && onClock(field(body, "trigger"));
const scheduleChange: CallRule = (body) => {
  const action = field(body, "action");
  const trigger = field(body, "trigger");
  return (action === undefined || prompts(action)) && (trigger === undefined || onClock(trigger));
};

/**
 * Every tunnel operation and plugin method (`rpc.<method>`), and whether a member may call it: what the app's screens
 * for a member need. One without a row is refused, and member-requests.test.ts fails until it has one.
 */
export const MEMBER_CALLS: Readonly<Record<string, CallRule>> = {
  "server.info": true,
  "location.get": true,
  "project.list": true,
  "command.list": true,
  "skill.list": true,
  "form.list": true,
  "permission.request.list": true,
  "fs.read": true,
  "fs.list": true,
  "fs.find": true,
  "shell.get": true,
  "shell.output": true,
  "shell.remove": true,
  "experimental.media.get": true,
  "experimental.blob.content": true,
  "experimental.usage.limits": true,
  "experimental.job.list": true,
  "experimental.job.cancel": true,

  "session.list": true,
  "session.create": newSession,
  "session.active": true,
  "session.get": true,
  "session.remove": true,
  "session.update": sessionChange,
  "session.fork": true,
  "session.switchModel": true,
  "session.prompt": true,
  "session.compact": true,
  "session.revert.stage": true,
  "session.revert.clear": true,
  "session.revert.commit": true,
  "session.context": true,
  "session.diff": true,
  "session.inbox.list": true,
  "session.inbox.cancel": true,
  "session.inbox.update": true,
  "session.generate": true,
  "session.interrupt": true,
  "session.background": true,
  "session.message.get": true,
  "session.message.list": true,
  "session.form.list": true,
  "session.form.get": true,
  "session.form.cancel": true,
  "session.form.reply": true,
  "session.view": true,
  "session.permission.list": true,
  "session.permission.get": true,
  "session.permission.reply": true,
  "experimental.session.contextUsage": true,
  "experimental.session.export": true,
  // An agent is the maintainer's choice; a host command runs the shell syntax its arguments carry.
  "session.switchAgent": false,
  "session.command": false,
  "experimental.session.skill": false,
  "experimental.session.stats": false,

  "experimental.automation.create": newSchedule,
  "experimental.automation.update": scheduleChange,
  "experimental.automation.list": true,
  "experimental.automation.get": true,
  "experimental.automation.delete": true,
  "experimental.automation.pause": true,
  "experimental.automation.resume": true,
  "experimental.automation.run": true,

  // The host's accounts, servers, saved approvals, repositories and shells.
  "integration.list": false,
  "integration.get": false,
  "integration.connect.key": false,
  "integration.connect.external": false,
  "mcp.list": false,
  "mcp.resource.catalog": false,
  "permission.saved.list": false,
  "worktree.list": false,
  "worktree.remove": false,
  "worktree.refresh": false,
  "vcs.init": false,
  "vcs.get": false,
  "vcs.base": false,
  "vcs.status": false,
  "vcs.branch.list": false,
  "vcs.diff": false,
  "config.shells": false,

  "rpc.info.get": true,
  "rpc.catalog.agent.list": true,
  "rpc.catalog.model.list": true,
  "rpc.catalog.model.default": true,
  "rpc.catalog.provider.list": true,
  "rpc.catalog.reference.list": true,
  "rpc.sessions.pending.list": true,
  "rpc.sessions.settlement": true,
  "rpc.sessions.message_index": true,
  "rpc.sessions.inspect_archive": true,
  "rpc.sessions.archive": true,
  "rpc.sessions.unarchive": true,
  "rpc.marks.snapshot": true,
  "rpc.marks.apply": true,
  "rpc.annotations.apply": true,
  "rpc.ccproxy.quota.get": true,
  "rpc.openkodo.usage.get": true,
  "rpc.projects.list": true,
  "rpc.projects.hidden.list": true,
  // The maintainer's: configuration, accounts, MCP servers, and the coding tools Trustme's chrome leaves out.
  "rpc.config.read": false,
  "rpc.config.write": false,
  "rpc.ccproxy.accounts.check": false,
  "rpc.mcp.folder.get": false,
  "rpc.mcp.folder.set": false,
  "rpc.mcp.folder.reset": false,
  "rpc.mcp.folder.reconnect": false,
  "rpc.projects.update": false,
  "rpc.projects.hide": false,
  "rpc.work.state": false,
  "rpc.work.search": false,
  "rpc.work.resolve": false,
  "rpc.board.mine": false,
  "rpc.board.project": false,
  "rpc.board.item": false,
  "rpc.board.folders": false,
  "rpc.board.sources.get": false,
  "rpc.board.sources.set": false,
  "rpc.board.status.set": false,
  "rpc.board.assign": false,
  "rpc.board.subscribe": false,
  "rpc.board.link": false,
  "rpc.board.avatars": false,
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
    allowsCall(operation, body) {
      const rule = Object.hasOwn(MEMBER_CALLS, operation) ? MEMBER_CALLS[operation] : false;
      return typeof rule === "function" ? rule(body) : rule;
    },
    uploads,
  };
}
