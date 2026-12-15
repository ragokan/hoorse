// Commands one feature runs and another implements, with a typed payload: "Reveal in Files" (the
// session's paths → the files feature's tree) and "Add to chat" (Files → the composer's draft). Unlike actions they carry data and have no key, menu item or Command Center
// row. The shell defines each command's id and payload and the call the requesting side makes; the
// implementing feature registers the handler from its register function.
import { signal, untracked } from "nsh";
import { route } from "./navigation/router";
import { shellHosts } from "./hosts";
import { hideSidePanel, openInSidePanel, type SidePanelScope } from "./panels/side-panel-store";
import type { SessionRef } from "./session-actions";

// ── Feature commands ────────────────────────────────────────────────────────────────────────────

/** What a handler returns: false when it declined the payload; anything else counts as taken. */
export type FeatureCommandHandler<P> = (payload: P) => boolean | void | Promise<unknown>;

export interface FeatureCommand<P> {
  readonly id: string;
  /** Whether a handler is registered (reactive): offer the menu item only then. */
  available(): boolean;
  /** Runs the newest handler with \`payload\`. False when none is registered or it returned false. */
  run(payload: P): boolean;
  /** Implements the command (the newest handler wins); returns the remover (an earlier one comes back). */
  handle(handler: FeatureCommandHandler<P>): () => void;
}

const commands = new Map<string, FeatureCommand<never>>();

/** The command \`id\` (one instance per id), defined with its payload type \`P\`. */
export function featureCommand<P>(id: string): FeatureCommand<P> {
  const existing = commands.get(id);
  if (existing) return existing as unknown as FeatureCommand<P>;
  const handlers = signal<readonly { token: number; handler: FeatureCommandHandler<P> }[]>([]);
  let nextToken = 1;
  const command: FeatureCommand<P> = {
    id,
    available: () => handlers().length > 0,
    run(payload) {
      const list = untracked(handlers);
      const newest = list[list.length - 1];
      if (!newest) return false;
      const result = newest.handler(payload);
      if (result instanceof Promise) {
        result.catch((error: unknown) => console.error(`[${id}] handler failed:`, error));
        return true;
      }
      return result !== false;
    },
    handle(handler) {
      const token = nextToken++;
      handlers.set([...untracked(handlers), { token, handler }]);
      return () => handlers.set(untracked(handlers).filter((e) => e.token !== token));
    },
  };
  commands.set(id, command as unknown as FeatureCommand<never>);
  return command;
}

// ── Paths ───────────────────────────────────────────────────────────────────────────────────────

/**
 * \`path\` relative to \`folder\` (POSIX, no leading \`./\` or trailing \`/\`; \`""\` is the folder
 * itself): an absolute path inside the folder loses the folder's prefix, a relative one is
 * normalized. Null for a path outside the folder (absolute elsewhere, or \`..\` above it).
 */
export function folderRelativePath(folder: string, path: string): string | null {
  const root = folder.replace(/\/+$/, "");
  let rest = path.trim();
  if (rest.startsWith("/")) {
    if (rest === root || rest === `${root}/`) return "";
    if (!rest.startsWith(`${root}/`)) return null;
    rest = rest.slice(root.length + 1);
  }
  const parts: string[] = [];
  for (const part of rest.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join("/");
}

// ── Reveal in Files ─────────────────────────────────────────────────────────────────────────────

export const REVEAL_IN_FILES_COMMAND = "files.reveal";

/** The payload of \`files.reveal\`. */
export interface RevealInFilesRequest {
  /** The folder whose Files tab shows it. */
  scope: SidePanelScope;
  /** Relative to \`scope.folder\` (\`folderRelativePath\`); \`""\` is the folder itself. */
  path: string;
  /** Expand it as well (a folder the user opened from the transcript). */
  expand: boolean;
}

/**
 * \`files.reveal\` (file-explorer/reveal-request.ts revealInFiles). The files feature implements it:
 * \`revealInFilesCommand.handle(({ scope, path, expand }) => revealInFiles(scope, path, expand))\`,
 * recording the request its tree consumes once the Files tab shows (listing and expanding the
 * ancestors, selecting and scrolling to the entry). The shell opens the Files tab.
 */
export const revealInFilesCommand = featureCommand<RevealInFilesRequest>(REVEAL_IN_FILES_COMMAND);

/**
 * Reveal in Files: asks the files feature to select \`path\` in \`scope\`'s Files tab, then opens that
 * tab and the column. \`path\` may be relative to the folder or absolute inside it. Returns false,
 * opening nothing, for a path outside the folder; false (with the Files tab open) while no feature
 * handles \`files.reveal\`.
 */
export function revealInFilesTab(scope: SidePanelScope, path: string, options: { expand?: boolean } = {}): boolean {
  const relative = folderRelativePath(scope.folder, path);
  if (relative === null) return false;
  const taken = revealInFilesCommand.run({ scope, path: relative, expand: options.expand ?? false });
  openInSidePanel({ scope, target: { kind: "files" } });
  return taken;
}

// ── Add to chat ─────────────────────────────────────────────────────────────────────────────────

export const ADD_TO_CHAT_COMMAND = "composer.add-file";

/** Which part of the file goes to the chat (attachments/types.ts FolderFileSelection). */
export type ChatFileSelection = { kind: "whole_file" } | { kind: "line_range"; startLine: number; endLine: number };

/** The payload of \`composer.add-file\`: the \`folder_file\` attachment and where it goes. */
export interface AddToChatRequest {
  /** The session whose composer draft takes the file. */
  session: SessionRef;
  /** The folder \`path\` is in (the side panel scope's). */
  folder: string;
  /** Relative to \`folder\`. */
  path: string;
  selection: ChatFileSelection;
}

/**
 * \`composer.add-file\` (session/screen.tsx onAddToChat → attachments.folderDrop). The composer
 * feature implements it: it adds \`{ kind: "folder_file", path, selection }\` to \`session\`'s draft,
 * whether or not that composer is mounted, and focuses its input when it is.
 */
export const addToChatCommand = featureCommand<AddToChatRequest>(ADD_TO_CHAT_COMMAND);

/**
 * The session Add to chat goes to for a side panel scope (reactive): the current route's session
 * when the scope is its folder. Null elsewhere (a folder route, New session): there is no chat to
 * add to.
 */
export function chatSessionForScope(scope: SidePanelScope): SessionRef | null {
  const r = route();
  if (r.kind !== "session" || r.hostId !== scope.hostId) return null;
  // A session scope is its own session's panel; a folder scope (sessionId null) is the route
  // session's chat when the route session works in that folder.
  if (scope.sessionId) return r.sessionId === scope.sessionId ? { hostId: r.hostId, sessionId: r.sessionId } : null;
  return shellHosts().sessionFolder(r.hostId, r.sessionId) === scope.folder ? { hostId: r.hostId, sessionId: r.sessionId } : null;
}

/** Whether Add to chat applies to files of \`scope\` (reactive): show the menu item only then. */
export function canAddToChat(scope: SidePanelScope): boolean {
  return addToChatCommand.available() && chatSessionForScope(scope) !== null;
}

/**
 * Add to chat: attaches \`path\` (relative to the folder, or absolute inside it) to the composer of
 * the session showing \`scope\`. Returns false when there is no such session, the path is outside the
 * folder or no feature handles \`composer.add-file\`.
 */
export function addFileToChat(
  scope: SidePanelScope,
  path: string,
  options: { selection?: ChatFileSelection } = {},
): boolean {
  const session = untracked(() => chatSessionForScope(scope));
  const relative = folderRelativePath(scope.folder, path);
  if (!session || relative === null || relative === "") return false;
  const added = addToChatCommand.run({
    session,
    folder: scope.folder,
    path: relative,
    selection: options.selection ?? { kind: "whole_file" },
  });
  // Show the chat that took the file (use-add-file-to-chat.ts): the sheet goes down and the
  // chat takes the focus (one update). A column stays up: only the sheet covers the chat.
  if (added) hideSidePanel(scope, "sheet");
  return added;
}
