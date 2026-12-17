// A data-driven fake `gh` for the composer's `#` search tests: it answers the open-list query and the
// single-number query from a repository table, the way GitHub's GraphQL API does, and records every call.
// The table is read on each call, so a test can change it between calls.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeItem {
  number: number;
  kind: "issue" | "pr";
  title: string;
  /** Default "open". */
  state?: "open" | "draft" | "closed" | "merged";
  /** ISO time; items are newest by this. */
  createdAt: string;
}

export interface FakeRepo {
  /** `owner/repo` as GitHub spells it. */
  name: string;
  items: FakeItem[];
  /** Every read of this repository fails with a 502. */
  fail?: boolean;
  delayMs?: number;
}

export interface SearchGh {
  /** The folder holding the fake `gh` executable. */
  path: string;
  env: { PATH: string };
  set(repos: FakeRepo[]): void;
  /** Every invocation's arguments, in order. */
  calls(): string[][];
  /** The calls that read an open list, and the calls that read one number. */
  lists(): string[][];
  refs(): string[][];
}

const SCRIPT = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
const [dataFile, callsFile, auth] = process.argv.slice(2, 5);
const args = process.argv.slice(5);
appendFileSync(callsFile, JSON.stringify(args) + "\n");
const fail = (stderr, stdout = "") => {
  if (stdout) process.stdout.write(stdout);
  process.stderr.write(stderr + "\n");
  process.exit(1);
};
if (args[0] === "auth") {
  if (auth === "signed-out") fail("You are not logged in to github.com. Run gh auth login");
  process.stdout.write("Logged in to github.com\n");
  process.exit(0);
}
const get = (flag, key) => {
  for (let i = 0; i < args.length - 1; i++)
    if (args[i] === flag && args[i + 1].startsWith(key + "=")) return args[i + 1].slice(key.length + 1);
  return undefined;
};
const query = get("-f", "query") ?? "";
const slug = (get("-f", "owner") + "/" + get("-f", "name")).toLowerCase();
const repo = JSON.parse(readFileSync(dataFile, "utf8")).find((entry) => entry.name.toLowerCase() === slug);
if (!repo) fail("gh: Could not resolve to a Repository with the name '" + slug + "'.");
if (repo.fail) fail("HTTP 502: Bad Gateway");
if (repo.delayMs) await new Promise((done) => setTimeout(done, repo.delayMs));
const state = (item) => item.state ?? "open";
const byNewest = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.number - a.number);
const url = (item) => "https://github.com/" + repo.name + (item.kind === "pr" ? "/pull/" : "/issues/") + item.number;
if (query.includes("HashList")) {
  const n = Number(get("-F", "n"));
  const open = repo.items.filter((item) => state(item) === "open" || state(item) === "draft").sort(byNewest);
  const node = (item) => ({ number: item.number, title: item.title, url: url(item), isDraft: state(item) === "draft", createdAt: item.createdAt });
  const newest = (kind) => ({ nodes: repo.items.filter((item) => item.kind === kind).sort(byNewest).slice(0, 1).map((item) => ({ number: item.number })) });
  process.stdout.write(JSON.stringify({ data: { repository: {
    nameWithOwner: repo.name,
    issues: { nodes: open.filter((item) => item.kind === "issue").slice(0, n).map(node) },
    pullRequests: { nodes: open.filter((item) => item.kind === "pr").slice(0, n).map(node) },
    newestIssue: newest("issue"),
    newestPull: newest("pr"),
  } } }));
  process.exit(0);
}
const number = Number(get("-F", "number"));
const item = repo.items.find((entry) => entry.number === number);
if (!item) fail("gh: Could not resolve to an issue or pull request with the number of " + number + ". (repository.issueOrPullRequest)",
  JSON.stringify({ data: { repository: { nameWithOwner: repo.name, issueOrPullRequest: null } }, errors: [{ message: "Could not resolve to an issue or pull request with the number of " + number + "." }] }));
const s = state(item);
process.stdout.write(JSON.stringify({ data: { repository: { nameWithOwner: repo.name, issueOrPullRequest: {
  __typename: item.kind === "pr" ? "PullRequest" : "Issue",
  title: item.title,
  url: url(item),
  state: s === "merged" ? "MERGED" : s === "closed" ? "CLOSED" : "OPEN",
  isDraft: s === "draft",
  merged: s === "merged",
} } } }));
`;

function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

/** Write an executable `gh` into `dir` that answers from `repos`. `auth: "signed-out"` makes `gh auth status` fail. */
export function installSearchGh(
  dir: string,
  repos: FakeRepo[],
  options: { auth?: "ok" | "signed-out" } = {},
): SearchGh {
  mkdirSync(dir, { recursive: true });
  const dataFile = join(dir, ".search-gh-data.json");
  const callsFile = join(dir, ".search-gh-calls.jsonl");
  const scriptFile = join(dir, ".search-gh.mjs");
  rmSync(callsFile, { force: true });
  writeFileSync(dataFile, JSON.stringify(repos));
  writeFileSync(scriptFile, SCRIPT);
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptFile)} ${shellQuote(dataFile)} ${shellQuote(callsFile)} ${options.auth ?? "ok"} "$@"\n`,
  );
  chmodSync(gh, 0o755);
  const calls = (): string[][] => {
    try {
      return readFileSync(callsFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]);
    } catch {
      return [];
    }
  };
  const reading = (word: string) => () =>
    calls().filter((call) => call.some((arg) => arg.startsWith("query=") && arg.includes(word)));
  return {
    path: dir,
    env: { PATH: `${dir}:${process.env.PATH ?? ""}` },
    set: (next) => writeFileSync(dataFile, JSON.stringify(next)),
    calls,
    lists: reading("HashList"),
    refs: reading("WorkRef"),
  };
}
