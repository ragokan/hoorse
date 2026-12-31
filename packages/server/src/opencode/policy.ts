import "@hoorse/protocol/arktype.config";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { type } from "arktype";
import { withinRoot } from "hoorse-oc-plugin/path";
import {
  OPENCODE_FOLDER_MISSING_MESSAGE,
  type OpenCodeCallRequest,
} from "@hoorse/protocol/opencode";
import { OpenCodeFault } from "./connection.js";
import { prepareControlFolder } from "./control-folder.js";
import type { MemberRules } from "./scope.js";
import { openCodeRpcMethods, type OpenCodeRpcMethod } from "@hoorse/protocol/opencode-rpc-methods";
import {
  openCodeRoutes,
  type OpenCodeAllowedRoute,
  type OpenCodePermission,
} from "@hoorse/protocol/opencode-routes";

import { field, isNonNullObject } from "@hoorse/protocol/guards";
import { errorCode } from "../utils/errno.js";
export type { OpenCodeRpcMethod } from "@hoorse/protocol/opencode-rpc-methods";

export interface PreparedCall {
  route: OpenCodeAllowedRoute;
  // Path plus query, ready for the native origin.
  target: string;
  body: string | undefined;
  headers: Headers;
  // Decoded path parameters, in template order.
  params: readonly string[];
  // The checked `location[directory]`, when the call has one.
  folder: string | undefined;
}

export interface CallPolicy {
  rpcMethods: Readonly<Record<string, OpenCodeRpcMethod>>;
  controlFolder: string;
  protectedPaths: readonly string[];
  /** Set for a household member's connection (scope.ts). */
  member?: MemberRules;
}

const LOCATION = "location[directory]";
export const RPC_ID = "opencode-improved";

export function isReadOnlyRpcCall(call: PreparedCall): boolean {
  const [id, name] = call.params;
  if (
    call.route.method !== "POST" ||
    call.params.length !== 2 ||
    id !== RPC_ID ||
    !name ||
    call.route.operation !== `rpc.${name}`
  )
    return false;
  const canonical: Readonly<Record<string, OpenCodeRpcMethod>> = openCodeRpcMethods;
  const method = Object.hasOwn(canonical, name) ? canonical[name] : undefined;
  // Policy overrides cannot turn a known writer or custom method into a safe read.
  return (
    method !== undefined &&
    [method.permissions, call.route.permissions].every(
      (permissions) =>
        permissions.length > 0 && permissions.every((permission) => permission.endsWith(".read")),
    )
  );
}
// Account authority belongs to cc-proxy for Claude; plugin-managed integrations sign in through the plugin.
const MANAGED_INTEGRATION = /^(claude-agent|opencode-improved.*)$/;

const templates = openCodeRoutes.map((route) => ({
  route,
  segments: route.path.split("/"),
  params: (route.path.match(/\{[^}]+\}|\*$/g) ?? []).length,
}));

const SessionPermission = type({
  "+": "reject",
  action: "string",
  resource: "string",
  effect: "'allow' | 'deny' | 'ask'",
});
const SessionPermissionsSchema = SessionPermission.array();
const SessionCreateSchema = type({
  "+": "reject",
  "id?": "string > 0",
  "title?": "string",
  "agent?": "string",
  "model?": "unknown",
  "permissions?": SessionPermissionsSchema,
  location: { "+": "reject", directory: "string" },
});
const SessionUpdateSchema = type({ "+": "reject", title: "string" })
  .or({ "+": "reject", archived: "false" })
  .or({ "+": "reject", permissions: SessionPermissionsSchema });
const WorktreeRemoveSchema = type({
  "+": "reject",
  projectID: "string > 0",
  directory: /^\//,
  force: "boolean",
});
// A client id lets a retry after an uncertain response reconcile instead of duplicating.
const SessionPromptSchema = type({ id: "string > 0" });
const RpcBodySchema = type({ "+": "reject", "input?": "unknown" }).narrow(
  (body, ctx) => !Array.isArray(body) || ctx.mustBe("an object"),
);

export class OpenCodePolicyFault extends OpenCodeFault {
  constructor(
    code: "bad_request" | "permission_denied" | "not_allowed" | "invalid_diff",
    readonly reason: string,
    message: string,
  ) {
    super(code, message);
  }
}

function permissionDenied(reason: string): never {
  throw new OpenCodePolicyFault(
    "permission_denied",
    reason,
    "OpenCode operation is not authorized",
  );
}
function badRequest(reason: string, message: string): never {
  throw new OpenCodePolicyFault("bad_request", reason, message);
}
function notAllowed(reason: string, message = "Native operation is not allowlisted"): never {
  throw new OpenCodePolicyFault("not_allowed", reason, message);
}

export function requirePermissions(
  held: readonly OpenCodePermission[],
  needed: readonly OpenCodePermission[],
) {
  if (!needed.every((permission) => held.includes(permission)))
    permissionDenied("missing_permission");
}

// OpenCode keys a Location by its exact directory string, so a folder is checked and then
// forwarded as given: canonicalizing would boot a second Location for a symlinked folder.
export async function checkFolder(directory: string): Promise<string> {
  const normalized = directory.length > 1 ? directory.replace(/\/+$/, "") : directory;
  if (!isAbsolute(directory) || normalize(directory) !== directory || normalized !== directory)
    badRequest("folder_not_normalized", "Folders must be absolute, normalized paths");
  let info;
  try {
    info = await Bun.file(directory).stat();
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR")
      badRequest("folder_missing", OPENCODE_FOLDER_MISSING_MESSAGE);
    badRequest("folder_unreadable", "Folder cannot be read");
  }
  if (!info.isDirectory()) badRequest("folder_missing", OPENCODE_FOLDER_MISSING_MESSAGE);
  return directory;
}

// The raw path is never normalized by a URL parser into something else (dot segments, %2e).
function checkPath(path: string) {
  const invalid =
    !path.startsWith("/api/") ||
    /[?#\\]/.test(path) ||
    Array.from(path).some((character) => character.charCodeAt(0) <= 32) ||
    new URL(path, "http://localhost").pathname !== path;
  if (invalid) notAllowed("path_not_allowlisted", "Native path is not allowlisted");
}

// A parameter is decoded once: well-known integration IDs are URLs the client encodes.
function decodeParam(raw: string, wildcard: boolean): string {
  let value: string;
  try {
    value = decodeURIComponent(raw);
  } catch {
    notAllowed("invalid_path_encoding", "Invalid path encoding");
  }
  const invalid =
    value === "" ||
    value === "." ||
    value === ".." ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32) ||
    (wildcard && /[/\\]/.test(value));
  if (invalid) notAllowed("invalid_path_parameter", "Invalid path parameter");
  return value;
}

interface Matched {
  route: OpenCodeAllowedRoute;
  params: string[];
  // Static segments as the template has them, parameters re-encoded.
  path: string;
}
// Static segments must match literally (never decoded); the fewest parameters win.
function matchRoute(method: string, path: string): Matched | undefined {
  const raw = path.split("/");
  let best: (Matched & { count: number }) | undefined;
  for (const template of templates) {
    if (template.route.method !== method) continue;
    const wildcard = template.segments.at(-1) === "*";
    const fixed = wildcard ? template.segments.length - 1 : template.segments.length;
    if (wildcard ? raw.length <= fixed : raw.length !== fixed) continue;
    const params: string[] = [];
    const rebuilt: string[] = [];
    let matched = true;
    for (let index = 0; index < fixed && matched; index++) {
      const segment = template.segments[index];
      if (!segment.startsWith("{")) {
        matched = raw[index] === segment;
        rebuilt.push(segment);
        continue;
      }
      const value = decodeParam(raw[index], false);
      params.push(value);
      rebuilt.push(encodeURIComponent(value));
    }
    if (!matched) continue;
    if (wildcard) {
      const rest = raw.slice(fixed).map((segment) => decodeParam(segment, true));
      params.push(rest.join("/"));
      rebuilt.push(...rest.map(encodeURIComponent));
    }
    if (!best || template.params < best.count)
      best = { route: template.route, params, path: rebuilt.join("/"), count: template.params };
  }
  return best;
}

function updatesSessionPermissions(route: OpenCodeAllowedRoute, body: unknown) {
  return (
    (route.body === "sessionCreate" || route.body === "sessionUpdate") &&
    body !== null &&
    typeof body === "object" &&
    "permissions" in body
  );
}

export async function prepareCall(
  policy: CallPolicy,
  held: readonly OpenCodePermission[],
  request: OpenCodeCallRequest,
  identify: (operation: string, route: string) => void,
): Promise<PreparedCall> {
  checkPath(request.path);
  const matched = matchRoute(request.method, request.path);
  if (!matched) notAllowed("route_not_allowlisted");
  identify(matched.route.operation, matched.route.path);
  await keepToMember(policy.member, request);
  if (matched.route.operation === "rpc.call")
    return prepareRpc(policy, held, request, matched.params[0], matched.params[1], (operation) =>
      identify(operation, matched.route.path),
    );
  const { route, params } = matched;
  requirePermissions(held, route.permissions);
  // A stored file's name is the SHA-256 of its bytes: nothing else goes through to the media route.
  if (route.operation === "experimental.media.get" && !/^[0-9a-f]{64}$/.test(params[0]))
    notAllowed("invalid_path_parameter", "Invalid path parameter");
  if (
    route.path.startsWith("/api/integration/{integrationID}") &&
    MANAGED_INTEGRATION.test(params[0])
  )
    notAllowed(
      "managed_integration",
      params[0] === "claude-agent"
        ? "Claude accounts are managed by cc-proxy on this host"
        : "Managed accounts sign in through opencode-improved on this host",
    );
  if (request.method === "GET" && request.body !== undefined)
    badRequest("get_with_body", "GET calls cannot carry a body");
  const globalForms =
    route.path.startsWith("/api/session/{sessionID}/form") && params[0] === "global";
  const query = await routeQuery(route, request, globalForms);
  const path = route.scope === "file" ? await confineFile(policy, matched, query) : matched.path;
  let body = request.body;
  if (route.body === "sessionCreate") body = await sessionCreate(body);
  if (route.body === "sessionUpdate" && !SessionUpdateSchema.allows(body))
    badRequest(
      "invalid_session_update",
      "Only a title, permissions or archived:false may be patched; archive through sessions.archive",
    );
  if (updatesSessionPermissions(route, body)) requirePermissions(held, ["session.manage"]);
  if (route.body === "sessionPrompt" && !SessionPromptSchema.allows(body))
    badRequest("missing_prompt_id", "Prompts need a client-generated id");
  if (route.body === "worktreeRemove" && !WorktreeRemoveSchema.allows(body))
    badRequest(
      "invalid_worktree_remove",
      "Removing a worktree takes a projectID, its folder and force",
    );
  return {
    route,
    params,
    folder: query.get(LOCATION),
    ...forwardable(path, query, body, request.headers),
  };
}

// A member names only their agent folders. Asked before anything on the disk is read, so a folder that isn't theirs is
// refused the same whether or not it is there.
async function keepToMember(member: MemberRules | undefined, request: OpenCodeCallRequest) {
  if (!member) return;
  for (const folder of [
    request.query?.[LOCATION],
    field(field(request.body, "location"), "directory"),
    field(request.body, "directory"),
  ])
    if (folder !== undefined && folder !== null)
      if (typeof folder !== "string" || !(await member.opens(folder)))
        permissionDenied("member_refused");
}

// Only the route's own keys, plus a checked `location[directory]` where the route takes one.
async function routeQuery(
  route: OpenCodeAllowedRoute,
  request: OpenCodeCallRequest,
  globalForms: boolean,
) {
  const query = singleValues(request.query);
  const takesLocation = route.scope === "location" || route.scope === "file" || globalForms;
  for (const key of query.keys())
    if (!route.query.includes(key) && !(takesLocation && key === LOCATION))
      badRequest("query_not_allowlisted", `Query parameter ${key} is not allowlisted`);
  if (!takesLocation) return query;
  const directory = query.get(LOCATION);
  if (directory === undefined) badRequest("folder_required", "A selected folder is required");
  // Add project sends the path as typed: a `~/path` names a folder of this host's home, which the
  // app can only guess from a directory search (a loaded host answers that empty after its deadline).
  const typed = route.operation === "location.get" ? expandHome(directory) : directory;
  query.set(LOCATION, await checkFolder(typed));
  return query;
}

function expandHome(directory: string): string {
  return directory === "~" || directory.startsWith("~/")
    ? resolve(process.env.HOME ?? homedir(), directory.slice(2))
    : directory;
}

async function prepareRpc(
  policy: CallPolicy,
  held: readonly OpenCodePermission[],
  request: OpenCodeCallRequest,
  rpcID: string,
  name: string,
  identify: (operation: string) => void,
): Promise<PreparedCall> {
  const method =
    request.method === "POST" && rpcID === RPC_ID && Object.hasOwn(policy.rpcMethods, name)
      ? policy.rpcMethods[name]
      : undefined;
  if (!method) notAllowed("rpc_method_not_allowlisted", "Plugin method is not allowlisted");
  identify(`rpc.${name}`);
  requirePermissions(held, method.permissions);
  if (!RpcBodySchema.allows(request.body ?? {}))
    badRequest("invalid_rpc_body", "Plugin calls carry only { input }");
  const query = singleValues(request.query);
  for (const key of query.keys())
    if (key !== LOCATION) badRequest("query_not_allowlisted", `Query ${key} is not allowed`);
  if (method.folder === "control") {
    if (query.has(LOCATION))
      badRequest("control_folder_override", "Host-wide plugin methods run in the control folder");
    query.set(LOCATION, await prepareControlFolder(policy.controlFolder));
  } else {
    const directory = query.get(LOCATION);
    if (directory === undefined) badRequest("folder_required", "A target folder is required");
    query.set(LOCATION, await checkFolder(directory));
  }
  const route: OpenCodeAllowedRoute = {
    method: "POST",
    path: request.path,
    operation: `rpc.${name}`,
    permissions: method.permissions,
    scope: "location",
    query: [],
    plugins: rpcID,
    timeoutMs: method.timeoutMs,
  };
  return {
    route,
    params: [rpcID, name],
    folder: query.get(LOCATION),
    ...forwardable(request.path, query, request.body ?? {}, request.headers),
  };
}

function singleValues(query: OpenCodeCallRequest["query"]): Map<string, string> {
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (typeof value !== "string")
      badRequest("invalid_query_cardinality", `Query parameter ${key} takes one value`);
    values.set(key, value);
  }
  return values;
}

function forwardable(
  path: string,
  query: Map<string, string>,
  body: unknown,
  headers: OpenCodeCallRequest["headers"],
): Pick<PreparedCall, "target" | "body" | "headers"> {
  const search = new URLSearchParams([...query]).toString();
  const forwarded = new Headers();
  for (const [name, value] of Object.entries(headers ?? {}))
    if (value !== undefined) forwarded.set(name, value);
  if (body !== undefined) forwarded.set("content-type", "application/json");
  return {
    target: search ? `${path}?${search}` : path,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: forwarded,
  };
}

async function sessionCreate(body: unknown) {
  const parsed = SessionCreateSchema(body);
  if (parsed instanceof type.errors)
    badRequest(
      "invalid_session_create",
      "New sessions take id, title, agent, model, permissions and location; children and annotations go through opencode-improved",
    );
  return {
    ...parsed,
    location: { directory: await checkFolder(parsed.location.directory) },
  };
}

// OpenCode's and Hoorse's private state: credentials, the database, service registration.
const PRIVATE_NAME = /^(service\.json|opencode\.db(-shm|-wal)?|opencode\.jsonc?|auth\.json)$/i;
// Diffs retain deleted files. Resolve an existing parent if the private directory is gone,
// so its old paths still match the canonical worktree on hosts with an aliased HOME or XDG root.
async function physicalPrivateRoot(root: string): Promise<string> {
  const absolute = resolve(root);
  const missing: string[] = [];
  let directory = absolute;
  for (;;) {
    try {
      return join(await realpath(directory), ...missing.toReversed());
    } catch (error) {
      const parent = dirname(directory);
      const code = errorCode(error);
      const isMissing = code === "ENOENT" || code === "ENOTDIR";
      if (directory === parent || !isMissing) return absolute;
      missing.push(basename(directory));
      directory = parent;
    }
  }
}

async function privateRoots(policy: CallPolicy): Promise<string[]> {
  const home = homedir();
  const roots = [
    join(home, ".opencode"),
    join(home, ".hoorse"),
    // The beta daemon's home beside production's (UPDATE.md "Beta on studio"): each daemon
    // protects the other's admission config, e2ee key and push tokens.
    join(home, ".hoorse-beta"),
    join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "opencode"),
    join(process.env.XDG_DATA_HOME ?? join(home, ".local/share"), "opencode"),
    join(process.env.XDG_DATA_HOME ?? join(home, ".local/share"), "opencode-improved"),
    join(process.env.XDG_STATE_HOME ?? join(home, ".local/state"), "opencode"),
    join(process.env.XDG_CACHE_HOME ?? join(home, ".cache"), "opencode"),
    ...policy.protectedPaths,
  ];
  if (process.env.HOORSE_HOME) roots.push(process.env.HOORSE_HOME);
  return Promise.all(roots.map(physicalPrivateRoot));
}
// By name, or as a descendant of a private root, by its path and, if it exists, its real path.
async function isPrivate(file: string, roots: readonly string[]): Promise<boolean> {
  if (PRIVATE_NAME.test(basename(file))) return true;
  const real = await realpath(file).catch(() => file);
  return roots.some((root) => withinRoot(root, file) || withinRoot(root, real));
}

async function confineFile(
  policy: CallPolicy,
  matched: Matched,
  query: Map<string, string>,
): Promise<string> {
  const location = query.get(LOCATION)!;
  const read = matched.route.path.startsWith("/api/fs/read/");
  const requested = read ? matched.params[0] : (query.get("path") ?? ".");
  // Before the file is looked for, so a member is refused the same whether or not one is there.
  if (policy.member && !(await policy.member.opens(location, requested)))
    permissionDenied("member_refused");
  const folder = await realpath(location);
  let file: string;
  try {
    file = await realpath(resolve(folder, requested));
  } catch {
    badRequest("file_not_found", "File does not exist");
  }
  if (!withinRoot(folder, file)) permissionDenied("file_outside_folder");
  if (await isPrivate(file, await privateRoots(policy)))
    notAllowed(
      "private_file",
      "OpenCode and Hoorse private files cannot be read through the tunnel",
    );
  const inside = relative(folder, file);
  if (read) return "/api/fs/read/" + inside.split("/").map(encodeURIComponent).join("/");
  if (query.has("path")) query.set("path", inside || ".");
  return matched.path;
}

// Git lists diff paths from the worktree root; snapshots may list them from the folder.
async function worktreeRoot(folder: string): Promise<string | undefined> {
  for (let directory = folder; ; directory = dirname(directory)) {
    const marker = await Promise.any(
      [".git", ".hg"].map((name) => lstat(join(directory, name))),
      // A path that cannot be read is the answer this asks for: it is not a usable folder.
    ).catch(() => undefined);
    if (marker) return directory;
    if (dirname(directory) === directory) return undefined;
  }
}

// Diff rows (`FileDiff.Info`) of private files keep their entry and counts but lose the patch,
// the same empty patch OpenCode sends for folder entries.
export async function withholdPrivatePatches(
  policy: CallPolicy,
  folder: string | undefined,
  rows: unknown,
): Promise<void> {
  // The folder decides which files are private, so no patch passes without one.
  if (folder === undefined || !Array.isArray(rows))
    throw new OpenCodePolicyFault("invalid_diff", "invalid_diff_shape", "Unexpected diff shape");
  const roots = await privateRoots(policy);
  const real = await realpath(folder).catch(() => folder);
  const root = await worktreeRoot(real);
  const bases = root === undefined || root === real ? [real] : [real, root];
  const entries: unknown[] = rows;
  for (const row of entries) {
    const file = field(row, "file");
    if (typeof file !== "string" || typeof field(row, "patch") !== "string")
      throw new OpenCodePolicyFault("invalid_diff", "invalid_diff_shape", "Unexpected diff shape");
    const oldPath = field(row, "oldPath");
    if (oldPath !== undefined && typeof oldPath !== "string")
      throw new OpenCodePolicyFault("invalid_diff", "invalid_diff_shape", "Unexpected diff shape");
    const paths = typeof oldPath === "string" ? [file, oldPath] : [file];
    const candidates = paths.flatMap((path) => bases.map((base) => resolve(base, path)));
    const hidden = await Promise.all(candidates.map((candidate) => isPrivate(candidate, roots)));
    if (hidden.some(Boolean) && isNonNullObject(row)) Reflect.set(row, "patch", "");
  }
}
