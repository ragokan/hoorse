// A Markdown preview's link (markdown-preview/index.tsx: AssistantFileLinkResolverProvider with the
// document's folder as `relativePathBase`, and the timeline's classifyLinkTarget): a web address
// opens outside; a path opens the file, resolved next to the document, with an optional `#L12` or
// `#L12-L20` line target. Folder-relative paths throughout.

export type MarkdownLinkTarget =
  | { kind: "web"; url: string }
  | { kind: "file"; path: string; lineStart?: number; lineEnd?: number }
  | { kind: "none" };

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const LINE_FRAGMENT = /^L(\d+)(?:-L?(\d+))?$/i;

/**
 * Joins `relative` onto `base` (folder-relative, or absolute) and resolves `.` and `..`; null when
 * a folder-relative path leaves the folder.
 */
export function joinFolderPath(base: string, relative: string): string | null {
  const absolute = base.startsWith("/");
  const parts = base && base !== "." ? base.split("/").filter(Boolean) : [];
  for (const part of relative.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  if (absolute) return `/${parts.join("/")}`;
  return parts.length ? parts.join("/") : null;
}

export function resolveMarkdownLink(url: string, documentPath: string, folderRoot?: string): MarkdownLinkTarget {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("#")) return { kind: "none" };
  const scheme = SCHEME.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme && scheme !== "file") return { kind: "web", url: trimmed };
  let rest = scheme === "file" ? trimmed.replace(/^file:\/\//i, "") : trimmed;
  let lineStart: number | undefined;
  let lineEnd: number | undefined;
  const hash = rest.indexOf("#");
  if (hash >= 0) {
    const match = LINE_FRAGMENT.exec(rest.slice(hash + 1));
    if (match) {
      lineStart = Number(match[1]);
      lineEnd = match[2] ? Number(match[2]) : undefined;
    }
    rest = rest.slice(0, hash);
  }
  const query = rest.indexOf("?");
  if (query >= 0) rest = rest.slice(0, query);
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // Keep the path as written.
  }
  if (!rest) return { kind: "none" };
  if (rest.startsWith("/")) {
    const root = folderRoot?.replace(/\/+$/, "");
    if (!root || !rest.startsWith(`${root}/`)) return { kind: "file", path: rest, lineStart, lineEnd };
    rest = rest.slice(root.length + 1);
    const path = joinFolderPath(".", rest);
    return path ? { kind: "file", path, lineStart, lineEnd } : { kind: "none" };
  }
  const root = folderRoot?.replace(/\/+$/, "");
  const document = root && documentPath.startsWith(`${root}/`) ? documentPath.slice(root.length + 1) : documentPath;
  const slash = document.lastIndexOf("/");
  const directory = slash > 0 ? document.slice(0, slash) : document.startsWith("/") ? "/" : ".";
  const path = joinFolderPath(directory, rest);
  return path ? { kind: "file", path, lineStart, lineEnd } : { kind: "none" };
}