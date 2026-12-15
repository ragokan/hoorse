// The fixture host's git: OpenCode's native VCS routes in the daemon's current shape
// (`{ location, data }`, @opencode/client 2.4.2 VcsGetOutput / VcsDiffOutput) with what the app
// reads (`vcs.get`, `vcs.status`, `vcs.diff`). Every repository and patch is synthetic.
// Each folder is a repository on `main` unless a test changes it (`repo`, `update`).

/** A changed file as native VCS reports it. */
export interface FakeVcsFile {
  file: string;
  additions: number;
  deletions: number;
  status: "added" | "deleted" | "modified";
  patch: string;
}

export interface FakeRepo {
  /** "git", or undefined for a folder outside a repository. */
  provider?: string;
  branch: { current?: string; default?: string };
  /** Uncommitted changes (the working diff). */
  working: FakeVcsFile[];
  /** Committed since the base (the committed diff; branch = committed + working). */
  committed: FakeVcsFile[];
  /** `/api/vcs/diff` refuses as too large (the daemon's `too_large`). */
  tooLarge?: boolean;
}

/** A refusal with the daemon's JSON body. */
export class FakeGitError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(typeof body.message === "string" ? body.message : `HTTP ${status}`);
  }
}

function countLines(patch: string) {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+")) additions++;
    else if (line.startsWith("-")) deletions++;
  }
  return { additions, deletions };
}

export function fakeVcsFile(file: string, status: FakeVcsFile["status"], patch: string): FakeVcsFile {
  return { file, status, patch, ...countLines(patch) };
}

const BACKOFF_PATCH =
  "@@ -1,3 +1,4 @@\n export function backoff(attempt: number): number {\n-  return Math.min(30_000, 2 ** attempt * 100);\n+  const base = Math.min(30_000, 2 ** attempt * 100);\n+  return Math.round(Math.random() * base);\n }";
const JITTER_TEST_PATCH = [
  "@@ -0,0 +1,5 @@",
  '+import { expect, test } from "vitest";',
  '+import { backoff } from "../src/dispatch/backoff";',
  "+",
  '+test("backoff stays under the cap", () => expect(backoff(20)).toBeLessThanOrEqual(30_000));',
  "+",
].join("\n");

/** A folder's repository as the fixture starts it: `main` with two uncommitted files. */
export function defaultFakeRepo(): FakeRepo {
  return {
    provider: "git",
    branch: { current: "main", default: "main" },
    working: [fakeVcsFile("src/dispatch/backoff.ts", "modified", BACKOFF_PATCH), fakeVcsFile("test/jitter.test.ts", "added", JITTER_TEST_PATCH)],
    committed: [],
  };
}

export class FakeGit {
  private readonly repos = new Map<string, FakeRepo>();

  constructor(
    private readonly emit: (type: string, directory: string) => void,
    private readonly excluded: (directory: string) => boolean,
  ) {}

  /** The folder's repository (made on first use); mutate it, then `update` to tell subscribers. */
  repo(directory: string): FakeRepo {
    let repo = this.repos.get(directory);
    if (!repo) {
      repo = this.excluded(directory) ? { branch: {}, working: [], committed: [] } : defaultFakeRepo();
      this.repos.set(directory, repo);
    }
    return repo;
  }

  /** Changes a repository and emits `filesystem.changed` at the folder. */
  update(directory: string, change: (repo: FakeRepo) => void) {
    change(this.repo(directory));
    this.emit("filesystem.changed", directory);
  }

  /** Native VCS routes; undefined when the path is not one of them. */
  route(method: string, path: string, query: (key: string) => string | undefined): unknown {
    if (method !== "GET" || (path !== "/api/vcs" && path !== "/api/vcs/diff" && path !== "/api/vcs/status")) return undefined;
    const directory = query("location[directory]") ?? "";
    const location = { directory };
    const repo = this.repo(directory);
    if (path === "/api/vcs") return { location, data: { ...(repo.provider ? { provider: repo.provider } : {}), branch: repo.branch } };
    // `vcs.status`: the working tree's files with their counts, without patches.
    if (path === "/api/vcs/status")
      return { location, data: repo.provider === "git" ? repo.working.map(({ file, additions, deletions, status }) => ({ file, additions, deletions, status })) : [] };
    const mode = query("mode");
    if (mode !== "working" && mode !== "branch" && mode !== "committed")
      throw new FakeGitError(400, { name: "BadRequest", data: { message: `Expected "working" | "branch" | "committed", got ${mode}` } });
    const untracked = query("untracked");
    if (untracked !== undefined && untracked !== "files" && untracked !== "folders")
      throw new FakeGitError(400, { name: "BadRequest", data: { message: `Expected "files" | "folders", got ${untracked}` } });
    const context = query("context");
    if (context !== undefined && !/^\d+$/.test(context))
      throw new FakeGitError(400, { name: "BadRequest", data: { message: `Expected a number of context lines, got ${context}` } });
    if (repo.provider !== "git") return { location, data: [] };
    if (repo.tooLarge) throw Object.assign(new Error("The diff is too large"), { code: "too_large" });
    const rows = mode === "working" ? repo.working : mode === "committed" ? repo.committed : [...repo.committed, ...repo.working];
    return { location, data: rows.map((row) => ({ ...row })) };
  }
}
