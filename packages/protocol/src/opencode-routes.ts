// The HTTP operations of the tested OpenCode release that the daemon forwards. `bridge.e2e.test.ts`
// checks that the running binary serves every one, and that no other operation it serves gets
// through. Everything not listed fails closed.

import type { DaemonPermission } from "./messages.js";
export type OpenCodePermission = DaemonPermission;

// host: no folder. location: `location[directory]` required, validated without changing its spelling.
// session: OpenCode resolves the folder from the session; `global` forms need a location.
// file: a location plus a path confined to it, outside OpenCode's and Hoorse's private files.
type OpenCodeRouteScope = "host" | "location" | "session" | "file";
type OpenCodeBodyRule =
  | "sessionCreate"
  | "sessionUpdate"
  | "sessionPrompt"
  | "worktreeRemove"
  | "projectUpdate";

export interface OpenCodeAllowedRoute {
  method: string;
  path: string;
  operation: string;
  permissions: readonly OpenCodePermission[];
  scope: OpenCodeRouteScope;
  // Query keys the app may send besides `location[directory]`.
  query: readonly string[];
  body?: OpenCodeBodyRule;
  bytes?: boolean;
  // Native `data` rows; private patches are withheld.
  diffs?: boolean;
  // Wait for the first native batch (true) or a specific plugin ID before sending the call.
  plugins?: true | string;
  timeoutMs?: number;
  // Admits input that starts a turn. Since OpenCode 2.4.4 input no longer restores an archived
  // session, so the daemon refuses it for one (`refuseArchived` in the server's bridge).
  admitsInput?: true;
}

const sr = ["session.read"] as const;
const sw = ["session.write"] as const;
const sm = ["session.manage"] as const;
const dr = ["daemon.read"] as const;
const dm = ["daemon.manage"] as const;
const fr = ["files.read"] as const;
const fw = ["files.write"] as const;
// Removing a worktree deletes its folder.
const worktreeRemove = ["session.manage", "files.write"] as const;

function allow(
  method: string,
  path: string,
  operation: string,
  permissions: readonly OpenCodePermission[],
  scope: OpenCodeRouteScope,
  extra: Partial<
    Pick<
      OpenCodeAllowedRoute,
      "query" | "body" | "bytes" | "diffs" | "plugins" | "timeoutMs" | "admitsInput"
    >
  > = {},
): OpenCodeAllowedRoute {
  return { method, path, operation, permissions, scope, query: [], ...extra };
}

export const openCodeRoutes: readonly OpenCodeAllowedRoute[] = [
  allow("GET", "/api/info", "server.info", dr, "host"),
  allow("GET", "/api/location", "location.get", sr, "location"),

  allow("GET", "/api/session", "session.list", sr, "host", {
    query: [
      "limit",
      "order",
      "search",
      "parentID",
      "archived",
      "directory",
      "project",
      "subpath",
      "cursor",
    ],
  }),
  allow("POST", "/api/session", "session.create", sw, "host", { body: "sessionCreate" }),
  allow("GET", "/api/experimental/session/stats", "experimental.session.stats", sr, "host", {
    query: ["from", "to", "project", "timezone", "tools"],
  }),
  allow(
    "GET",
    "/api/experimental/session/{sessionID}/export",
    "experimental.session.export",
    sr,
    "session",
    { query: ["sanitize"] },
  ),
  // The unfiltered job list exposes other sessions' raw commands across the host.
  allow("GET", "/api/experimental/job", "experimental.job.list", sr, "host", {
    query: ["sessionID", "kind", "status", "descendants"],
  }),
  allow("POST", "/api/experimental/job/{id}/cancel", "experimental.job.cancel", sw, "host"),
  allow("GET", "/api/session/active", "session.active", sr, "host"),
  allow("GET", "/api/session/{sessionID}", "session.get", sr, "session"),
  allow("DELETE", "/api/session/{sessionID}", "session.remove", sm, "session", {
    timeoutMs: 180_000,
  }),
  allow("PATCH", "/api/session/{sessionID}", "session.update", sw, "session", {
    body: "sessionUpdate",
  }),
  allow("POST", "/api/session/{sessionID}/fork", "session.fork", sw, "session"),
  allow("POST", "/api/session/{sessionID}/agent", "session.switchAgent", sw, "session"),
  allow("POST", "/api/session/{sessionID}/model", "session.switchModel", sw, "session"),
  allow("POST", "/api/session/{sessionID}/prompt", "session.prompt", sw, "session", {
    body: "sessionPrompt",
    admitsInput: true,
  }),
  allow("POST", "/api/session/{sessionID}/command", "session.command", sw, "session", {
    admitsInput: true,
  }),
  allow(
    "POST",
    "/api/experimental/session/{sessionID}/skill",
    "experimental.session.skill",
    sw,
    "session",
    { admitsInput: true },
  ),
  allow("POST", "/api/session/{sessionID}/compact", "session.compact", sw, "session", {
    admitsInput: true,
  }),
  allow("POST", "/api/session/{sessionID}/revert/stage", "session.revert.stage", sw, "session"),
  allow("DELETE", "/api/session/{sessionID}/revert", "session.revert.clear", sw, "session"),
  allow("POST", "/api/session/{sessionID}/revert/commit", "session.revert.commit", sw, "session"),
  allow("GET", "/api/session/{sessionID}/context", "session.context", sr, "session"),
  // OpenCode 2.6.0 and later: the window, the prompt it measured and where it compacts (the composer's meter).
  // `includeText` would add verbatim prompt text, so it is not forwarded.
  allow(
    "GET",
    "/api/experimental/session/{sessionID}/context/usage",
    "experimental.session.contextUsage",
    sr,
    "session",
    { query: ["topItems"] },
  ),
  allow("GET", "/api/session/{sessionID}/diff", "session.diff", sr, "session", {
    query: ["from", "to", "context"],
    diffs: true,
  }),
  allow("GET", "/api/session/{sessionID}/inbox", "session.inbox.list", sr, "session"),
  allow(
    "DELETE",
    "/api/session/{sessionID}/inbox/{inboxID}",
    "session.inbox.cancel",
    sw,
    "session",
  ),
  allow("PATCH", "/api/session/{sessionID}/inbox/{inboxID}", "session.inbox.update", sw, "session"),
  allow("POST", "/api/session/{sessionID}/generate", "session.generate", sw, "session", {
    timeoutMs: 10 * 60_000,
  }),
  allow("POST", "/api/session/{sessionID}/interrupt", "session.interrupt", sw, "session", {
    query: ["resume"],
  }),
  allow("POST", "/api/session/{sessionID}/background", "session.background", sw, "session"),
  allow(
    "GET",
    "/api/session/{sessionID}/message/{messageID}",
    "session.message.get",
    sr,
    "session",
  ),
  allow("GET", "/api/session/{sessionID}/form", "session.form.list", sr, "session"),
  allow("GET", "/api/session/{sessionID}/form/{formID}", "session.form.get", sr, "session"),
  allow("DELETE", "/api/session/{sessionID}/form/{formID}", "session.form.cancel", sw, "session", {
    query: ["message"],
  }),
  allow(
    "POST",
    "/api/session/{sessionID}/form/{formID}/reply",
    "session.form.reply",
    sw,
    "session",
  ),
  allow("POST", "/api/session/{sessionID}/view", "session.view", sw, "session"),
  allow("GET", "/api/session/{sessionID}/message", "session.message.list", sr, "session", {
    query: ["limit", "order", "cursor", "type"],
  }),

  allow("GET", "/api/integration", "integration.list", dr, "location", { plugins: true }),
  allow("GET", "/api/integration/{integrationID}", "integration.get", dr, "location"),
  allow(
    "POST",
    "/api/integration/{integrationID}/connect/key",
    "integration.connect.key",
    dm,
    "location",
  ),
  allow(
    "POST",
    "/api/integration/{integrationID}/connect/external",
    "integration.connect.external",
    dm,
    "location",
  ),

  allow("GET", "/api/mcp", "mcp.list", dr, "location"),
  allow("GET", "/api/mcp/resource", "mcp.resource.catalog", dr, "location"),

  allow("GET", "/api/project", "project.list", sr, "host", { query: ["archived"] }),
  // A name and an icon only: `commands.start` runs when a worktree is made and `canonical` moves the project.
  allow("PATCH", "/api/project/{projectID}", "project.update", sm, "host", {
    body: "projectUpdate",
  }),
  allow("GET", "/api/form", "form.list", sr, "location"),
  allow("GET", "/api/permission/request", "permission.request.list", sr, "location"),
  allow("GET", "/api/permission/saved", "permission.saved.list", sr, "host", {
    query: ["projectID"],
  }),
  allow("GET", "/api/session/{sessionID}/permission", "session.permission.list", sr, "session"),
  allow(
    "GET",
    "/api/session/{sessionID}/permission/{requestID}",
    "session.permission.get",
    sr,
    "session",
  ),
  allow(
    "POST",
    "/api/session/{sessionID}/permission/{requestID}/reply",
    "session.permission.reply",
    sw,
    "session",
  ),

  allow("GET", "/api/fs/read/*", "fs.read", fr, "file", { bytes: true }),
  allow("GET", "/api/fs/list", "fs.list", fr, "file", { query: ["path"] }),
  allow("GET", "/api/fs/find", "fs.find", fr, "location", { query: ["query", "type", "limit"] }),
  allow("GET", "/api/command", "command.list", dr, "location"),
  allow("GET", "/api/skill", "skill.list", dr, "location"),
  // Allowed per method by the opencode-improved registry; see policy.ts.
  allow("POST", "/api/rpc/{rpcID}/{method}", "rpc.call", [], "host"),

  allow("GET", "/api/experimental/media/{hash}", "experimental.media.get", sr, "host", {
    bytes: true,
  }),
  // OpenCode 2.4.4 moved a blob's bytes to /content; the bare path now answers its info.
  allow("GET", "/api/experimental/blob/{blobID}/content", "experimental.blob.content", sr, "host", {
    bytes: true,
  }),
  // A code action's tools are authorized against its creating session's Agent and permissions.
  allow(
    "POST",
    "/api/experimental/automation",
    "experimental.automation.create",
    ["automation.manage", "session.write"],
    "host",
  ),
  allow("GET", "/api/experimental/automation", "experimental.automation.list", sr, "host", {
    query: ["sessionID", "directory"],
  }),
  allow(
    "GET",
    "/api/experimental/automation/{automationID}",
    "experimental.automation.get",
    sr,
    "host",
  ),
  // An edit can replace a code or shell action, so it needs what create needs. The body passes as the app
  // sent it: OpenCode checks the fields, and an MCP event watch only updates from a tool call.
  allow(
    "PATCH",
    "/api/experimental/automation/{automationID}",
    "experimental.automation.update",
    ["automation.manage", "session.write"],
    "host",
  ),
  allow(
    "DELETE",
    "/api/experimental/automation/{automationID}",
    "experimental.automation.delete",
    ["automation.manage"],
    "host",
  ),
  allow(
    "POST",
    "/api/experimental/automation/{automationID}/pause",
    "experimental.automation.pause",
    ["automation.manage"],
    "host",
  ),
  allow(
    "POST",
    "/api/experimental/automation/{automationID}/resume",
    "experimental.automation.resume",
    ["automation.manage"],
    "host",
  ),
  // Runs the automation now (OpenCode's `automation.run`); it fires like a due trigger.
  allow(
    "POST",
    "/api/experimental/automation/{automationID}/run",
    "experimental.automation.run",
    ["automation.manage"],
    "host",
  ),

  allow("GET", "/api/shell/{id}", "shell.get", sr, "location"),
  allow("DELETE", "/api/shell/{id}", "shell.remove", sw, "location"),
  allow("GET", "/api/shell/{id}/output", "shell.output", sr, "location", {
    query: ["cursor", "limit"],
  }),

  allow("GET", "/api/worktree", "worktree.list", sr, "host", { query: ["projectID"] }),
  // Agents create worktrees through OpenCode itself; the tunnel forwards no worktree.create.
  allow("DELETE", "/api/worktree", "worktree.remove", worktreeRemove, "host", {
    body: "worktreeRemove",
    timeoutMs: 180_000,
  }),
  allow("POST", "/api/worktree/refresh", "worktree.refresh", sm, "host"),
  allow("POST", "/api/vcs/init", "vcs.init", fw, "location", {
    query: ["provider"],
    plugins: true,
  }),
  allow("GET", "/api/vcs", "vcs.get", fr, "location"),
  allow("GET", "/api/vcs/base", "vcs.base", fr, "location"),
  allow("GET", "/api/vcs/status", "vcs.status", fr, "location"),
  allow("GET", "/api/vcs/branch", "vcs.branch.list", fr, "location", {
    query: ["search", "limit"],
  }),
  allow("GET", "/api/vcs/diff", "vcs.diff", fr, "location", {
    query: ["mode", "base", "context", "untracked"],
    diffs: true,
  }),

  allow("GET", "/api/experimental/usage/limits", "experimental.usage.limits", dr, "location", {
    plugins: true,
  }),
  allow("GET", "/api/config/shell", "config.shells", dr, "host"),
];
