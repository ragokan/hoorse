/** Parsing and canonicalizing GitHub issue and pull-request refs. Pure. */

export interface ParsedRef {
  /** `owner/repo`, case preserved. */
  repo: string;
  number: number;
}

const NAME = "[A-Za-z0-9_.-]+";
const REPO_RE = new RegExp(`^${NAME}/${NAME}$`);
const NUMBER_RE = /^[1-9][0-9]*$/;

function repoSegment(value: string): boolean {
  return /^[A-Za-z0-9_.-]+$/.test(value) && /[A-Za-z0-9]/.test(value) && value !== "..";
}

function repoName(value: string): string | null {
  if (!REPO_RE.test(value)) return null;
  const [owner, repo] = value.split("/") as [string, string];
  if (!repoSegment(owner) || !repoSegment(repo)) return null;
  return `${owner}/${repo}`;
}

function issueNumber(value: string): number | null {
  if (!NUMBER_RE.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= 2_147_483_647 ? number : null;
}

/**
 * `#123` (needs `defaultRepo`), `owner/repo#123`, or a github.com issue/pull URL with or without
 * a scheme, trailing slash, query or fragment. Case is preserved; junk is null.
 */
export function parseRef(input: string, defaultRepo?: string): ParsedRef | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;

  const hash = /^#([1-9][0-9]*)$/.exec(text);
  if (hash) return defaultRepo ? shortRef(defaultRepo, hash[1]!) : null;

  const short = /^([^/#]+)\/([^/#]+)#([1-9][0-9]*)$/.exec(text);
  if (short) return shortRef(`${short[1]}/${short[2]}`, short[3]!);

  return parseUrlRef(text);
}

function shortRef(repo: string, rawNumber: string): ParsedRef | null {
  const name = repoName(repo.trim());
  const number = issueNumber(rawNumber);
  return name && number ? { repo: name, number } : null;
}

function githubPath(text: string): string | null {
  const hasScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text);
  if (hasScheme && !/^https?:\/\//i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  return host === "github.com" || host === "www.github.com" ? url.pathname : null;
}

function parseUrlRef(text: string): ParsedRef | null {
  const path = githubPath(text);
  if (path === null) return null;
  const parts = path.split("/").filter(Boolean);
  if (parts.length !== 4) return null;
  const [owner, repo, kind, rawNumber] = parts as [string, string, string, string];
  const lower = kind.toLowerCase();
  if (lower !== "issues" && lower !== "pull") return null;
  return shortRef(`${owner}/${repo}`, rawNumber);
}

/** The canonical `owner/repo#123` form. */
export function formatRef(repo: string, number: number): string {
  return `${repo}#${number}`;
}

/** Refs compare case-insensitively. */
export function sameRef(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
