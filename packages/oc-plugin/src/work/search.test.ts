import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { clearWorkCache } from "./cache";
import { createFixtureRepo, createPlainFolder, fixtureGit, fixtureRoot } from "./repo-fixtures";
import { createFolderRepos, createWorkSearch, queryNumber, readFolderRepos } from "./search";
import { HASH_SEARCH, type WorkSearchRequest } from "./search-shared";
import { installSearchGh, type FakeItem, type FakeRepo } from "./search-fixtures";
import { WorkStateError } from "./state";

let root: string;
const savedPath = process.env.PATH;
const savedHome = process.env.HOME;

beforeEach(async () => {
  root = await fixtureRoot("work-search-");
  clearWorkCache();
});

afterEach(async () => {
  process.env.PATH = savedPath;
  process.env.HOME = savedHome;
  clearWorkCache();
  await rm(root, { recursive: true, force: true });
});

const github = (slug: string) => `https://github.com/${slug}.git`;

// ---- discovery ----

test("readFolderRepos keeps the GitHub repositories of a folder's checkouts, once each, in path order, within the scan's depth and skips", async () => {
  const folder = join(root, "rendair");
  await createFixtureRepo(folder, "a", { origin: github("acme/a") });
  await createFixtureRepo(folder, "a-copy", { origin: github("Acme/A") });
  await createFixtureRepo(folder, "b", { origin: "git@github.com:acme/b.git" });
  await createFixtureRepo(join(folder, "group"), "c", { origin: github("acme/c") });
  await createFixtureRepo(folder, "lab", { origin: "https://gitlab.com/acme/lab.git" });
  await createFixtureRepo(folder, "local");
  await createFixtureRepo(join(folder, ".hidden"), "h", { origin: github("acme/hidden") });
  await createFixtureRepo(join(folder, "node_modules"), "n", { origin: github("acme/modules") });
  await createFixtureRepo(join(folder, "group", "deeper", "inner"), "leaf", {
    origin: github("acme/deep"),
  });
  expect(await readFolderRepos(folder)).toEqual(["acme/a", "acme/b", "acme/c"]);
});

test("readFolderRepos reads origin first, else the only remote, else none", async () => {
  const folder = join(root, "remotes");
  const both = await createFixtureRepo(folder, "both", { origin: github("acme/origin-one") });
  await fixtureGit(both, "remote", "add", "backup", github("acme/backup"));
  const only = await createFixtureRepo(folder, "only");
  await fixtureGit(only, "remote", "add", "fork", github("acme/fork"));
  const many = await createFixtureRepo(folder, "many");
  await fixtureGit(many, "remote", "add", "one", github("acme/one"));
  await fixtureGit(many, "remote", "add", "two", github("acme/two"));
  // Path order: both, many, only.
  expect(await readFolderRepos(folder)).toEqual(["acme/origin-one", "acme/fork"]);
});

test("a folder inside a work tree is that repository, then the checkouts nested below the folder", async () => {
  const tree = await createFixtureRepo(root, "tree", { origin: github("acme/tree") });
  await createFixtureRepo(join(tree, "vendor"), "inner", { origin: github("acme/inner") });
  await mkdir(join(tree, "src"), { recursive: true });
  expect(await readFolderRepos(tree)).toEqual(["acme/tree", "acme/inner"]);
  // Below the folder only: `src` holds no checkout.
  expect(await readFolderRepos(join(tree, "src"))).toEqual(["acme/tree"]);
});

test("a wrapper work tree with no GitHub remote of its own reads the nested checkouts' repositories", async () => {
  const wrapper = await createFixtureRepo(root, "wrapper");
  await createFixtureRepo(wrapper, "product", { origin: github("acme/product") });
  expect(await readFolderRepos(wrapper)).toEqual(["acme/product"]);
});

test("a plain folder, a missing one and the home directory hold no repositories", async () => {
  expect(await readFolderRepos(await createPlainFolder(root))).toEqual([]);
  expect(await readFolderRepos(join(root, "missing"))).toEqual([]);
  expect(await readFolderRepos("")).toEqual([]);
  const home = join(root, "home");
  await createFixtureRepo(home, "mine", { origin: github("acme/mine") });
  process.env.HOME = home;
  expect(await readFolderRepos(home)).toEqual([]);
  expect(await readFolderRepos(root)).toEqual([]);
});

test("a folder's repositories are read once, kept for the lifetime, then refreshed in the background", async () => {
  let now = 1_000;
  const reads: string[] = [];
  let answer: string[] = ["acme/a"];
  let release: (() => void) | undefined;
  let hold: Promise<void> | undefined;
  const repos = createFolderRepos({
    now: () => now,
    ttlMs: 60_000,
    read: async (folder) => {
      reads.push(folder);
      await hold;
      return answer;
    },
  });
  // Two callers share the one first read, which they wait for.
  const folder = join(root, "kept");
  const [one, two] = await Promise.all([repos(folder), repos(folder)]);
  expect(one).toEqual(["acme/a"]);
  expect(two).toEqual(["acme/a"]);
  expect(reads).toHaveLength(1);
  // Inside the lifetime nothing is read.
  now += 59_000;
  answer = ["acme/b"];
  expect(await repos(folder)).toEqual(["acme/a"]);
  expect(reads).toHaveLength(1);
  // After it the old list answers at once and one refresh runs, which later callers do not repeat.
  now += 2_000;
  hold = new Promise((done) => (release = done));
  expect(await repos(folder)).toEqual(["acme/a"]);
  expect(await repos(folder)).toEqual(["acme/a"]);
  expect(reads).toHaveLength(2);
  release?.();
  await Bun.sleep(10);
  expect(await repos(folder)).toEqual(["acme/b"]);
  expect(reads).toHaveLength(2);
  // Another folder is its own entry.
  expect(await repos(join(root, "other"))).toEqual(["acme/b"]);
  expect(reads).toHaveLength(3);
});

test("a failed first read is not kept, and a failed refresh keeps the list", async () => {
  let now = 0;
  let fail = true;
  let reads = 0;
  const repos = createFolderRepos({
    now: () => now,
    ttlMs: 1_000,
    read: async () => {
      reads++;
      if (fail) throw new Error("scan failed");
      return ["acme/a"];
    },
  });
  await expect(repos(root)).rejects.toThrow("scan failed");
  fail = false;
  expect(await repos(root)).toEqual(["acme/a"]);
  expect(reads).toBe(2);
  fail = true;
  now += 2_000;
  expect(await repos(root)).toEqual(["acme/a"]);
  await Bun.sleep(10);
  expect(reads).toBe(3);
  expect(await repos(root)).toEqual(["acme/a"]);
});

// ---- search ----

const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}T10:00:00Z`;
const item = (
  number: number,
  title: string,
  createdAt: string,
  rest: Partial<FakeItem> = {},
): FakeItem => ({
  number,
  kind: "issue",
  title,
  createdAt,
  ...rest,
});

const WIDGET: FakeRepo = {
  name: "acme/widget",
  items: [
    item(670, "Login fails on Safari", day(1)),
    item(671, "Composer hash menu", day(2)),
    item(672, "Support #triggers", day(3), { kind: "pr" }),
    item(673, "Old design question", day(4), { kind: "pr", state: "draft" }),
    item(12, "Ancient bug", day(5), { state: "closed" }),
    item(674, "Fixed already", day(6), { state: "closed" }),
    item(675, "Shipped", day(7), { kind: "pr", state: "merged" }),
  ],
};
const GADGET: FakeRepo = {
  name: "acme/gadget",
  items: [
    item(5, "Gadget login page", day(10)),
    item(6, "Gadget crash", day(11), { kind: "pr" }),
    item(671, "Same number, other repo", day(12)),
  ],
};

function searcher(options: {
  gh: ReturnType<typeof installSearchGh>;
  repos: string[];
  ghStatus?: "ok" | "missing" | "signed-out";
  searchBudgetMs?: number;
  resolveBudgetMs?: number;
}) {
  process.env.PATH = options.gh.env.PATH;
  let discovered = 0;
  const folders: string[] = [];
  const api = createWorkSearch({
    ownService: async () => ({
      session: {
        get: async ({ sessionID }) => {
          if (sessionID !== "ses_a") throw { _tag: "SessionNotFoundError" };
          return { id: sessionID, location: { directory: root } };
        },
      },
    }),
    ghStatus: async () => options.ghStatus ?? "ok",
    repos: async (folder) => {
      discovered++;
      folders.push(folder);
      return options.repos;
    },
    searchBudgetMs: options.searchBudgetMs,
    resolveBudgetMs: options.resolveBudgetMs,
  });
  return {
    ...api,
    discovered: () => discovered,
    folders: () => folders,
    find: (query: string) => api.search({ sessionID: "ses_a", query }),
  };
}

const numbers = (items: { number: number }[]) => items.map((entry) => entry.number);

test("search lists the newest open issues and pull requests of every repository first, with their kind, state and URL", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET, GADGET]);
  const api = searcher({ gh, repos: ["acme/widget", "acme/gadget"] });
  const answer = await api.find("");
  expect(answer).toMatchObject({ gh: "ok", repos: 2, searched: 2, failed: 0 });
  expect(answer.items.map((entry) => `${entry.repo}#${entry.number}`)).toEqual([
    "acme/gadget#671",
    "acme/gadget#6",
    "acme/gadget#5",
    "acme/widget#673",
    "acme/widget#672",
    "acme/widget#671",
    "acme/widget#670",
  ]);
  expect(answer.items[1]).toEqual({
    repo: "acme/gadget",
    number: 6,
    kind: "pr",
    state: "open",
    title: "Gadget crash",
    url: "https://github.com/acme/gadget/pull/6",
  });
  expect(answer.items[3]).toMatchObject({ kind: "pr", state: "draft" });
  // One list read per repository, and no read of a single number.
  expect(gh.lists()).toHaveLength(2);
  expect(gh.refs()).toHaveLength(0);
});

test("digits match a number's start and words match the title, case-insensitively", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET, GADGET]);
  const api = searcher({ gh, repos: ["acme/widget", "acme/gadget"] });
  expect(numbers((await api.find("67")).items)).toEqual([671, 673, 672, 671, 670]);
  expect(numbers((await api.find("LOGIN")).items)).toEqual([5, 670]);
  expect((await api.find("login")).items.map((entry) => entry.repo)).toEqual([
    "acme/gadget",
    "acme/widget",
  ]);
  // A word reads no number: `#triggers` finds the title, not a number.
  expect(numbers((await api.find("triggers")).items)).toEqual([672]);
  expect((await api.find("zzz")).items).toEqual([]);
  // The lists were read once for all of that.
  expect(gh.lists()).toHaveLength(2);
});

test("a number typed whole that is not in the open lists is read on its own: a closed one, and an old open one", async () => {
  const old = item(9, "Old but open", "2025-01-01T00:00:00Z");
  const gh = installSearchGh(join(root, "bin"), [
    {
      ...WIDGET,
      items: [
        ...WIDGET.items,
        old,
        ...Array.from({ length: 60 }, (_, index) =>
          item(
            100 + index,
            `Filler ${index}`,
            `2026-11-${String((index % 28) + 1).padStart(2, "0")}T00:00:00Z`,
          ),
        ),
      ],
    },
  ]);
  const api = searcher({ gh, repos: ["acme/widget"] });
  const closed = await api.find("674");
  expect(closed.items).toEqual([
    {
      repo: "acme/widget",
      number: 674,
      kind: "issue",
      state: "closed",
      title: "Fixed already",
      url: "https://github.com/acme/widget/issues/674",
    },
  ]);
  const merged = await api.find("675");
  expect(merged.items[0]).toMatchObject({ number: 675, kind: "pr", state: "merged" });
  // The list holds only the 50 newest of each kind: #9 is beyond it, and found by its own read.
  expect((await api.find("9")).items[0]).toMatchObject({
    number: 9,
    title: "Old but open",
    state: "open",
  });
  expect(gh.refs().length).toBeGreaterThanOrEqual(3);
});

test("the exact number sorts first, and a number the list holds is not read again", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET]);
  const api = searcher({ gh, repos: ["acme/widget"] });
  expect(numbers((await api.find("671")).items)).toEqual([671]);
  expect(gh.refs()).toHaveLength(0);
  expect(numbers((await api.find("67")).items)).toEqual([673, 672, 671, 670]);
  // #67 does not exist here (closed or not), and no read of it ran for a number above the repo's newest.
  expect(await api.find("67")).toMatchObject({ failed: 0 });
});

test("a number above the repository's newest is not read; one that no repository has is simply absent", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET, GADGET]);
  const api = searcher({ gh, repos: ["acme/widget", "acme/gadget"] });
  expect((await api.find("9999")).items).toEqual([]);
  expect(gh.refs()).toHaveLength(0);
  // #8 is below both newests but exists in neither: read in each, answered "none", and cached.
  expect((await api.find("8")).items).toEqual([]);
  expect(gh.refs()).toHaveLength(2);
  expect((await api.find("8")).items).toEqual([]);
  expect(gh.refs()).toHaveLength(2);
  // Leading zeros, zero and long digit runs are never read as a number.
  for (const query of ["0", "007", "12345678"]) expect((await api.find(query)).items).toEqual([]);
  expect(gh.refs()).toHaveLength(2);
});

test("queryNumber takes digits without a leading zero, up to the longest number", () => {
  expect(queryNumber("671")).toBe(671);
  expect(queryNumber("1")).toBe(1);
  expect(queryNumber("9999999")).toBe(9_999_999);
  for (const query of ["", "0", "007", "12345678", "6a", "-1", "1.5"])
    expect(queryNumber(query)).toBeUndefined();
});

test("a repository that cannot be read is counted and adds nothing; the others still answer", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET, { ...GADGET, fail: true }]);
  const api = searcher({ gh, repos: ["acme/widget", "acme/gadget"] });
  const answer = await api.find("");
  expect(answer).toMatchObject({ repos: 2, searched: 2, failed: 1 });
  expect(new Set(answer.items.map((entry) => entry.repo))).toEqual(new Set(["acme/widget"]));
  // A repository the token cannot see answers the same way.
  const unknown = await searcher({ gh, repos: ["acme/private"] }).find("");
  expect(unknown).toMatchObject({ repos: 1, searched: 1, failed: 1, items: [] });
});

test("gh missing or signed out answers its status without scanning the folder or running gh", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET]);
  for (const status of ["missing", "signed-out"] as const) {
    const api = searcher({ gh, repos: ["acme/widget"], ghStatus: status });
    expect(await api.find("")).toEqual({ gh: status, repos: 0, searched: 0, failed: 0, items: [] });
    expect(await api.resolve({ sessionID: "ses_a", numbers: [671] })).toEqual({
      gh: status,
      repos: 0,
      complete: false,
      refs: {},
    });
    expect(api.discovered()).toBe(0);
  }
  expect(gh.calls()).toEqual([]);
});

test("a folder with no GitHub repository answers ok with none, and an unknown session is a policy error", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET]);
  const api = searcher({ gh, repos: [] });
  expect(await api.find("")).toEqual({ gh: "ok", repos: 0, searched: 0, failed: 0, items: [] });
  expect(gh.calls()).toEqual([]);
  await expect(api.search({ sessionID: "ses_missing", query: "" })).rejects.toBeInstanceOf(
    WorkStateError,
  );
});

test("a folder of the host is searched with no session, as the session's folder is; a relative folder reads nothing", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET]);
  const api = searcher({ gh, repos: ["acme/widget"] });
  const bySession = await api.find("");
  expect(bySession.items.length).toBeGreaterThan(0);
  expect(await api.search({ folder: root, query: "" })).toEqual(bySession);
  expect(api.folders()).toEqual([root, root]);
  expect(await api.search({ folder: "relative/dir", query: "" })).toEqual({
    gh: "ok",
    repos: 0,
    searched: 0,
    failed: 0,
    items: [],
  });
  expect(api.folders()).toEqual([root, root]);
  // Neither a session nor a folder: nothing to read.
  const unscoped: WorkSearchRequest = JSON.parse('{"query":""}');
  await expect(api.search(unscoped)).rejects.toBeInstanceOf(WorkStateError);
});

test("at most 24 repositories are read, and the answer says how many there were", async () => {
  const repos = Array.from({ length: 30 }, (_, index): FakeRepo => ({
    name: `acme/r${String(index).padStart(2, "0")}`,
    items: [item(index + 1, `Item ${index}`, day(index + 1))],
  }));
  const gh = installSearchGh(join(root, "bin"), repos);
  const api = searcher({ gh, repos: repos.map((repo) => repo.name) });
  const answer = await api.find("");
  expect(answer).toMatchObject({ repos: 30, searched: HASH_SEARCH.maxRepos, failed: 0 });
  expect(gh.lists()).toHaveLength(HASH_SEARCH.maxRepos);
  expect(answer.items).toHaveLength(
    HASH_SEARCH.maxItems > HASH_SEARCH.maxRepos ? HASH_SEARCH.maxRepos : HASH_SEARCH.maxItems,
  );
  // The ones past the cap are the last by path.
  expect(answer.items.some((entry) => entry.repo === "acme/r29")).toBe(false);
});

test("a long list is cut to 30 rows", async () => {
  const many: FakeRepo = {
    name: "acme/big",
    items: Array.from({ length: 80 }, (_, index) =>
      item(
        index + 1,
        `Bug ${index}`,
        `2026-10-${String((index % 28) + 1).padStart(2, "0")}T${String(index % 24).padStart(2, "0")}:00:00Z`,
      ),
    ),
  };
  const gh = installSearchGh(join(root, "bin"), [many]);
  const answer = await searcher({ gh, repos: ["acme/big"] }).find("bug");
  expect(answer.items).toHaveLength(HASH_SEARCH.maxItems);
});

test("a slow repository does not hold the answer past the budget: the others answer and it counts as failed", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET, { ...GADGET, delayMs: 1_500 }]);
  const api = searcher({ gh, repos: ["acme/widget", "acme/gadget"], searchBudgetMs: 400 });
  const started = Date.now();
  const answer = await api.find("");
  expect(Date.now() - started).toBeLessThan(1_200);
  expect(answer).toMatchObject({ searched: 2, failed: 1 });
  expect(new Set(answer.items.map((entry) => entry.repo))).toEqual(new Set(["acme/widget"]));
});

test("a cancelled search stops waiting and a later one reuses the read that was in flight", async () => {
  const gh = installSearchGh(join(root, "bin"), [{ ...WIDGET, delayMs: 500 }]);
  const api = searcher({ gh, repos: ["acme/widget"] });
  const controller = new AbortController();
  const first = api.search({ sessionID: "ses_a", query: "6" }, controller.signal);
  await Bun.sleep(100);
  controller.abort();
  const second = await api.search({ sessionID: "ses_a", query: "67" });
  await first.catch(() => {});
  expect(numbers(second.items)).toEqual([673, 672, 671, 670]);
  expect(gh.lists()).toHaveLength(1);
});

// ---- resolve ----

test("resolve names the repositories that have a number: one is a link, two are ambiguous, none is nothing", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET, GADGET]);
  const api = searcher({ gh, repos: ["acme/widget", "acme/gadget"] });
  const answer = await api.resolve({ sessionID: "ses_a", numbers: [671, 5, 674, 8, 9999] });
  expect(answer).toMatchObject({ gh: "ok", repos: 2, complete: true });
  expect(Object.keys(answer.refs).sort()).toEqual(["5", "671", "674"]);
  expect(answer.refs["671"].map((entry) => entry.repo)).toEqual(["acme/gadget", "acme/widget"]);
  expect(answer.refs["5"]).toEqual([
    {
      repo: "acme/gadget",
      number: 5,
      kind: "issue",
      state: "open",
      title: "Gadget login page",
      url: "https://github.com/acme/gadget/issues/5",
    },
  ]);
  expect(answer.refs["674"]).toMatchObject([{ repo: "acme/widget", state: "closed" }]);
});

test("resolve answers from a list the search already read, and reads only what the lists cannot say", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET, GADGET]);
  const api = searcher({ gh, repos: ["acme/widget", "acme/gadget"] });
  await api.find("");
  const lists = gh.lists().length;
  await api.resolve({ sessionID: "ses_a", numbers: [671, 9999] });
  expect(gh.lists()).toHaveLength(lists);
  // #671 is an open item in both lists; #9999 is above both repositories' newest.
  expect(gh.refs()).toHaveLength(0);
  // #5 is in gadget's list but below widget's newest, which only a read can say; #674 is closed in widget
  // and above gadget's newest, so gadget is not read for it.
  await api.resolve({ sessionID: "ses_a", numbers: [5, 674] });
  expect(gh.refs()).toHaveLength(2);
});

test("resolve is not complete when a read failed, the cap skipped a repository or the number list was cut", async () => {
  const gh = installSearchGh(join(root, "bin"), [WIDGET, { ...GADGET, fail: true }]);
  const partial = await searcher({ gh, repos: ["acme/widget", "acme/gadget"] }).resolve({
    sessionID: "ses_a",
    numbers: [674],
  });
  expect(partial).toMatchObject({ complete: false });
  expect(partial.refs["674"]).toHaveLength(1);

  const names = Array.from({ length: 26 }, (_, index) => `acme/r${index}`);
  const wide = await searcher({
    gh: installSearchGh(
      join(root, "bin2"),
      names.map((name): FakeRepo => ({ name, items: [item(3, "Three", day(1))] })),
    ),
    repos: names,
  }).resolve({ sessionID: "ses_a", numbers: [3] });
  expect(wide).toMatchObject({ repos: 26, complete: false });
  expect(wide.refs["3"]).toHaveLength(HASH_SEARCH.maxRepos);
});

test("resolve drops what is not a number, repeats nothing and reads at most 8", async () => {
  const gh = installSearchGh(join(root, "bin"), [
    {
      name: "acme/widget",
      items: Array.from({ length: 12 }, (_, index) =>
        item(index + 1, `T${index + 1}`, day(index + 1), { state: "closed" }),
      ),
    },
  ]);
  const api = searcher({ gh, repos: ["acme/widget"] });
  const answer = await api.resolve({
    sessionID: "ses_a",
    numbers: [3, 3, 0, -4, 1.5, 12_345_678, 1, 2, 4, 5, 6, 7, 8, 9, 10],
  });
  expect(Object.keys(answer.refs).sort((a, b) => Number(a) - Number(b))).toEqual([
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
  ]);
  expect(gh.refs()).toHaveLength(8);
  expect(answer.complete).toBe(true);
});
