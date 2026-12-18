// The cold-start replica: one bounded value per host holding the last synced session catalog, the pending
// permission/form cards, and the sidebar/folder reads (projects, hidden projects, control folder
// and folder identities), so a cold start (online or offline) shows the host's sessions, groups
// and waits-for-you cards from the previous run instead of empty states until the host answers.
// The chat pages are the tail store's (cache/tail-store.ts): with the catalog seeded, a kept
// page's `time.updated` confirms at once and the page shows. The first real sync replaces the
// seed wholesale; changing the host's saved address, identity or password clears it (core.ts).
import { isRecord } from "@hoorse/protocol/guards";
import type { CatalogProject, FormInfo, PermissionRequest, SessionInfo } from "../types";
import type { SidebarFolderIdentity } from "../model/tree";
import { sweepStorage, type Budget, type TailStorage } from "./tail-store";

/** How much catalog a cold start keeps. */
export const REPLICA_CATALOG = 500;
/** The stored value's size cap in characters (native): one value a cold start parses whole. */
export const REPLICA_CHARS = 1536 * 1024;
// Previous envelopes may contain permission metadata and form defaults; do not load them.
export const REPLICA_VERSION = 3;

const REPLICA_PREFIX = "opencode-replica:";
/**
 * The v3 key keeps the version in the name: v2 data under `opencode-replica:<host>:data` is
 * left untouched and ignored, and a downgraded app never reads v3.
 */
export function replicaDataKey(key: string): string {
  return `${REPLICA_PREFIX}${key}:v${REPLICA_VERSION}:data`;
}
const legacyReplicaKey = (key: string) => `${REPLICA_PREFIX}${key}:data`;

/** The catalog, pending cards and sidebar reads of one host's last sync, as stored. */
export interface CachedReplica {
  catalog: readonly SessionInfo[];
  pending: Readonly<Record<string, { permissions: readonly PermissionRequest[]; forms: readonly FormInfo[] }>>;
  /** Folded project catalog when saved by a host store. */
  projects?: readonly CatalogProject[];
  /** Folder identities by directory; null is a folder the host reported missing. */
  folders?: Readonly<Record<string, SidebarFolderIdentity | null>>;
  hiddenProjectIDs?: readonly string[];
  controlFolder?: string | null;
  /** When it was saved: the "last updated" an offline launch shows (absent in an envelope an older build wrote). */
  at?: number;
  /** Who the host's answers were for (Trustme's signed-in person): a replica is only shown to that person. */
  person?: string;
}

/** One host's replica envelope over the tail storage (the tails' backend: files where the device has them, Storage otherwise). */
export interface ReplicaStore {
  load(): Promise<CachedReplica | null>;
  save(replica: CachedReplica): Promise<void>;
  clear(): Promise<void>;
}

const text = (value: unknown): value is string => typeof value === "string";
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const boolean = (value: unknown): value is boolean => typeof value === "boolean";
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);
const array = (value: unknown, check: (item: unknown) => boolean) => Array.isArray(value) && value.every(check);
const location = (value: unknown) => isRecord(value) && text(value.directory) && optional(value.workspaceID, text);

function catalogEntry(value: unknown): value is SessionInfo {
  return (
    isRecord(value) &&
    text(value.id) && text(value.projectID) && location(value.location) &&
    number(value.cost) && isRecord(value.tokens) &&
    isRecord(value.time) &&
    number(value.time.created) && number(value.time.updated) &&
    [value.time.busy, value.time.idle, value.time.viewed, value.time.archived].every((time) => optional(time, number)) &&
    [value.title, value.parentID, value.agent, value.subpath].every((field) => optional(field, text)) &&
    optional(value.metadata, isRecord) &&
    optional(value.model, (model) => isRecord(model) && text(model.id) && text(model.providerID) && optional(model.variant, text)) &&
    optional(value.fork, (fork) => isRecord(fork) && text(fork.sessionID)) &&
    optional(value.outcome, (outcome) => outcome === "succeeded" || outcome === "failed" || outcome === "interrupted") &&
    optional(value.permissions, (rules) => array(rules, (rule) =>
      isRecord(rule) && text(rule.action) && text(rule.resource) &&
      (rule.effect === "allow" || rule.effect === "deny" || rule.effect === "ask")))
  );
}

function projectTime(value: unknown): boolean {
  return (
    isRecord(value) &&
    number(value.created) && number(value.updated) && number(value.active) &&
    optional(value.archived, number)
  );
}

function projectEntry(value: unknown): value is CatalogProject {
  return (
    isRecord(value) &&
    text(value.id) && text(value.canonical) && array(value.sandboxes, text) && projectTime(value.time) &&
    optional(value.vcs, text) && optional(value.name, text) &&
    optional(value.icon, isRecord) && optional(value.commands, isRecord) &&
    optional(value.previousProjectIDs, (ids) => array(ids, text)) &&
    optional(value.worktrees, (dirs) => array(dirs, text))
  );
}

function folderIdentity(value: unknown): value is SidebarFolderIdentity {
  return isRecord(value) && text(value.directory) && text(value.projectID);
}

function folders(value: unknown): value is Readonly<Record<string, SidebarFolderIdentity | null>> {
  return (
    isRecord(value) &&
    Object.entries(value).every(([directory, entry]) =>
      directory.length > 0 &&
      (entry === null || (folderIdentity(entry) && entry.directory === directory)))
  );
}

function permission(value: unknown, sessionID: string): value is PermissionRequest {
  return isRecord(value) && value.sessionID === sessionID && text(value.id) && text(value.action) &&
    array(value.resources, text) && optional(value.save, (save) => array(save, text)) &&
    optional(value.message, text) && optional(value.metadata, isRecord) &&
    optional(value.source, (source) => isRecord(source) && source.type === "tool" && text(source.messageID) && text(source.id));
}

function field(value: unknown): boolean {
  if (!isRecord(value) || !text(value.key) || !optional(value.title, text) || !optional(value.description, text)) return false;
  if (value.type === "external") return text(value.url);
  if (!optional(value.required, boolean) || !optional(value.hidden, boolean) ||
      !optional(value.when, (when) => array(when, (clause) =>
        isRecord(clause) && text(clause.key) && (clause.op === "eq" || clause.op === "neq") &&
        (text(clause.value) || number(clause.value) || boolean(clause.value))))) return false;
  const options = (choices: unknown) => array(choices, (choice) =>
    isRecord(choice) && text(choice.value) && text(choice.label) && optional(choice.description, text));
  switch (value.type) {
    case "string":
      return optional(value.default, text) && optional(value.options, options) && optional(value.custom, boolean) &&
        optional(value.minLength, number) && optional(value.maxLength, number) &&
        optional(value.placeholder, text) && optional(value.pattern, text) && optional(value.format, text);
    case "multiselect":
      return options(value.options) && optional(value.default, (items) => array(items, text)) && optional(value.custom, boolean) &&
        optional(value.minItems, number) && optional(value.maxItems, number);
    case "number":
    case "integer":
      return optional(value.default, number) && optional(value.minimum, number) && optional(value.maximum, number);
    case "boolean":
      return optional(value.default, boolean);
    default:
      return false;
  }
}

function form(value: unknown, sessionID: string): value is FormInfo {
  return isRecord(value) && value.sessionID === sessionID && text(value.id) && text(value.title) &&
    array(value.fields, field) && optional(value.metadata, isRecord) && optional(value.location, location);
}

function parseReplica(raw: string, chars: number): CachedReplica | null {
  if (raw.length > chars) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== REPLICA_VERSION || !Array.isArray(parsed.catalog) ||
      parsed.catalog.length > REPLICA_CATALOG || !parsed.catalog.every(catalogEntry) || !isRecord(parsed.pending)) return null;
  const catalog = parsed.catalog;
  const ids = new Set(catalog.map((info) => info.id));
  if (ids.size !== catalog.length) return null;
  const pending = new Map<string, CachedReplica["pending"][string]>();
  for (const [sessionID, entry] of Object.entries(parsed.pending)) {
    if (!ids.has(sessionID) || !isRecord(entry) ||
        !Array.isArray(entry.permissions) || !entry.permissions.every((item) => permission(item, sessionID)) ||
        !Array.isArray(entry.forms) || !entry.forms.every((item) => form(item, sessionID))) return null;
    pending.set(sessionID, { permissions: entry.permissions, forms: entry.forms });
  }
  const extra: Pick<CachedReplica, "projects" | "folders" | "hiddenProjectIDs" | "controlFolder" | "at" | "person"> = {};
  if ("person" in parsed) {
    if (!text(parsed.person)) return null;
    extra.person = parsed.person;
  }
  if ("at" in parsed) {
    if (!number(parsed.at)) return null;
    extra.at = parsed.at;
  }
  if ("projects" in parsed) {
    if (!Array.isArray(parsed.projects) || !parsed.projects.every(projectEntry)) return null;
    extra.projects = parsed.projects as CatalogProject[];
  }
  if ("folders" in parsed) {
    if (!folders(parsed.folders)) return null;
    extra.folders = parsed.folders as Readonly<Record<string, SidebarFolderIdentity | null>>;
  }
  if ("hiddenProjectIDs" in parsed) {
    if (!array(parsed.hiddenProjectIDs, text)) return null;
    extra.hiddenProjectIDs = parsed.hiddenProjectIDs as readonly string[];
  }
  if ("controlFolder" in parsed) {
    if (parsed.controlFolder !== null && !text(parsed.controlFolder)) return null;
    extra.controlFolder = parsed.controlFolder as string | null;
  }
  return { catalog, pending: Object.fromEntries(pending), ...extra };
}

function compactPending({ permissions, forms }: CachedReplica["pending"][string]): CachedReplica["pending"][string] {
  return {
    permissions: permissions.map(({ id, sessionID, action, resources, save, source, message }) =>
      ({ id, sessionID, action, resources, save, source, message })),
    forms: forms.map(({ id, sessionID, title, location, metadata, fields }) => ({
      id, sessionID, title, location,
      metadata: typeof metadata?.kind === "string" ? { kind: metadata.kind } : undefined,
      fields: fields.map((field) => {
        if (!("default" in field)) return field;
        const { default: _default, ...rest } = field;
        return rest;
      }),
    })),
  };
}

/** Bounds a replica for storage, keeping only the pending card data needed on cold start. */
export function boundReplica(replica: CachedReplica, chars = REPLICA_CHARS): string {
  let catalog = replica.catalog.slice(0, REPLICA_CATALOG);
  let projects = replica.projects?.slice();
  let folders = replica.folders ? { ...replica.folders } : undefined;
  let hidden = replica.hiddenProjectIDs?.slice();
  let controlFolder = replica.controlFolder;
  const capped = new Set(catalog.map((info) => info.id));
  const compact = Object.entries(replica.pending)
    .filter(([id]) => capped.has(id))
    .map(([id, entry]) => [id, compactPending(entry)] as const);
  const build = () => {
    const ids = new Set(catalog.map((info) => info.id));
    const pending = Object.fromEntries(compact.filter(([id]) => ids.has(id)));
    const payload: Record<string, unknown> = { v: REPLICA_VERSION, catalog, pending };
    if (replica.at !== undefined) payload.at = replica.at;
    if (replica.person !== undefined) payload.person = replica.person;
    if (projects !== undefined) payload.projects = projects;
    if (folders !== undefined) payload.folders = folders;
    if (hidden !== undefined) payload.hiddenProjectIDs = hidden;
    if (controlFolder !== undefined) payload.controlFolder = controlFolder;
    return JSON.stringify(payload);
  };
  let text = build();
  // Shrink the catalog first (the existing bound), then the sidebar reads if they alone exceed the budget.
  while (text.length > chars && catalog.length > 0) {
    catalog = catalog.slice(0, Math.max(0, catalog.length - Math.ceil(catalog.length / 4)));
    text = build();
  }
  while (text.length > chars && projects && projects.length > 0) {
    projects = projects.slice(0, Math.floor(projects.length / 2));
    text = build();
  }
  if (text.length > chars && projects !== undefined) {
    projects = undefined;
    text = build();
  }
  if (text.length > chars && folders !== undefined) {
    const entries = Object.entries(folders);
    let count = entries.length;
    while (text.length > chars && count > 0) {
      count = Math.floor(count / 2);
      folders = Object.fromEntries(entries.slice(0, count));
      text = build();
    }
    if (text.length > chars) {
      folders = undefined;
      text = build();
    }
  }
  if (text.length > chars && hidden !== undefined) {
    hidden = hidden.slice(0, Math.floor(hidden.length / 2));
    text = build();
    if (text.length > chars) {
      hidden = undefined;
      text = build();
    }
  }
  if (text.length > chars && controlFolder !== undefined) {
    controlFolder = undefined;
    text = build();
  }
  return text;
}

export function createReplicaStore(storage: TailStorage, key: string, chars: Budget = REPLICA_CHARS): ReplicaStore {
  const dataKey = replicaDataKey(key);
  const legacyKey = legacyReplicaKey(key);
  const limit = typeof chars === "function" ? chars : () => chars;
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <Value>(run: () => Promise<Value>): Promise<Value> => {
    const pending = tail.then(run);
    tail = pending.catch(() => undefined);
    return pending;
  };
  return {
    load: () => serialize(async () => {
      const raw = await storage.getItem(dataKey);
      if (raw === null) return null;
      const replica = parseReplica(raw, limit());
      if (!replica) await storage.removeMany([dataKey]);
      return replica;
    }).catch(() => null),
    save: (replica) =>
      serialize(async () => {
        await storage.setMany({ [dataKey]: boundReplica(replica, limit()) });
      }),
    clear: () =>
      serialize(async () => {
        await storage.removeMany([dataKey, legacyKey]);
      }),
  };
}

/**
 * Removes the replicas of every host `saved` does not name, read after the keys so a host saved
 * meanwhile keeps its own (sweepTails' pattern).
 */
export async function sweepReplicas(storage: TailStorage, saved: () => readonly string[]): Promise<void> {
  await sweepStorage(storage, REPLICA_PREFIX, saved);
}
