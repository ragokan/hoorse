// File links in Markdown: which inline code names a file, and where a pressed file link goes.
// A session's `/command` and `$skill` hints are command-links.ts's. There is no `relativePathBase` (the Files
// preview's).
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import type { HostStore } from "../../../core";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import type { CommandHints } from "./command-links";

export const ASSISTANT_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  "astro", "bash", "c", "cc", "cjs", "cpp", "cs", "css", "cts", "cxx", "env", "fish", "go", "gql", "gradle",
  "graphql", "h", "hpp", "htm", "html", "ini", "java", "js", "json", "jsonc", "jsx", "kt", "kts", "less", "lock",
  "lua", "md", "mdx", "mjs", "mts", "php", "proto", "py", "rb", "rs", "sass", "scss", "sh", "sql", "svelte",
  "swift", "toml", "ts", "tsx", "txt", "vue", "xml", "yaml", "yml", "zsh",
]);

/** utils/path.ts */
function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || value.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(value);
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export interface InlinePathTarget {
  raw: string;
  path: string;
  lineStart?: number;
  lineEnd?: number;
}

interface ParseOptions {
  folderRoot?: string;
  /** Authored links identify a file; only inferred text needs filename heuristics. */
  explicitLink?: boolean;
  /** A Markdown href is percent-encoded; raw path text (inline code) is not. */
  decodeHref?: boolean;
}

type Classification =
  | { kind: "external"; raw: string }
  | { kind: "directFile"; target: InlinePathTarget }
  | { kind: "ambiguousFileCandidate"; target: InlinePathTarget };

const FILE_PROTOCOL = "file:";
const INLINE_LINE_FRAGMENT = /^L([0-9]+)(?:C[0-9]+)?(?:-L?([0-9]+)(?:C[0-9]+)?)?$/i;
const INLINE_COLON_LINE_SUFFIX = /^(.+?):([0-9]+)(?::[0-9]+)?(?:-([0-9]+)(?::[0-9]+)?)?$/;
const INLINE_PAREN_LINE_SUFFIX = /^(.+?)\(([0-9]+)(?:,[0-9]+)?(?:-([0-9]+)(?:,[0-9]+)?)?\)$/;
const INLINE_WORD_LINE_SUFFIX = /^(.+?)\s+lines?\s+([0-9]+)(?:-([0-9]+))?$/i;

function normalizePathToken(value: string): string | null {
  const trimmed = value
    .trim()
    .replace(/^['"`]/, "")
    .replace(/['"`]$/, "");
  if (!trimmed) return null;
  return trimmed.replace(/\\/g, "/");
}

function parseLineFragment(value: string): Pick<InlinePathTarget, "lineStart" | "lineEnd"> | null {
  const rawFragment = value.startsWith("#") ? value.slice(1) : value;
  if (!rawFragment) return { lineStart: undefined, lineEnd: undefined };
  const lineMatch = rawFragment.match(INLINE_LINE_FRAGMENT);
  const lineStart = lineMatch?.[1] ? parseInt(lineMatch[1], 10) : undefined;
  const lineEnd = lineMatch?.[2] ? parseInt(lineMatch[2], 10) : undefined;
  if (
    (lineStart !== undefined && (!Number.isFinite(lineStart) || lineStart <= 0)) ||
    (lineEnd !== undefined && (!Number.isFinite(lineEnd) || lineEnd <= 0)) ||
    (lineStart !== undefined && lineEnd !== undefined && lineEnd < lineStart)
  ) {
    return null;
  }
  return { lineStart, lineEnd };
}

/** `filename:line`, `filename:line:column`, `filename:start-end`, `filename(line)`, `filename lines a-b`. */
function parseInlinePathToken(value: string): InlinePathTarget | null {
  const rawValue = value ?? "";
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  const match =
    trimmed.match(INLINE_COLON_LINE_SUFFIX) ?? trimmed.match(INLINE_PAREN_LINE_SUFFIX) ?? trimmed.match(INLINE_WORD_LINE_SUFFIX);
  if (!match) return null;
  const basePathRaw = match[1]?.trim();
  if (!basePathRaw) return null;
  // Avoid accidentally treating URLs as file paths.
  if (basePathRaw.includes("://")) return null;
  const normalizedPath = normalizePathToken(basePathRaw);
  if (!normalizedPath) return null;
  const lineStart = parseInt(match[2]!, 10);
  if (!Number.isFinite(lineStart) || lineStart <= 0) return null;
  const lineEnd = match[3] ? parseInt(match[3], 10) : undefined;
  if (lineEnd !== undefined && (!Number.isFinite(lineEnd) || lineEnd <= 0 || lineEnd < lineStart)) return null;
  return { raw: rawValue, path: normalizedPath, lineStart, lineEnd };
}

function normalizeFileUrlPath(pathname: string): string | null {
  if (!pathname) return null;
  const decoded = safeDecodeURIComponent(pathname).replace(/\\/g, "/");
  if (!decoded) return null;
  if (/^\/[A-Za-z]:\//.test(decoded)) return decoded.slice(1);
  return decoded;
}

function parseFileProtocolUrl(value: string): InlinePathTarget | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== FILE_PROTOCOL) return null;
  const normalizedPath = normalizeFileUrlPath(parsedUrl.pathname);
  if (!normalizedPath) return null;
  const lines = parseLineFragment(parsedUrl.hash);
  if (!lines) return null;
  return { raw: value, path: normalizedPath, ...lines };
}

function parseAssistantInlinePathLink(value: string, options: Pick<ParseOptions, "decodeHref"> = {}): InlinePathTarget | null {
  const inlinePathTarget = parseInlinePathToken(value);
  if (!inlinePathTarget) return null;
  let pathPart = inlinePathTarget.path;
  if (options.decodeHref) pathPart = safeDecodeURIComponent(pathPart);
  const normalizedPath = normalizePathToken(pathPart);
  if (!normalizedPath || !isAbsolutePath(normalizedPath)) return null;
  return { ...inlinePathTarget, path: normalizedPath };
}

function isExternalHref(value: string): boolean {
  if (value.includes("://")) return !value.toLowerCase().startsWith(`${FILE_PROTOCOL}//`);
  if (parseInlinePathToken(value)) return false;
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) && !/^[A-Za-z]:[\\/]/.test(value);
}

/** Whether `value` names a file (`directFile`), a name to look up in the folder, or something external. */
export function classifyAssistantFileLink(value: string, options: ParseOptions = {}): Classification | null {
  const raw = value ?? "";
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isExternalHref(trimmed)) return { kind: "external", raw };
  if (/\s/.test(trimmed)) return null;
  const target = parseAssistantFileLink(trimmed, options);
  if (!target) return null;
  if (!options.explicitLink && isAmbiguousFolderCandidate(trimmed, target, options)) {
    return { kind: "ambiguousFileCandidate", target };
  }
  return { kind: "directFile", target };
}

function parseAssistantFileLink(value: string, options: ParseOptions = {}): InlinePathTarget | null {
  const fileUrlTarget = parseFileProtocolUrl(value);
  if (fileUrlTarget) return fileUrlTarget;
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (isExternalHref(trimmed)) return null;
  const inlinePathTarget = parseAssistantInlinePathLink(trimmed, options);
  if (inlinePathTarget) return inlinePathTarget;
  const windowsTarget = parseWindowsFileLink(trimmed, value, options);
  if (windowsTarget) return windowsTarget;
  const relativeTarget = parseFolderRelativeFileLink(trimmed, options);
  if (relativeTarget) return relativeTarget;
  if (!isAbsolutePath(trimmed)) return null;
  // Hrefs go through URL parsing so `%`-escapes and `.`/`..` segments normalize before decode. Raw
  // paths must not: `new URL` percent-encodes non-ASCII characters.
  let pathPart: string;
  let hashPart: string;
  if (options.decodeHref) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed, "http://hoorse.invalid");
    } catch {
      return null;
    }
    pathPart = safeDecodeURIComponent(parsedUrl.pathname);
    hashPart = parsedUrl.hash;
  } else {
    const hashIndex = trimmed.indexOf("#");
    pathPart = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
    hashPart = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";
  }
  const normalizedPath = normalizePathToken(pathPart);
  if (!normalizedPath || !isAbsolutePath(normalizedPath)) return null;
  const lines = parseLineFragment(hashPart);
  if (!lines) return null;
  return { raw: value, path: normalizedPath, ...lines };
}

function parseWindowsFileLink(trimmed: string, raw: string, options: Pick<ParseOptions, "decodeHref"> = {}): InlinePathTarget | null {
  const windowsPathMatch = trimmed.match(/^([A-Za-z]:[\\/][^?#]*)(#[^?]+)?$/);
  if (!windowsPathMatch) return null;
  let pathPart = windowsPathMatch[1] ?? "";
  if (options.decodeHref) pathPart = safeDecodeURIComponent(pathPart);
  const normalizedPath = normalizePathToken(pathPart);
  if (!normalizedPath) return null;
  const lines = parseLineFragment(windowsPathMatch[2] ?? "");
  if (!lines) return null;
  return { raw, path: normalizedPath, ...lines };
}

function parseFolderRelativeFileLink(value: string, options: ParseOptions): InlinePathTarget | null {
  const parsed = parseLocalPathParts(value, options);
  if (!parsed || isAbsolutePath(parsed.path)) return null;
  if (isHomeRelativePath(parsed.path)) return { raw: value, path: parsed.path, ...parsed.lines };
  const folderRoot = normalizePathInput(options.folderRoot);
  if (!folderRoot) return null;
  const normalizedPath = resolveRelativePathUnderRoot(parsed.path, folderRoot);
  if (!normalizedPath) return null;
  return { raw: value, path: normalizedPath, ...parsed.lines };
}

function parseLocalPathParts(
  value: string,
  options: Pick<ParseOptions, "decodeHref" | "explicitLink"> = {},
): { path: string; lines: Pick<InlinePathTarget, "lineStart" | "lineEnd"> } | null {
  const normalized = normalizePathToken(value);
  if (!normalized || normalized.includes("?")) return null;
  const hashIndex = normalized.indexOf("#");
  const beforeHash = hashIndex >= 0 ? normalized.slice(0, hashIndex) : normalized;
  const hash = hashIndex >= 0 ? normalized.slice(hashIndex) : "";
  const fragmentLines = parseLineFragment(hash);
  if (!fragmentLines) return null;
  // Split literal line markers before decoding; encoded punctuation belongs to the filename.
  const inlinePathTarget = parseInlinePathToken(beforeHash);
  if (inlinePathTarget) {
    let pathPart = inlinePathTarget.path;
    if (options.decodeHref) pathPart = safeDecodeURIComponent(pathPart);
    if (!options.explicitLink && !isPlausibleAssistantLocalPath(pathPart)) return null;
    return { path: pathPart, lines: { lineStart: inlinePathTarget.lineStart, lineEnd: inlinePathTarget.lineEnd } };
  }
  if (!beforeHash || beforeHash.includes(":")) return null;
  let decodedBeforeHash = beforeHash;
  if (options.decodeHref) decodedBeforeHash = safeDecodeURIComponent(beforeHash);
  const plausiblePath = parseInlinePathToken(decodedBeforeHash)?.path ?? decodedBeforeHash;
  if (!options.explicitLink && !isPlausibleAssistantLocalPath(plausiblePath)) return null;
  return { path: decodedBeforeHash, lines: fragmentLines };
}

function isAllowedAbsolutePath(pathValue: string, folderRoot?: string): boolean {
  const normalizedFolderRoot = normalizePathInput(folderRoot);
  if (!normalizedFolderRoot) return true;
  const comparePath = normalizePathForCompare(pathValue);
  const compareFolderRoot = normalizePathForCompare(normalizedFolderRoot.replace(/\/+$/, "") || "/");
  const comparePrefix = compareFolderRoot === "/" ? "/" : `${compareFolderRoot}/`;
  return comparePath === compareFolderRoot || comparePath.startsWith(comparePrefix);
}

function isHomeRelativePath(pathValue: string): boolean {
  return pathValue === "~" || pathValue.startsWith("~/") || pathValue.startsWith("~\\");
}

function isAmbiguousFolderCandidate(value: string, target: InlinePathTarget, options: ParseOptions = {}): boolean {
  const normalizedFolderRoot = normalizePathInput(options.folderRoot);
  if (!normalizedFolderRoot || !isAllowedAbsolutePath(target.path, normalizedFolderRoot)) return false;
  const parsed = parseLocalPathParts(value, options);
  if (!parsed || isAbsolutePath(parsed.path)) return false;
  return !parsed.path.includes("/");
}

function isPlausibleAssistantLocalPath(pathValue: string): boolean {
  const normalized = normalizePathToken(pathValue);
  if (!normalized) return false;
  if (isAbsolutePath(normalized)) return true;
  if (normalized.startsWith("./") || normalized.startsWith("../") || normalized.startsWith("~/")) return true;
  const segments = normalized.split("/").filter(Boolean);
  const firstSegment = segments[0];
  if (!firstSegment) return false;
  if (segments.length > 1) {
    return !isDomainLikePathSegment(firstSegment) && isPlausibleAssistantFileName(segments[segments.length - 1]);
  }
  return isPlausibleAssistantFileName(firstSegment);
}

function isPlausibleAssistantFileName(fileName: string | undefined): boolean {
  if (!fileName) return false;
  if (fileName.startsWith(".") && fileName.length > 1) return true;
  const lastDot = fileName.lastIndexOf(".");
  if (lastDot < 0) return false;
  return ASSISTANT_FILE_EXTENSIONS.has(fileName.slice(lastDot + 1).toLowerCase());
}

function isDomainLikePathSegment(segment: string): boolean {
  return /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(segment);
}

function resolveRelativePathUnderRoot(pathValue: string, folderRoot: string): string | null {
  const normalizedPath = normalizePathToken(pathValue);
  if (!normalizedPath || isAbsolutePath(normalizedPath)) return null;
  const root = folderRoot.replace(/\/+$/, "") || "/";
  const resolvedSegments: string[] = [];
  for (const segment of normalizedPath.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (resolvedSegments.length === 0) return null;
      resolvedSegments.pop();
      continue;
    }
    resolvedSegments.push(segment);
  }
  if (resolvedSegments.length === 0) return root;
  return root === "/" ? `/${resolvedSegments.join("/")}` : `${root}/${resolvedSegments.join("/")}`;
}

function normalizePathInput(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value
    .trim()
    .replace(/^['"`]/, "")
    .replace(/['"`]$/, "");
  if (!trimmed) return null;
  return trimmed.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
}

function normalizePathForCompare(value: string): string {
  return /^[A-Za-z]:/.test(value) ? value.toLowerCase() : value;
}

// ---- recognition (components/markdown/source.ts) ----

/**
 * The code spans of a text that link (`collectInlineCodePaths`): candidates between consecutive backtick runs
 * of equal length, kept when they name a file (of the folder, or absolute) rather than something external, or a
 * hinted `/command` or `$skill`. Only whole code spans become links, so extra candidates (a fence's backticks) are
 * harmless.
 */
export function collectInlineCodePaths(
  source: string,
  folderRoot?: string,
  hints?: Pick<CommandHints, "names" | "skills"> | null,
  sessionIDs?: ReadonlySet<string>,
): ReadonlySet<string> {
  const paths = new Set<string>();
  if (!source.includes("`")) return paths;
  const previousEnds = new Map<number, number>();
  for (const match of source.matchAll(/`+/g)) {
    const length = match[0].length;
    const previousEnd = previousEnds.get(length);
    previousEnds.set(length, match.index! + length);
    if (previousEnd === undefined) continue;
    let value = source.slice(previousEnd, match.index).replace(/\r\n?|\n/g, " ");
    // CommonMark code spans replace line endings and strip one surrounding space.
    if (value.startsWith(" ") && value.endsWith(" ") && /[^ ]/.test(value)) value = value.slice(1, -1);
    const classification = classifyAssistantFileLink(value, { folderRoot });
    // A code span holding a known session id (or its @session: form) links to that session
    // (linkMetadata's inlineCode alternatives).
    const sessionID = value.replace(/^@session:/, "");
    if (
      (classification && classification.kind !== "external") ||
      (value.startsWith("/") && hints?.names.has(value.slice(1))) ||
      (value.startsWith("$") && hints?.skills.has(value.slice(1))) ||
      (!!sessionIDs?.has(sessionID) && /^ses_[A-Za-z0-9]{26}$/.test(sessionID))
    )
      paths.add(value);
  }
  return paths;
}

/** `linkRecognition.inlineCode`: a whole code span that is a web address, or one of the text's paths. */
const INLINE_CODE_URL = /^https?:\/\/[^\s<>]+$/;

function isLinkedInlineCode(code: string, paths: ReadonlySet<string>): boolean {
  return code.length > 0 && (paths.has(code) || INLINE_CODE_URL.test(code));
}

/** Whether a code span of the text may link (the cheap test before a parse). */
export function mayLinkInlineCode(source: string, paths: ReadonlySet<string>): boolean {
  return paths.size > 0 || /`\s*https?:\/\//.test(source);
}


type LinkMetadata = { urls: Set<string>; authored: Set<string>; mentions: Set<string>; files: Set<string> };
type LinkedBlock = LinkMetadata & { block: TextViewBlock };

function linkMetadata(): LinkMetadata {
  return { urls: new Set(), authored: new Set(), mentions: new Set(), files: new Set() };
}

function includeLinks(into: LinkMetadata, from: LinkMetadata) {
  for (const url of from.urls) into.urls.add(url);
  for (const url of from.authored) into.authored.add(url);
  for (const url of from.mentions) into.mentions.add(url);
  for (const url of from.files) into.files.add(url);
}

/** One renderer keeps linked blocks for the current link context across streaming updates. */
export function createInlineCodeLinker() {
  let context: {
    paths: ReadonlySet<string>;
    pattern: string | null | undefined;
    folder: string | undefined;
    titles: ReadonlyMap<string, string> | undefined;
    blocks: WeakMap<TextViewBlock, LinkedBlock>;
  } | undefined;
  return (
    document: TextViewDocument,
    paths: ReadonlySet<string>,
    pattern?: string | null,
    folder?: string,
    titles?: ReadonlyMap<string, string>,
  ) => {
    if (
      !context || context.pattern !== pattern || context.folder !== folder || context.titles !== titles ||
      context.paths.size !== paths.size || [...paths].some((path) => !context!.paths.has(path))
    ) {
      context = { paths, pattern, folder, titles, blocks: new WeakMap() };
    }
    return linkInlineCode(document, paths, pattern, folder, titles, context.blocks);
  };
}


/**
 * The document with every whole code span that links wrapped in a link to its own text, as the engine's
 * `recognizeTextLinks` does (links stay opaque). The link's code takes the link's color (InlineRenderers.js
 * `CodeRenderer`: `color: "inherit"` under a link). `urls` are those links' targets, `authored` the targets
 * of the document's own links. With a `textPattern` (prose-links.ts `proseTextPattern`: prose paths,
 * extended bare URLs, session and skill mentions), each match in the prose, outside code and links, is a
 * link to itself too (`linkMetadata`'s `text` recognition); `mentions` are their targets. A link whose
 * target resolves to a folder file carries that file's folder-relative path as its title (the source's
 * resolved-path tooltip, source.ts `folderHoverTitle`); `titles` holds paths an async folder lookup
 * resolved for names that needed looking up. `files` are the targets, of every kind of link, that name a file
 * or a name the folder may hold: what that classification found, kept for the link menu.
 */
export function linkInlineCode(
  document: TextViewDocument,
  paths: ReadonlySet<string>,
  textPattern?: string | null,
  folderRoot?: string,
  titles?: ReadonlyMap<string, string>,
  memo = new WeakMap<TextViewBlock, LinkedBlock>(),
): {
  document: TextViewDocument;
  urls: ReadonlySet<string>;
  authored: ReadonlySet<string>;
  mentions: ReadonlySet<string>;
  files: ReadonlySet<string>;
} {
  const pattern = textPattern ? new RegExp(textPattern, "g") : null;
  const fileTitle = (url: string, inlineCode: boolean, metadata: LinkMetadata): string | undefined => {
    const resolved = titles?.get(url);
    if (resolved) {
      metadata.files.add(url);
      return resolved;
    }
    const resolution = inlineCode
      ? classifyForResolution({ href: url, text: url, sourceType: "inline-code" }, folderRoot)
      : classifyForResolution({ href: url, text: url }, folderRoot);
    if (resolution.kind === "file" || resolution.kind === "needsLookup") metadata.files.add(url);
    if (resolution.kind === "file") return formatFileLinkTooltipPath(resolution.target, folderRoot);
    // An external link's title is its address with hidden characters shown (renderers.web.tsx).
    if (resolution.kind === "external") return showHiddenCharacters(url);
    return undefined;
  };
  const inlines = (list: TextViewInline[], metadata: LinkMetadata): TextViewInline[] => {
    let changed = false;
    const out = list.flatMap((inline): TextViewInline | TextViewInline[] => {
      if (inline.type === "link") {
        metadata.authored.add(inline.url);
        if (inline.title !== undefined || !folderRoot) return inline;
        const title = fileTitle(inline.url, false, metadata);
        if (title === undefined) return inline;
        changed = true;
        return { ...inline, title };
      }
      if (inline.type === "text" && pattern) {
        const parts = linkMentions(inline.text, pattern, metadata.mentions, (url) => fileTitle(url, false, metadata));
        if (!parts) return inline;
        changed = true;
        return parts;
      }
      if (inline.type === "code") {
        if (!isLinkedInlineCode(inline.code, paths)) return inline;
        changed = true;
        metadata.urls.add(inline.code);
        const title = fileTitle(inline.code, true, metadata);
        return title ? { type: "link", url: inline.code, title, content: [inline] } : { type: "link", url: inline.code, content: [inline] };
      }
      if (inline.type !== "custom" && "content" in inline && Array.isArray(inline.content)) {
        const content = inlines(inline.content, metadata);
        if (content === inline.content) return inline;
        changed = true;
        return { ...inline, content } as TextViewInline;
      }
      return inline;
    });
    return changed ? out : list;
  };
  const cell = <T extends { content: TextViewInline[] },>(value: T, metadata: LinkMetadata): T => {
    const content = inlines(value.content, metadata);
    return content === value.content ? value : { ...value, content };
  };
  const blocks = (list: TextViewBlock[], metadata: LinkMetadata): TextViewBlock[] => {
    let changed = false;
    const out = list.map((block) => {
      let linked = memo.get(block);
      if (!linked) {
        const links = linkMetadata();
        linked = { ...links, block: transform(block, links) };
        memo.set(block, linked);
      }
      includeLinks(metadata, linked);
      if (linked.block !== block) changed = true;
      return linked.block;
    });
    return changed ? out : list;
  };
  const transform = (block: TextViewBlock, metadata: LinkMetadata): TextViewBlock => {
    switch (block.type) {
      case "paragraph":
      case "heading": {
        const content = inlines(block.content, metadata);
        return content === block.content ? block : { ...block, content };
      }
      case "blockquote": {
        const children = blocks(block.children, metadata);
        return children === block.children ? block : { ...block, children };
      }
      case "details": {
        const summary = inlines(block.summary, metadata);
        const children = blocks(block.children, metadata);
        return summary === block.summary && children === block.children ? block : { ...block, summary, children };
      }
      case "list": {
        let changed = false;
        const items = block.items.map((item) => {
          const children = blocks(item.children, metadata);
          if (children === item.children) return item;
          changed = true;
          return { ...item, children };
        });
        return changed ? { ...block, items } : block;
      }
      case "table": {
        const head = block.head.map((value) => cell(value, metadata));
        const rows = block.rows?.map((row) => row.map((value) => cell(value, metadata)));
        const sameRows = rows === undefined || rows.every((row, rowIndex) => row.every((value, index) => value === block.rows![rowIndex]![index]));
        return head.every((value, index) => value === block.head[index]) && sameRows
          ? block
          : { ...block, head, ...(rows ? { rows } : {}) };
      }
      case "custom": {
        const children = block.children ? blocks(block.children, metadata) : block.children;
        const content = block.content ? inlines(block.content, metadata) : block.content;
        if (children === block.children && content === block.content) return block;
        return { ...block, ...(children ? { children } : {}), ...(content ? { content } : {}) };
      }
      default:
        return block;
    }
  };
  const metadata = linkMetadata();
  const linkedBlocks = blocks(document.blocks, metadata);
  return { document: linkedBlocks === document.blocks ? document : { ...document, blocks: linkedBlocks }, ...metadata };
}

/** A prose text split at the pattern's matches, each a link to itself; null when it has none. */
function linkMentions(
  text: string,
  pattern: RegExp,
  found: Set<string>,
  titleOf: (url: string) => string | undefined,
): TextViewInline[] | null {
  const parts: TextViewInline[] = [];
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (!match[0]) continue;
    if (match.index! > at) parts.push({ type: "text", text: text.slice(at, match.index) });
    const title = titleOf(match[0]);
    parts.push(title ? { type: "link", url: match[0], title, content: [{ type: "text", text: match[0] }] } : { type: "link", url: match[0], content: [{ type: "text", text: match[0] }] });
    found.add(match[0]);
    at = match.index! + match[0].length;
  }
  if (!parts.length) return null;
  if (at < text.length) parts.push({ type: "text", text: text.slice(at) });
  return parts;
}

/**
 * The path a file link's tooltip shows (assistant-file-links/tooltip-path.ts): the target against the
 * folder, with its lines. A folder root shows as ".".
 */
export function formatFileLinkTooltipPath(target: InlinePathTarget, folderRoot: string | undefined): string {
  let result: string;
  if (folderRoot && target.path === folderRoot) result = ".";
  else if (folderRoot && target.path.startsWith(`${folderRoot}/`)) result = target.path.slice(folderRoot.length + 1);
  else result = target.path;
  if (target.lineStart) {
    result += `:${target.lineStart}`;
    if (target.lineEnd && target.lineEnd !== target.lineStart) result += `-${target.lineEnd}`;
  }
  return result;
}

// ---- resolution (resolver.ts) ----

export interface FileLinkSource {
  href: string;
  text?: string;
  sourceType?: "inline-code";
}

export type FileLinkResolution =
  | { kind: "external"; url: string }
  | { kind: "file"; target: InlinePathTarget }
  | { kind: "ignored" }
  | { kind: "needsLookup"; ambiguousQuery: string; token: string; target: InlinePathTarget };

/** Where a pressed link goes (`classifyForResolution`): a file, a name to look up in the folder, a web page, or nowhere. */
export function classifyForResolution(source: FileLinkSource, folderRoot: string | undefined): FileLinkResolution {
  const inlineCode = source.sourceType === "inline-code";
  // Markdown link hrefs are percent-encoded; inline code is a raw path that must not be decoded.
  const token = (inlineCode ? source.text?.trim() || source.href : source.href).trim();
  if (!token) return { kind: "ignored" };
  const classification = classifyAssistantFileLink(token, { folderRoot, decodeHref: !inlineCode, explicitLink: !inlineCode });
  if (!classification) return { kind: "ignored" };
  if (classification.kind === "external") return { kind: "external", url: classification.raw };
  if (classification.kind === "directFile" && !resolvesThroughSuggestions(inlineCode, token, classification.target, folderRoot)) {
    return { kind: "file", target: classification.target };
  }
  const root = folderRoot?.trim();
  if (!root) return { kind: "ignored" };
  return { kind: "needsLookup", ambiguousQuery: ambiguousSuggestionQuery(classification.target, root), token, target: classification.target };
}

function ambiguousSuggestionQuery(target: InlinePathTarget, folderRoot: string): string {
  const normalizedRoot = folderRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedPath = target.path.replace(/\\/g, "/");
  const prefix = `${normalizedRoot}/`;
  if (normalizedPath.startsWith(prefix)) return normalizedPath.slice(prefix.length);
  const lastSlash = normalizedPath.lastIndexOf("/");
  return lastSlash >= 0 ? normalizedPath.slice(lastSlash + 1) : normalizedPath;
}

/** Inline code naming a path inside the folder is looked up there (`shouldResolveDirectFileThroughSuggestions`). */
function resolvesThroughSuggestions(inlineCode: boolean, token: string, target: InlinePathTarget, folderRoot: string | undefined): boolean {
  if (!inlineCode) return false;
  if (isAbsolutePath(token) || token.toLowerCase().startsWith("file://")) return false;
  const root = folderRoot?.trim();
  if (!root) return false;
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
  return target.path.replace(/\\/g, "/").startsWith(`${normalizedRoot}/`);
}

/** The folder has no file for the link: an expected outcome the UI states ("No file found for …"). */
export class UnresolvedFileLinkError extends Error {
  constructor(readonly token: string) {
    super(`No file found for ${token}`);
    this.name = "UnresolvedFileLinkError";
  }
}

/** The folder's files whose path ends with `query` (the daemon's `getDirectorySuggestions`, `matchMode: "suffix"`). */
export type FindFolderFiles = (cwd: string, query: string) => Promise<readonly { path: string; kind: "file" | "directory" }[]>;

/** `fetchDaemonResolution`: the folder's first file whose path ends with the query, as an absolute path. */
export async function lookupFileLink(
  resolution: Extract<FileLinkResolution, { kind: "needsLookup" }>,
  folderRoot: string | undefined,
  find: FindFolderFiles,
): Promise<InlinePathTarget> {
  const root = folderRoot?.trim();
  if (!root) throw new UnresolvedFileLinkError(resolution.token);
  const entries = await find(root, resolution.ambiguousQuery);
  const match = entries.find((entry) => entry.kind === "file");
  if (!match) throw new UnresolvedFileLinkError(resolution.token);
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const child = match.path.replace(/\\/g, "/").replace(/^\/+/, "");
  return { ...resolution.target, path: base ? `${base}/${child}` : child };
}

const FILE_LINK_TITLE_TTL_MS = 60_000;
const FILE_LINK_TITLE_LIMIT = 512;
type HostTitleCache = {
  pending: Map<string, Promise<string | undefined>>;
  settled: Map<string, { title: string | undefined; expiresAt: number }>;
};
const fileLinkTitleCaches = new WeakMap<HostStore, HostTitleCache>();

/** Shares speculative tooltip reads across reply mounts. An explicit link press still looks up the file afresh. */
function lookupFileLinkTitle(
  host: HostStore,
  folder: string,
  url: string,
  resolution: Extract<FileLinkResolution, { kind: "needsLookup" }>,
): Promise<string | undefined> {
  let cache = fileLinkTitleCaches.get(host);
  if (!cache) {
    cache = { pending: new Map(), settled: new Map() };
    fileLinkTitleCaches.set(host, cache);
  }
  const { pending, settled } = cache;
  // The same written URL can be a literal code path or a percent-decoded Markdown href.
  const { lineStart, lineEnd } = resolution.target;
  const key = JSON.stringify([folder, url, resolution.ambiguousQuery, lineStart, lineEnd]);
  const cached = settled.get(key);
  if (cached) {
    settled.delete(key);
    if (cached.expiresAt > Date.now()) {
      settled.set(key, cached);
      return Promise.resolve(cached.title);
    }
  }
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const store = (title: string | undefined) => {
    pending.delete(key);
    settled.set(key, { title, expiresAt: Date.now() + FILE_LINK_TITLE_TTL_MS });
    if (settled.size > FILE_LINK_TITLE_LIMIT) settled.delete(settled.keys().next().value!);
    return title;
  };
  const request = lookupFileLink(resolution, folder, (cwd, query) =>
    host.files.find(cwd, query, { includeFiles: true, includeDirectories: false, matchMode: "suffix", limit: 1 }),
  ).then((target) => store(formatFileLinkTooltipPath(target, folder)), () => store(undefined));
  pending.set(key, request);
  return request;
}

/** A link whose target names a file the folder may hold: its written target and how that classifies. */
export interface FileLinkTitleAsk {
  url: string;
  resolution: Extract<FileLinkResolution, { kind: "needsLookup" }>;
}

/**
 * How long the titles that have landed wait for others to land with them. A reply is linked again for each delivery
 * (its whole document, so each costs as much as the reply is long), so a title per delivery costs the square of its
 * links. A window bounds the deliveries by the time the lookups take, not by their number.
 */
const FILE_LINK_TITLE_BATCH_MS = 100;

/**
 * Looks up the titles of `asks` (`lookupFileLinkTitle`) and hands the ones found to `deliver`: a lookup that found
 * nothing adds none. What landed comes in one delivery, when every lookup has settled or `windowMs` after the first
 * of those that landed, whichever is first; one that takes longer follows in a delivery of its own, and holds no
 * other back. The returned function stops it: nothing more is delivered.
 */
export function lookupFileLinkTitles(
  host: HostStore,
  folder: string,
  asks: readonly FileLinkTitleAsk[],
  deliver: (found: ReadonlyMap<string, string>) => void,
  windowMs = FILE_LINK_TITLE_BATCH_MS,
): () => void {
  let live = true;
  let unsettled = asks.length;
  let landed = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const found = landed;
    landed = new Map();
    if (live && found.size > 0) deliver(found);
  };
  for (const { url, resolution } of asks) {
    void lookupFileLinkTitle(host, folder, url, resolution).then((title) => {
      if (!live) return;
      unsettled--;
      if (title !== undefined) landed.set(url, title);
      if (unsettled === 0) flush();
      else if (landed.size > 0) timer ??= setTimeout(flush, windowMs);
    });
  }
  return () => {
    live = false;
    clearTimeout(timer);
    timer = undefined;
    landed = new Map();
  };
}
