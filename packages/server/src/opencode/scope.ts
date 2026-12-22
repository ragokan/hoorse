// A connection's view of the OpenCode tunnel when a daemon serves several people (Trustme, docs/trustme.md). Hoorse's
// own daemon passes no scope: its one owner sees everything and none of this runs.
//
// A scope hides whole folders: those it names hidden, and, when it names the folders it shows, every other one. A call
// that names a hidden folder, a session in one or a project of one is refused; lists that span folders lose their rows
// and keys for them; events from them don't reach the connection.
import type { SessionInboundMessage } from "@hoorse/protocol/messages";
import type { OpenCodeCallRequest, OpenCodeNativeEvent } from "@hoorse/protocol/opencode";
import { isRecord } from "@hoorse/protocol/guards";
import { realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export interface OpenCodeScope {
  /**
   * Folders this connection may not see, with everything under them, as OpenCode spells them. Read on every call and
   * event, so a sharing change applies at once.
   */
  hiddenFolders(): ReadonlySet<string>;
  /**
   * When present, the only folders this connection may see, with everything under them. A call's own folder, a session
   * and a project outside them are refused, and lists and events lose them, as for hidden folders; a path merely written
   * in a call (a prompt's text) is checked against the hidden folders only. The bridge's control folder, where host-wide
   * plugin calls run, stays open to those calls and their events.
   */
  visibleFolders?(): ReadonlySet<string>;
  /** Answers a call the daemon serves itself (its extension's RPCs), or leaves it for OpenCode (undefined). */
  answer?(
    call: OpenCodeCallRequest,
    signal?: AbortSignal,
  ): Promise<{ status: number; body: unknown } | undefined>;
  /** The body a prompt reaches OpenCode with (e.g. its author's stamp). */
  prompt?(body: Record<string, unknown>, sessionID: string): Record<string, unknown>;
  /** What a household member's connection is held to as well; the maintainer's own connection has none. */
  member?: MemberRules;
}

/**
 * A member's connection reaches agent folders and nothing else on the host: `visibleFolders` names them, the daemon
 * checks its own requests with `allowsRequest`, and the bridge holds tunnel calls to the folders (index.ts).
 */
export interface MemberRules {
  /**
   * Whether the daemon serves this request; one it has no rule for is refused. Answers at once unless a folder must be
   * read, so a request that needs none keeps its place before the frames that follow it.
   */
  allowsRequest(message: SessionInboundMessage): boolean | Promise<boolean>;
  /**
   * Whether the member may name `folder`, and `path` in it: an agent folder itself, and a path that never leaves it.
   * The answer says nothing about what else is on the host, so the bridge asks before it reads the disk (policy.ts).
   */
  opens(folder: string, path?: string): Promise<boolean>;
  /** Whether the tunnel serves this operation with this body; one it has no rule for is refused. */
  allowsCall(operation: string, body: unknown): boolean;
  /** A folder beside the agent folders whose files a member may attach: the daemon's uploads. */
  uploads: string;
}

function realPath(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

/**
 * Whether `path` is one of `folders` itself, as spelled there or by its real path. A folder inside one doesn't count
 * (OpenCode would load the configuration found in it), nor does a link to one (it could be repointed after this check).
 */
export async function isScopeFolder(path: string, folders: ReadonlySet<string>): Promise<boolean> {
  const spelled = path.replace(/(?<=.)\/+$/, "");
  return folders.has(spelled) || (await Promise.all([...folders].map(realPath))).includes(spelled);
}

/** Every `uri` a call's body carries, at any depth: what OpenCode reads attachments from. */
function attachedUris(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 12) return out;
  if (Array.isArray(value)) for (const item of value) attachedUris(item, out, depth + 1);
  else if (isRecord(value))
    for (const [key, nested] of Object.entries(value))
      if (key === "uri" && typeof nested === "string") out.push(nested);
      else attachedUris(nested, out, depth + 1);
  return out;
}

/**
 * Whether every host file a body attaches is really inside one of `folders`, every link followed. A URI is read as a
 * URL, as OpenCode reads it (spaces, tabs and `..` in either spelling included). Other schemes are OpenCode's to judge:
 * it takes `data:` and refuses the rest.
 */
export async function attachesWithin(body: unknown, folders: readonly string[]): Promise<boolean> {
  const files = attachedUris(body).flatMap((uri) => {
    const url = URL.parse(uri);
    return url?.protocol === "file:" ? [url] : [];
  });
  if (files.length === 0) return true;
  const roots = new Set(await Promise.all(folders.map(realPath)));
  const inside = await Promise.all(
    files.map(async (url) => {
      try {
        // A URL that names no local file (another host, an encoded slash) throws, as a missing file does.
        return underFolder(await realpath(fileURLToPath(url)), roots);
      } catch {
        return false;
      }
    }),
  );
  return inside.every(Boolean);
}

const SESSION_ID = /^ses_[A-Za-z0-9]+$/;

export function isSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

export function underFolder(path: string, folders: ReadonlySet<string>): boolean {
  if (folders.size === 0 || !path.startsWith("/")) return false;
  for (const folder of folders) if (path === folder || path.startsWith(folder + "/")) return true;
  return false;
}

/** A scope's folders as tests on a path; undefined when the scope hides nothing. */
export interface ScopeFolders {
  /** Under a folder the scope names hidden. */
  hidden(path: string): boolean;
  /** An absolute path under none of the folders the scope shows; never, when it names none. */
  outside(path: string): boolean;
}

export function scopeFolders(scope: OpenCodeScope): ScopeFolders | undefined {
  const hidden = scope.hiddenFolders();
  const visible = scope.visibleFolders?.();
  if (hidden.size === 0 && visible === undefined) return undefined;
  return {
    hidden: (path) => underFolder(path, hidden),
    outside: (path) => visible !== undefined && path.startsWith("/") && !underFolder(path, visible),
  };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * A row's own folder: OpenCode sessions carry `location.directory`, projects `canonical` (OpenCode's own list) or
 * `worktree` (opencode-improved's).
 */
function rowFolder(row: Record<string, unknown>): string | undefined {
  const location = row.location;
  return (
    (isRecord(location) ? text(location.directory) : undefined) ??
    text(row.directory) ??
    text(row.worktree) ??
    text(row.canonical)
  );
}

/**
 * Which folder each session and project is in, learned from the lists, sessions and events the bridge passes. A
 * moved session's events carry its new location, so entries follow it.
 */
export class FolderIndex {
  private readonly sessions = new Map<string, string>();
  private readonly projects = new Map<string, string>();

  session(sessionID: string): string | undefined {
    return this.sessions.get(sessionID);
  }
  project(projectID: string): string | undefined {
    return this.projects.get(projectID);
  }
  noteSession(sessionID: string, folder: string) {
    this.sessions.set(sessionID, folder);
  }

  /** Learns from a native JSON value: session rows (`ses_` id + location) and project rows (id + worktree). */
  learn(value: unknown, depth = 0) {
    if (depth > 6) return;
    if (Array.isArray(value)) {
      for (const item of value) this.learn(item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    const id = text(value.id);
    const folder = rowFolder(value);
    if (id && folder) {
      if (SESSION_ID.test(id)) this.sessions.set(id, folder);
      else if (typeof value.worktree === "string" || typeof value.canonical === "string")
        this.projects.set(id, folder);
    }
    for (const nested of Object.values(value))
      if (typeof nested === "object" && nested !== null) this.learn(nested, depth + 1);
  }

  /** Learns from an upstream event: its location and session. */
  learnEvent(event: OpenCodeNativeEvent) {
    const folder = isRecord(event.location) ? text(event.location.directory) : undefined;
    const data = isRecord(event.data) ? event.data : undefined;
    const sessionID =
      text(data?.sessionID) ?? (isRecord(data?.info) ? text(data.info.id) : undefined);
    if (folder && sessionID && SESSION_ID.test(sessionID)) this.sessions.set(sessionID, folder);
  }
}

/** Every string a value names, keys included, at any depth: what a call's path, query and body point at. */
export function namedStrings(value: unknown, out = new Set<string>(), depth = 0): Set<string> {
  if (depth > 12) return out;
  if (typeof value === "string") out.add(value);
  else if (Array.isArray(value)) for (const item of value) namedStrings(item, out, depth + 1);
  else if (isRecord(value))
    for (const [key, nested] of Object.entries(value)) {
      out.add(key);
      namedStrings(nested, out, depth + 1);
    }
  return out;
}

export interface HiddenTest {
  folder: (path: string) => boolean;
  session: (sessionID: string) => boolean;
  project: (projectID: string) => boolean;
}

/**
 * A cross-folder list without what belongs to hidden folders: array rows whose folder, session or project is hidden,
 * and object keys that are hidden sessions or folders. Unchanged values keep their identity.
 */
export function withoutHidden(value: unknown, hidden: HiddenTest, depth = 0): unknown {
  if (depth > 12) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const kept: unknown[] = [];
    for (const item of value) {
      if (rowHidden(item, hidden)) {
        changed = true;
        continue;
      }
      const next = withoutHidden(item, hidden, depth + 1);
      if (next !== item) changed = true;
      kept.push(next);
    }
    return changed ? kept : value;
  }
  if (!isRecord(value)) return value;
  let changed = false;
  const result: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (isSessionId(key) ? hidden.session(key) : hidden.folder(key)) {
      changed = true;
      continue;
    }
    const next = withoutHidden(nested, hidden, depth + 1);
    if (next !== nested) changed = true;
    result[key] = next;
  }
  return changed ? result : value;
}

function rowHidden(row: unknown, hidden: HiddenTest): boolean {
  if (typeof row === "string") return isSessionId(row) ? hidden.session(row) : hidden.folder(row);
  if (!isRecord(row)) return false;
  const folder = rowFolder(row);
  if (folder !== undefined && hidden.folder(folder)) return true;
  const id = text(row.id);
  if (id && (isSessionId(id) ? hidden.session(id) : hidden.project(id))) return true;
  const sessionID = text(row.sessionID);
  if (sessionID && hidden.session(sessionID)) return true;
  const projectID = text(row.projectID);
  return projectID !== undefined && hidden.project(projectID);
}
