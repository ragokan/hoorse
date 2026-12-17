import { expect, test } from "bun:test";
import { boardDeps } from "./fixtures";
import { readFolders } from "./folders";

const repos: Record<string, string[]> = {
  "/home/me/acme": ["Acme-Co/acme-web", "acme-co/acme-api"],
  "/home/me/acme/acme-web": ["acme-co/Acme-Web"],
  "/home/me/notes": [],
};

const deps = (over = {}) =>
  boardDeps({
    folderRepos: async (folder) => repos[folder] ?? (await Promise.reject(new Error("unreadable"))),
    ...over,
  });

test("each folder's repositories come back lower-cased, in the order discovery listed them", async () => {
  const answer = await readFolders(deps(), {
    folders: ["/home/me/acme", "/home/me/acme/acme-web", "/home/me/notes"],
  });
  expect(answer).toEqual({
    gh: "ok",
    repos: {
      "/home/me/acme": ["acme-co/acme-web", "acme-co/acme-api"],
      "/home/me/acme/acme-web": ["acme-co/acme-web"],
      "/home/me/notes": [],
    },
  });
});

test("a folder that can't be read, or isn't an absolute path, is left out", async () => {
  const answer = await readFolders(deps(), {
    folders: ["/home/me/gone", "relative/path", "/home/me/notes", "/home/me/notes"],
  });
  expect(answer.repos).toEqual({ "/home/me/notes": [] });
});

test("at most 64 folders are read", async () => {
  const seen: string[] = [];
  const many = Array.from({ length: 80 }, (_, index) => `/folder/${index}`);
  await readFolders(boardDeps({ folderRepos: async (folder) => (seen.push(folder), []) }), {
    folders: many,
  });
  expect(seen).toHaveLength(64);
  expect(new Set(seen).size).toBe(64);
});

test("gh missing or signed out answers its status with no repositories", async () => {
  for (const status of ["missing", "signed-out"] as const)
    expect(
      await readFolders(deps({ ghStatus: async () => status }), { folders: ["/home/me/acme"] }),
    ).toEqual({ gh: status, repos: {} });
});

test("a folder still being scanned when the budget ends is left out; the others answer", async () => {
  const slow = deps({
    folderRepos: async (folder: string) =>
      folder === "/slow" ? new Promise<string[]>(() => {}) : ["a/b"],
  });
  const answer = await readFolders(slow, { folders: ["/fast", "/slow"] }, undefined, 100);
  expect(answer.repos).toEqual({ "/fast": ["a/b"] });
});
