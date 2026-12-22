import type { Dirent, Stats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { scorePathMatch, type MatchScore } from "@hoorse/protocol/search/text-match";
import { createLimit } from "./limit.js";
import { isPathInsideRoot } from "./path.js";

export type DirectorySuggestionKind = "file" | "directory";

export interface DirectorySuggestionEntry {
  path: string;
  kind: DirectorySuggestionKind;
}

export interface SearchDirectoryEntriesOptions {
  root: string;
  query: string;
  includeFiles?: boolean;
  includeDirectories?: boolean;
  rootAliases?: string[];
  limit?: number;
  maxDepth?: number;
  maxEntriesScanned?: number;
  confidentResultScanThreshold?: number;
  timeoutMs?: number;
  // List only the root folder's children, filtered by the query: the caller typed this folder
  // (Add project's absolute-path case sends its parent as the root), so completion is among
  // its children, not anywhere in its subtree.
  listRootChildren?: boolean;
  // Absolute paths that discovery never walks into. A path the caller types explicitly still
  // resolves, and browsing inside one lists a single level at a time.
  excludedDiscoveryPaths?: readonly string[];
}

interface QueryPlan {
  isPathQuery: boolean;
  parentPart: string;
  searchTerm: string;
  normalizedQuery: string;
  browseExactPath?: boolean;
}

interface ChildEntry {
  name: string;
  resolvedPath: string;
  kind: DirectorySuggestionKind;
  viaSymlink: boolean;
}

interface RawChildEntry {
  name: string;
  kind: DirectorySuggestionKind | "symlink";
}

interface WalkStart {
  visiblePath: string;
  resolvedPath: string;
}

interface WalkChildrenOptions {
  parent: WalkStart;
  depth: number;
  input: SearchInput;
  visited: Set<string>;
}

interface TraversedEntry extends ChildEntry {
  visiblePath: string;
  depth: number;
}

interface RankedEntry extends DirectorySuggestionEntry, RankFields {
  depth: number;
}

interface RankFields {
  matchTier: number;
  segmentIndex: number;
  matchOffset: number;
  fuzzyScore: number;
}

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const DEFAULT_MAX_DEPTH = 12;
const DEFAULT_MAX_ENTRIES_SCANNED = 20_000;
const MAX_CONFIDENT_FUZZY_SKIPS_PER_CHARACTER = 2;
const NO_SEGMENT_INDEX = Number.MAX_SAFE_INTEGER;
const NO_MATCH_OFFSET = Number.MAX_SAFE_INTEGER;
const NO_FUZZY_SCORE = Number.MAX_SAFE_INTEGER;
const NO_MATCH_TIER = 5;

// Each pending fs call holds one of the threads in Bun's shared work pool (one per core), and a read on
// a hung mount or a protected folder never returns. Searches pile up while the user types, so they
// share two slots and leave the rest of the pool to the daemon. Searches over one tree walk it
// in the same order and stop at the same stuck folder, so they share its pending call and hold one
// thread between them instead of both.
const filesystemCalls = createLimit(2);
// A call that has not answered by then gives its slot back, or two hung folders would end every
// search until a restart. Longer than a search waits for its reply, so only a hung read reaches it.
const FILESYSTEM_CALL_TIMEOUT_MS = 5_000;
// The calls given up on and not yet returned, by key. Each still holds its thread, so nothing at or
// under its path is started again until it does.
const stalledCalls = new Map<string, string>();

function boundedFilesystemCall<T>(key: string, target: string, call: () => Promise<T>): Promise<T> {
  return filesystemCalls(() => {
    for (const stalled of stalledCalls.values())
      if (isPathInsideRoot(stalled, target))
        throw new Error(`A read of ${stalled} has not returned`);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        stalledCalls.set(key, target);
        reject(new Error(`A read of ${target} has not returned`));
      }, FILESYSTEM_CALL_TIMEOUT_MS);
      void call()
        .then(resolve, reject)
        .finally(() => {
          clearTimeout(timer);
          stalledCalls.delete(key);
        });
    });
  });
}
// A shared call serves every search waiting on it, so it cannot carry one search's signal: each
// search checks its own.
const pendingReaddirs = new Map<string, Promise<Dirent[]>>();
const pendingRealpaths = new Map<string, Promise<string>>();
const pendingStats = new Map<string, Promise<Stats>>();

async function sharedFilesystemCall<T>(
  pendingCalls: Map<string, Promise<T>>,
  key: string,
  target: string,
  call: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  let pending = pendingCalls.get(key);
  if (!pending) {
    pending = boundedFilesystemCall(key, target, call).finally(() => pendingCalls.delete(key));
    pendingCalls.set(key, pending);
  }
  const value = await pending;
  signal?.throwIfAborted();
  return value;
}

function readdir(directory: string, signal?: AbortSignal): Promise<Dirent[]> {
  return sharedFilesystemCall(
    pendingReaddirs,
    `readdir:${directory}`,
    directory,
    () => fs.readdir(directory, { withFileTypes: true }),
    signal,
  );
}

function realpath(target: string, signal?: AbortSignal): Promise<string> {
  return sharedFilesystemCall(
    pendingRealpaths,
    `realpath:${target}`,
    target,
    () => fs.realpath(target),
    signal,
  );
}

function stat(target: string, signal?: AbortSignal): Promise<Stats> {
  return sharedFilesystemCall(
    pendingStats,
    `stat:${target}`,
    target,
    () => fs.stat(target),
    signal,
  );
}

const IGNORED_DIRECTORY_NAMES = new Set([
  "node_modules",
  "venv",
  "env",
  "virtualenv",
  "dist",
  "build",
  "target",
  "out",
  "coverage",
  "vendor",
  "__pycache__",
  ".git",
]);
// Discovery and retrieval filter differently, on purpose. Discovery — anything that ranks or
// browses candidates the caller has not named — drops hidden entries and build output. Retrieval
// of a path the caller named exactly applies no hidden filtering; the only question is whether the
// path stays inside the root. Folder-scoped search is OpenCode's `fs.find` (server-control-session).
// Deadlines stop one consumer; shared filesystem calls stay pooled until they settle so other
// searches can continue using the same read.
export async function searchDirectoryEntries(
  options: SearchDirectoryEntriesOptions,
): Promise<DirectorySuggestionEntry[]> {
  const timeoutMs = options.timeoutMs;
  if (timeoutMs === undefined) return searchEntries(options);
  const controller = new AbortController();
  const partial: RankedEntry[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<DirectorySuggestionEntry[]>((resolve) => {
    timer = setTimeout(
      () => {
        controller.abort();
        // A deadline that found matches answers with them; discarding them would leave the
        // picker empty for the full wait even though the walk already had its answer.
        resolve(sortAndFormat(partial).slice(0, normalizeLimit(options.limit)));
      },
      Math.max(0, timeoutMs),
    );
  });
  try {
    return await Promise.race([searchEntries(options, controller.signal, partial), deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function searchEntries(
  options: SearchDirectoryEntriesOptions,
  signal?: AbortSignal,
  partial?: RankedEntry[],
): Promise<DirectorySuggestionEntry[]> {
  const root = await resolveDirectory(options.root, signal);
  if (!root) return [];

  const excludedDiscoveryPaths = await resolveExistingPaths(
    options.excludedDiscoveryPaths ?? [],
    signal,
  );
  signal?.throwIfAborted();
  const input = buildSearchInput(options, root, excludedDiscoveryPaths);
  if (input) input.signal = signal;
  if (input && partial) input.partial = partial;
  if (!input) return [];

  const exact =
    input.plan.browseExactPath || input.plan.isPathQuery ? await findExactEntry(input) : null;
  if (exact && input.limit === 1) return [exact];

  const ranked = await searchCandidates(input);
  const results = sortAndFormat(ranked).slice(0, input.limit);
  return exact
    ? [exact, ...results.filter((entry) => !sameEntry(entry, exact))].slice(0, input.limit)
    : results;
}

async function searchCandidates(input: SearchInput): Promise<RankedEntry[]> {
  const browsesRoot = input.plan.isPathQuery && !input.plan.normalizedQuery;
  const browsesAbsoluteParent = input.plan.browseExactPath === true;
  if (browsesRoot || browsesAbsoluteParent || input.listRootChildren) return searchChildren(input);
  if (!input.plan.isPathQuery || !input.plan.parentPart) return searchTree(input);

  const typedParent = await resolveTypedParent(input);
  if (!typedParent) return searchTree(input);
  // The typed parent exists: the last segment completes among its children (one listing),
  // instead of walking its whole subtree to re-find those same children.
  return searchChildren(input);
}

async function resolveTypedParent(input: SearchInput): Promise<WalkStart | null> {
  const visiblePath = path.resolve(input.root, input.plan.parentPart);
  const resolvedPath = await realpath(visiblePath, input.signal).catch(() => null);
  if (!resolvedPath || !isPathInsideRoot(input.root, resolvedPath)) return null;
  const info = await stat(resolvedPath, input.signal).catch(() => null);
  if (!info?.isDirectory()) return null;
  const displayPath = await withResolvedSpelling(visiblePath, resolvedPath, input.signal);
  return { visiblePath: displayPath, resolvedPath };
}

async function withResolvedSpelling(
  visiblePath: string,
  resolvedPath: string,
  signal?: AbortSignal,
): Promise<string> {
  if (visiblePath.toLowerCase() !== resolvedPath.toLowerCase()) return visiblePath;

  // A symlink can retain its basename but point into a parent that differs only by case.
  let visible = visiblePath;
  let resolved = resolvedPath;
  while (visible !== resolved) {
    const entryPath = visible;
    const entry = await sharedFilesystemCall(
      pendingStats,
      `lstat:${entryPath}`,
      entryPath,
      () => fs.lstat(entryPath),
      signal,
    ).catch(() => null);
    if (!entry || entry.isSymbolicLink()) return visiblePath;
    const parent = path.dirname(visible);
    if (parent === visible) break;
    visible = parent;
    resolved = path.dirname(resolved);
  }
  return resolvedPath;
}

// Resolves each path's parent, never the path itself: these are the folders discovery must not
// open (macOS asks the user before a process opens Desktop or Documents, and Bun's realpath opens
// its path), so a search that resolved them raised the prompts and then waited on them.
async function resolveExistingPaths(
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<Set<string>> {
  const resolved = await Promise.all(
    paths.map(async (candidate) => {
      const absolute = path.resolve(candidate);
      const parent = await realpath(path.dirname(absolute), signal).catch(() => null);
      return parent && path.join(parent, path.basename(absolute));
    }),
  );
  return new Set(resolved.filter((candidate): candidate is string => candidate !== null));
}

function buildSearchInput(
  options: SearchDirectoryEntriesOptions,
  root: string,
  excludedDiscoveryPaths: Set<string>,
): SearchInput | null {
  const includeDirectories = options.includeDirectories ?? true;
  const includeFiles = options.includeFiles ?? false;
  if (!includeDirectories && !includeFiles) return null;

  const plan = parseQuery({
    query: options.query,
    root,
    configuredRoot: path.resolve(options.root),
    aliases: options.rootAliases ?? [],
  });
  if (!plan) return null;

  return {
    root,
    plan,
    includeDirectories,
    includeFiles,
    limit: normalizeLimit(options.limit),
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxEntriesScanned: options.maxEntriesScanned ?? DEFAULT_MAX_ENTRIES_SCANNED,
    confidentResultScanThreshold: options.confidentResultScanThreshold,
    excludedDiscoveryPaths,
    listRootChildren: options.listRootChildren,
  };
}

async function findExactEntry(input: SearchInput): Promise<DirectorySuggestionEntry | null> {
  if (!input.plan.normalizedQuery) return null;
  const visiblePath = path.resolve(input.root, input.plan.normalizedQuery);
  const resolvedPath = await realpath(visiblePath, input.signal).catch(() => null);
  if (!resolvedPath || !isPathInsideRoot(input.root, resolvedPath)) return null;
  const info = await stat(resolvedPath, input.signal).catch(() => null);
  const kind = getEntryKind(info);
  if (
    !kind ||
    (kind === "directory" && !input.includeDirectories) ||
    (kind === "file" && !input.includeFiles)
  )
    return null;
  return { path: await withResolvedSpelling(visiblePath, resolvedPath, input.signal), kind };
}

interface SearchInput {
  signal?: AbortSignal;
  partial?: RankedEntry[];
  listRootChildren?: boolean;
  root: string;
  plan: QueryPlan;
  includeDirectories: boolean;
  includeFiles: boolean;
  limit: number;
  maxDepth: number;
  maxEntriesScanned: number;
  confidentResultScanThreshold: number | undefined;
  excludedDiscoveryPaths: Set<string>;
}

async function searchChildren(input: SearchInput): Promise<RankedEntry[]> {
  const typedParent = path.resolve(input.root, input.plan.parentPart || ".");
  const parent = await realpath(typedParent, input.signal).catch(() => null);
  if (!parent || !isPathInsideRoot(input.root, parent)) return [];
  const visibleParent = await withResolvedSpelling(typedParent, parent, input.signal);
  const discoveryInput = isInsideExcludedPath(parent, input)
    ? { ...input, excludedDiscoveryPaths: new Set<string>() }
    : input;
  const ranked = input.partial ?? [];
  for await (const entry of readChildren(parent, input.signal)) {
    if (!isPathInsideRoot(input.root, entry.resolvedPath) || !shouldDiscover(entry, discoveryInput))
      continue;
    const candidate: TraversedEntry = {
      ...entry,
      visiblePath: path.join(visibleParent, entry.name),
      depth: 1,
    };
    const accepted = rankSuggestion(candidate, input);
    if (accepted) ranked.push(accepted);
  }
  return ranked;
}

async function searchTree(
  input: SearchInput,
  start: WalkStart = { visiblePath: input.root, resolvedPath: input.root },
): Promise<RankedEntry[]> {
  if (!(input.maxEntriesScanned > 0)) return [];
  const visited = new Set<string>([start.resolvedPath]);
  const branches = walkChildren({ parent: start, depth: 1, input, visited });
  const ranked = input.partial ?? [];
  let scanned = 0;
  const threshold = input.confidentResultScanThreshold;
  for await (const entry of roundRobin(branches)) {
    scanned += 1;
    const accepted = rankSuggestion(entry, input);
    if (accepted) ranked.push(accepted);
    if (input.signal?.aborted) break;
    if (
      scanned >= input.maxEntriesScanned ||
      (threshold &&
        scanned >= threshold &&
        hasConfidentResult(ranked, input.plan.normalizedQuery || input.plan.searchTerm))
    )
      break;
  }
  return ranked;
}

async function* walkBranch(
  entry: TraversedEntry,
  input: SearchInput,
  visited: Set<string>,
): AsyncGenerator<TraversedEntry> {
  yield entry;
  if (
    entry.kind !== "directory" ||
    visited.has(entry.resolvedPath) ||
    entry.depth >= input.maxDepth
  )
    return;
  visited.add(entry.resolvedPath);
  yield* roundRobin(walkChildren({ parent: entry, depth: entry.depth + 1, input, visited }));
}

// Create a child's path and iterator only when its branch gets a turn. Eagerly constructing every
// sibling's subtree retained hundreds of thousands of unvisited children beyond the scan budget.
async function* walkChildren({
  parent,
  depth,
  input,
  visited,
}: WalkChildrenOptions): AsyncGenerator<AsyncGenerator<TraversedEntry>> {
  for await (const child of readChildren(parent.resolvedPath, input.signal)) {
    if (!staysInsideRoot(child, input.root) || !shouldDiscover(child, input)) continue;
    yield walkBranch(
      { ...child, visiblePath: path.join(parent.visiblePath, child.name), depth },
      input,
      visited,
    );
  }
}

async function* roundRobin<T>(branches: AsyncIterable<AsyncGenerator<T>>): AsyncGenerator<T> {
  let active: AsyncIterable<AsyncGenerator<T>> | Array<AsyncGenerator<T>> = branches;
  while (true) {
    const nextRound: Array<AsyncGenerator<T>> = [];
    let chunk: Array<AsyncGenerator<T>> = [];
    // Pull branches two at a time, matching the shared pool: one branch at a time made each
    // directory read wait for the previous one, and a wider window would retain suspended
    // branch generators at every depth without adding native concurrency.
    const pullChunk = async (): Promise<T[]> => {
      const pulling = chunk;
      chunk = [];
      const results = await Promise.all(pulling.map((branch) => branch.next()));
      const values: T[] = [];
      for (let index = 0; index < pulling.length; index += 1) {
        const result = results[index];
        const branch = pulling[index];
        if (result && branch && !result.done) {
          nextRound.push(branch);
          values.push(result.value);
        }
      }
      return values;
    };
    for await (const branch of active) {
      chunk.push(branch);
      if (chunk.length >= 2) for (const value of await pullChunk()) yield value;
    }
    for (const value of await pullChunk()) yield value;
    if (!nextRound.length) return;
    active = nextRound;
  }
}

// Only a symlink can resolve outside the tree being walked. Every other child is its parent's
// path plus a name, and the parent was already proved inside the root.
function staysInsideRoot(entry: ChildEntry, root: string): boolean {
  return !entry.viaSymlink || isPathInsideRoot(root, entry.resolvedPath);
}

function shouldDiscover(entry: ChildEntry, input: SearchInput): boolean {
  if (isNewlyExcluded(entry, input)) return false;
  if (entry.name.startsWith(".")) return false;
  if (entry.kind === "file") return input.includeFiles;
  return !IGNORED_DIRECTORY_NAMES.has(entry.name);
}

// Traversal only descends through entries that already passed this check, so only the entry
// itself can be newly excluded. A symlink resolves to a path with different ancestors, so it still
// needs the full check.
function isNewlyExcluded(entry: ChildEntry, input: SearchInput): boolean {
  if (input.excludedDiscoveryPaths.size === 0) return false;
  if (entry.viaSymlink) return isInsideExcludedPath(entry.resolvedPath, input);
  return input.excludedDiscoveryPaths.has(entry.resolvedPath);
}

function isInsideExcludedPath(absolutePath: string, input: SearchInput): boolean {
  for (const excludedPath of input.excludedDiscoveryPaths) {
    if (isPathInsideRoot(excludedPath, absolutePath)) return true;
  }
  return false;
}

function rankSuggestion(entry: TraversedEntry, input: SearchInput): RankedEntry | null {
  if (entry.name.startsWith(".")) return null;
  if (entry.kind === "directory" && !input.includeDirectories) return null;
  if (entry.kind === "file" && !input.includeFiles) return null;
  const ranked = rank(entry, input);
  if (input.plan.normalizedQuery && ranked.matchTier === NO_MATCH_TIER) return null;
  return ranked;
}

function rank(entry: TraversedEntry, input: SearchInput): RankedEntry {
  const relativePath = normalizeRelativePath(input.root, entry.visiblePath);
  const query = getRankQuery(input);
  // Every match tier needs the query's alphanumeric characters in order in the path (the
  // compact subsequence scorePathMatch ends at), so a path without them cannot match.
  // Skipping the full scoring for the many non-matches keeps a broad scan affordable.
  if (query && !canMatchCompactSubsequence(query, relativePath)) {
    return {
      path: entry.visiblePath,
      kind: entry.kind,
      matchTier: NO_MATCH_TIER,
      segmentIndex: NO_SEGMENT_INDEX,
      matchOffset: NO_MATCH_OFFSET,
      fuzzyScore: NO_FUZZY_SCORE,
      depth: relativePath === "." ? 0 : relativePath.split("/").length,
    };
  }
  const lowerPath = relativePath.toLowerCase();
  const segments = lowerPath === "." ? [] : lowerPath.split("/");
  const pathScore = input.plan.isPathQuery && query ? scorePathMatch(query, relativePath) : null;
  const rankFields = input.plan.isPathQuery
    ? rankPathMatch(pathScore)
    : rankTextMatch({ query, lowerPath, relativePath, segments });
  return {
    path: entry.visiblePath,
    kind: entry.kind,
    ...rankFields,
    depth: relativePath === "." ? 0 : segments.length,
  };
}

function getRankQuery(input: SearchInput): string {
  return (
    input.plan.isPathQuery ? input.plan.normalizedQuery : input.plan.searchTerm
  ).toLowerCase();
}

function rankPathMatch(pathScore: MatchScore | null): RankFields {
  return {
    matchTier: pathScore ? Math.min(pathScore.tier, 4) : NO_MATCH_TIER,
    segmentIndex: NO_SEGMENT_INDEX,
    matchOffset: pathScore?.offset ?? NO_MATCH_OFFSET,
    fuzzyScore: pathScore?.spread ?? NO_FUZZY_SCORE,
  };
}

function canMatchCompactSubsequence(query: string, candidatePath: string): boolean {
  let queryIndex = 0;
  const alnum = (code: number): number => {
    const lower = code >= 65 && code <= 90 ? code + 32 : code;
    return (lower >= 97 && lower <= 122) || (lower >= 48 && lower <= 57) ? lower : -1;
  };
  while (queryIndex < query.length && alnum(query.charCodeAt(queryIndex)) < 0) queryIndex += 1;
  for (let index = 0; index < candidatePath.length && queryIndex < query.length; index += 1) {
    // Non-ASCII letters can lower-case to ASCII (and scorePathMatch lower-cases first),
    // so let the full scoring decide those paths.
    if (candidatePath.charCodeAt(index) > 127) return true;
    if (alnum(candidatePath.charCodeAt(index)) === alnum(query.charCodeAt(queryIndex))) {
      queryIndex += 1;
      while (queryIndex < query.length && alnum(query.charCodeAt(queryIndex)) < 0) queryIndex += 1;
    }
  }
  return queryIndex >= query.length;
}

function rankTextMatch(input: {
  query: string;
  lowerPath: string;
  relativePath: string;
  segments: string[];
}): RankFields {
  const { query, lowerPath, relativePath, segments } = input;
  const offset = lowerPath.indexOf(query);
  const fuzzyScore = scoreFuzzySubsequence(query, segments.at(-1) ?? "");
  if (!query) {
    return {
      matchTier: 3,
      segmentIndex: NO_SEGMENT_INDEX,
      matchOffset: NO_MATCH_OFFSET,
      fuzzyScore: NO_FUZZY_SCORE,
    };
  }
  const segmentRank = rankSegmentMatch({ query, segments, offset, fuzzyScore });
  if (segmentRank) return segmentRank;
  if (offset >= 0) {
    return {
      matchTier: 3,
      segmentIndex: NO_SEGMENT_INDEX,
      matchOffset: offset,
      fuzzyScore: fuzzyScore ?? NO_FUZZY_SCORE,
    };
  }
  if (fuzzyScore !== null) {
    return {
      matchTier: 4,
      segmentIndex: NO_SEGMENT_INDEX,
      matchOffset: offset >= 0 ? offset : NO_MATCH_OFFSET,
      fuzzyScore,
    };
  }
  // Scored only here: a segment, substring or fuzzy hit above never needs the path score.
  const pathScore = scorePathMatch(query, relativePath);
  return {
    matchTier: pathScore ? Math.min(pathScore.tier, 4) : NO_MATCH_TIER,
    segmentIndex: NO_SEGMENT_INDEX,
    matchOffset: pathScore?.offset ?? NO_MATCH_OFFSET,
    fuzzyScore: pathScore?.spread ?? NO_FUZZY_SCORE,
  };
}

function rankSegmentMatch(input: {
  query: string;
  segments: string[];
  offset: number;
  fuzzyScore: number | null;
}): RankFields | null {
  const { query, segments, offset, fuzzyScore } = input;
  const matchOffset = offset >= 0 ? offset : NO_MATCH_OFFSET;
  const exact = segments.findIndex((segment) => segment === query);
  if (exact >= 0) {
    return {
      matchTier: 0,
      segmentIndex: exact,
      matchOffset,
      fuzzyScore: fuzzyScore ?? NO_FUZZY_SCORE,
    };
  }
  const prefix = segments.findIndex((segment) => segment.startsWith(query));
  if (prefix >= 0) {
    return {
      matchTier: 1,
      segmentIndex: prefix,
      matchOffset,
      fuzzyScore: fuzzyScore ?? NO_FUZZY_SCORE,
    };
  }
  const substring = segments.findIndex((segment) => segment.includes(query));
  if (substring >= 0) {
    return {
      matchTier: 2,
      segmentIndex: substring,
      matchOffset,
      fuzzyScore: fuzzyScore ?? NO_FUZZY_SCORE,
    };
  }
  return null;
}

function sortAndFormat(entries: RankedEntry[]): DirectorySuggestionEntry[] {
  const unique = new Map<string, RankedEntry>();
  for (const entry of entries) {
    const key = `${entry.kind}:${entry.path}`;
    const existing = unique.get(key);
    if (!existing || compareRank(entry, existing) < 0) unique.set(key, entry);
  }
  return [...unique.values()]
    .sort(compareRank)
    .map((entry) => ({ path: entry.path, kind: entry.kind }));
}

function compareRank(left: RankedEntry, right: RankedEntry): number {
  return (
    left.matchTier - right.matchTier ||
    left.segmentIndex - right.segmentIndex ||
    left.matchOffset - right.matchOffset ||
    left.fuzzyScore - right.fuzzyScore ||
    left.depth - right.depth ||
    compareKinds(left.kind, right.kind) ||
    left.path.localeCompare(right.path)
  );
}

function compareKinds(left: DirectorySuggestionKind, right: DirectorySuggestionKind): number {
  if (left === right) return 0;
  return left === "directory" ? -1 : 1;
}

function hasConfidentResult(entries: RankedEntry[], query: string): boolean {
  const maxFuzzyScore = query.length * MAX_CONFIDENT_FUZZY_SKIPS_PER_CHARACTER;
  return entries.some(
    (entry) => entry.matchTier < 4 || (entry.matchTier === 4 && entry.fuzzyScore <= maxFuzzyScore),
  );
}

function parseQuery(input: {
  query: string;
  root: string;
  configuredRoot: string;
  aliases: string[];
}): QueryPlan | null {
  const normalizedInput = normalizeQueryInput(input);
  if (!normalizedInput) return null;
  const { typed, rooted } = normalizedInput;
  const normalized = normalizedInput.normalized;

  if (!normalized) {
    const explicitlyBrowseRoot = rooted || typed === ".";
    if (!explicitlyBrowseRoot) return null;
    return { isPathQuery: true, parentPart: "", searchTerm: "", normalizedQuery: "" };
  }
  if (normalizedInput.isAbsolute && isFilesystemRoot(input.root) && !normalized.includes("/")) {
    return {
      isPathQuery: true,
      parentPart: normalized,
      searchTerm: "",
      normalizedQuery: normalized,
      browseExactPath: true,
    };
  }
  const isPathQuery = rooted;
  const slash = normalized.lastIndexOf("/");
  return {
    isPathQuery,
    parentPart: isPathQuery && slash >= 0 ? normalized.slice(0, slash) : "",
    searchTerm: isPathQuery && slash >= 0 ? normalized.slice(slash + 1) : normalized,
    normalizedQuery: normalized,
  };
}

function normalizeQueryInput(input: {
  query: string;
  root: string;
  configuredRoot: string;
  aliases: string[];
}): { typed: string; normalized: string; rooted: boolean; isAbsolute: boolean } | null {
  const typed = input.query.trim();
  let normalized = typed;
  let rooted = false;
  let isAbsolute = false;
  for (const alias of input.aliases) {
    if (normalized === alias || normalized.startsWith(`${alias}/`)) {
      rooted = true;
      normalized = normalized.slice(alias.length).replace(/^\/+/, "");
      break;
    }
  }
  if (path.isAbsolute(normalized)) {
    isAbsolute = true;
    const browseAbsoluteDirectory = normalized.endsWith("/");
    const absolutePath = path.resolve(normalized);
    let queryRoot: string | null = null;
    if (isPathInsideRoot(input.root, absolutePath)) {
      queryRoot = input.root;
    } else if (isPathInsideRoot(input.configuredRoot, absolutePath)) {
      queryRoot = input.configuredRoot;
    }
    if (!queryRoot) return null;
    rooted = true;
    normalized = normalizeRelativePath(queryRoot, absolutePath);
    if (browseAbsoluteDirectory && normalized !== ".") {
      normalized = `${normalized}/`;
    }
  }
  if (normalized.startsWith("./")) rooted = true;
  normalized = normalized.replace(/^\.\/+/, "").replace(/\/{2,}/g, "/");
  if (normalized === "." && (rooted || typed === ".")) {
    normalized = "";
  }
  return { typed, normalized, rooted, isAbsolute };
}

function isFilesystemRoot(inputPath: string): boolean {
  return path.relative(path.parse(inputPath).root, inputPath) === "";
}

async function resolveDirectory(inputPath: string, signal?: AbortSignal): Promise<string | null> {
  const resolved = await realpath(path.resolve(inputPath), signal).catch(() => null);
  if (!resolved) return null;
  const info = await stat(resolved, signal).catch(() => null);
  return info?.isDirectory() ? resolved : null;
}

async function* readChildren(directory: string, signal?: AbortSignal): AsyncGenerator<ChildEntry> {
  // No stat first: every caller already proved this a directory (or only lists children), and
  // readdir on a non-directory fails to the same empty listing below. One native call saved
  // per directory read.
  // Filesystem timestamps can remain identical across mutations in one clock tick.
  // Only share in-flight reads; completed listings must be read again by later searches.
  const dirents = await readdir(directory, signal).catch(() => [] as Dirent[]);
  const rawEntries = dirents
    .map(toRawChildEntry)
    .filter((entry): entry is RawChildEntry => entry !== null)
    .sort((left, right) => left.name.localeCompare(right.name));

  for (const rawEntry of rawEntries) {
    signal?.throwIfAborted();
    const entry = await resolveChild(directory, rawEntry, signal);
    if (entry) yield entry;
  }
}

function toRawChildEntry(dirent: Dirent): RawChildEntry | null {
  if (dirent.isDirectory()) return { name: dirent.name, kind: "directory" };
  if (dirent.isFile()) return { name: dirent.name, kind: "file" };
  if (dirent.isSymbolicLink()) return { name: dirent.name, kind: "symlink" };
  return null;
}

async function resolveChild(
  directory: string,
  entry: RawChildEntry,
  signal?: AbortSignal,
): Promise<ChildEntry | null> {
  const visiblePath = path.join(directory, entry.name);
  if (entry.kind !== "symlink") {
    return { name: entry.name, resolvedPath: visiblePath, kind: entry.kind, viaSymlink: false };
  }

  const resolvedPath = await realpath(visiblePath, signal).catch(() => null);
  if (!resolvedPath) return null;
  const info = await stat(resolvedPath, signal).catch(() => null);
  const kind = getEntryKind(info);
  return kind ? { name: entry.name, resolvedPath, kind, viaSymlink: true } : null;
}

function getEntryKind(info: Stats | null): DirectorySuggestionKind | null {
  if (info?.isDirectory()) return "directory";
  if (info?.isFile()) return "file";
  return null;
}

function normalizeLimit(limit: number | undefined): number {
  const candidate =
    typeof limit === "number" && Number.isFinite(limit) ? Math.trunc(limit) : DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, candidate));
}

function normalizeRelativePath(root: string, absolutePath: string): string {
  const relative = path.relative(root, absolutePath);
  return relative ? relative.split(path.sep).join("/") : ".";
}

function scoreFuzzySubsequence(query: string, candidate: string): number | null {
  let queryIndex = 0;
  let first = -1;
  let previous = -1;
  let gaps = 0;
  for (let index = 0; index < candidate.length && queryIndex < query.length; index += 1) {
    if (candidate[index] !== query[queryIndex]) continue;
    if (first < 0) first = index;
    if (previous >= 0) gaps += index - previous - 1;
    previous = index;
    queryIndex += 1;
  }
  return queryIndex === query.length && first >= 0 ? first + gaps : null;
}

function sameEntry(left: DirectorySuggestionEntry, right: DirectorySuggestionEntry): boolean {
  return left.path === right.path && left.kind === right.kind;
}
