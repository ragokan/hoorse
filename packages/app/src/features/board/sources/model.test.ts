// The Sources form's repositories draft (PLAN-v2 §1.6): the field, suggested rows, switches and scope, and what Save sends.
//   nsh test src/features/board/sources/model.test.ts
import { expect, test } from "nsh/test";
import type { BoardPullsResponse, BoardRepoSource, BoardSourcesInput, BoardSourcesResponse } from "@hoorse/protocol/board";
import type { BoardFailure } from "../api";
import { normalizeRepoInput, repoHint, SourcesModel } from "./model";

const ALL = { assigned: true, authored: true, reviews: true };

function sources(repos: BoardRepoSource[] | null | undefined, rev = 3): BoardSourcesResponse {
  const base = { v: 1 as const, rev, project: "northwind/projects/1", mine: ALL, suggested: null };
  return repos === undefined ? base : { ...base, repos };
}

function pulls(repos: { repo: string; prs: "all" | "mine"; open: number; error?: string }[], derived = true): BoardPullsResponse {
  return {
    gh: "ok",
    login: "octo",
    fetched: 0,
    stale: false,
    derived,
    repos: repos.map((entry) => ({ mine: 0, truncated: false, pulls: [], ...entry })),
  };
}

const classify = (error: unknown): BoardFailure => error as BoardFailure;

async function save(model: SourcesModel): Promise<BoardSourcesInput[]> {
  const sent: BoardSourcesInput[] = [];
  await model.submit(
    async (input, rev) => {
      sent.push(input);
      return sources(input.repos === undefined ? model.savedRepos() : input.repos, rev + 1);
    },
    async () => sources(null),
    classify,
  );
  return sent;
}

test("a repository is owner/name, or any GitHub URL under one", () => {
  expect(normalizeRepoInput(" northwind/api ")).toBe("northwind/api");
  expect(normalizeRepoInput("https://github.com/northwind/api")).toBe("northwind/api");
  expect(normalizeRepoInput("github.com/northwind/api.git")).toBe("northwind/api");
  expect(normalizeRepoInput("https://github.com/Northwind/api-v2/pulls?q=is%3Aopen")).toBe("Northwind/api-v2");
  for (const bad of ["", "northwind", "northwind/api/pulls", "https://gitlab.com/northwind/api", "north wind/api", "-x/api", "northwind/.."])
    expect([bad, normalizeRepoInput(bad)]).toEqual([bad, null]);
});

test("an older host answers no repos key: the group stays hidden and Save never sends repos", async () => {
  const model = new SourcesModel();
  model.seed(sources(undefined));
  expect(model.reposKnown()).toBe(false);
  model.seedDerived(pulls([{ repo: "northwind/api", prs: "all", open: 3 }]));
  expect(model.repoRows()).toEqual([]);
  model.setMine("reviews", false);
  const [input] = await save(model);
  expect(input).toEqual({ project: "northwind/projects/1", mine: { ...ALL, reviews: false } });
  expect("repos" in input!).toBe(false);
});

test("with none saved the derived repositories show as suggested; untouched, Save leaves them unsaved", async () => {
  const model = new SourcesModel();
  model.seed(sources(null));
  model.seedDerived(pulls([{ repo: "northwind/api", prs: "all", open: 13 }, { repo: "aurora/web", prs: "mine", open: 4 }]));
  expect(model.repoRows()).toEqual([
    { repo: "northwind/api", prs: "all", on: true, suggested: true },
    { repo: "aurora/web", prs: "mine", on: true, suggested: true },
  ]);
  expect(model.changed()).toBe(false);
  model.setMine("assigned", false);
  const [input] = await save(model);
  expect("repos" in input!).toBe(false);
});

test("switching off, changing scope and adding save the list; the switched-off one is left out", async () => {
  const model = new SourcesModel();
  model.seed(sources(null));
  model.seedDerived(pulls([{ repo: "northwind/api", prs: "all", open: 13 }, { repo: "aurora/web", prs: "mine", open: 4 }]));
  model.setRepoOn("aurora/web", false);
  model.setRepoScope("northwind/api", "mine");
  model.beginRepo();
  model.setRepoInput("https://github.com/harbor/docs");
  expect(model.addRepo()).toBe(true);
  expect(model.addingRepo()).toBe(false);
  expect(model.changed()).toBe(true);
  // Touched, the list is the user's: no row is marked Suggested any more.
  expect(model.repoRows().some((row) => row.suggested)).toBe(false);
  const [input] = await save(model);
  expect(input!.repos).toEqual([
    { repo: "northwind/api", prs: "mine" },
    { repo: "harbor/docs", prs: "all" },
  ]);
  // The answer seeds the saved list: nothing changed any more.
  expect(model.savedRepos()).toEqual(input!.repos!);
  expect(model.repoRows().every((row) => !row.suggested && row.on)).toBe(true);
  expect(model.changed()).toBe(false);
});

test("a saved list switched off entirely goes back to suggested (null)", async () => {
  const model = new SourcesModel();
  model.seed(sources([{ repo: "northwind/api", prs: "all" }]));
  model.setRepoOn("northwind/api", false);
  const [input] = await save(model);
  expect(input!.repos).toBeNull();
});

test("adding refuses a malformed, repeated or ninth repository with a message, and keeps the field", () => {
  const model = new SourcesModel();
  model.seed(sources(Array.from({ length: 7 }, (_, n) => ({ repo: `northwind/r${n}`, prs: "all" as const }))));
  model.beginRepo();
  model.setRepoInput("northwind");
  expect(model.addRepo()).toBe(false);
  expect(model.repoError()).toBe("Use owner/name or a GitHub repository URL");
  model.setRepoInput("Northwind/R1");
  expect(model.addRepo()).toBe(false);
  expect(model.repoError()).toBe("That repository is listed already");
  model.setRepoInput("northwind/r7");
  expect(model.addRepo()).toBe(true);
  model.beginRepo();
  model.setRepoInput("northwind/r8");
  expect(model.addRepo()).toBe(false);
  expect(model.repoError()).toBe("At most 8 repositories");
  expect(model.repoInput()).toBe("northwind/r8");
});

test("a row's hint comes from the last read, or says the next read checks it", () => {
  const read = pulls(
    [
      { repo: "northwind/api", prs: "all", open: 13 },
      { repo: "aurora/web", prs: "mine", open: 4 },
      { repo: "harbor/gone", prs: "all", open: 0, error: "Not found or no access" },
      { repo: "harbor/cli", prs: "all", open: 0, error: "Not in the Board's owners" },
    ],
    false,
  );
  expect(repoHint({ repo: "Northwind/API", prs: "all" }, read)).toBe("all open PRs · 13 open");
  expect(repoHint({ repo: "aurora/web", prs: "mine" }, read)).toBe("your PRs · 4 open");
  expect(repoHint({ repo: "harbor/gone", prs: "all" }, read)).toBe("Not found or no access");
  expect(repoHint({ repo: "harbor/cli", prs: "all" }, read)).toBe("Not in the Board's owners");
  expect(repoHint({ repo: "aurora/web", prs: "all" }, read)).toBe("all open PRs · checked on the next read");
  expect(repoHint({ repo: "harbor/new", prs: "mine" }, null)).toBe("your PRs · checked on the next read");
});
