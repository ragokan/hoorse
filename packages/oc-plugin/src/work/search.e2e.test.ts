import { afterEach, expect, test } from "bun:test";
import { object, string } from "../delegation/values.js";
import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { requests, improvedPlugin } from "../../test-utils/fixtures";
import { startOpenCode, type OpenCodeService } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { createFixtureRepo, createPlainFolder, fixtureRoot } from "./repo-fixtures";
import { installSearchGh, type FakeRepo } from "./search-fixtures";

const roots: string[] = [];
const services: OpenCodeService[] = [];
const models: ReturnType<typeof startFakeModel>[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) await service.stop();
  for (const model of models.splice(0)) await model.stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function scratch(prefix: string) {
  const root = await fixtureRoot(prefix);
  roots.push(root);
  return root;
}

async function serviceWith(path: string): Promise<OpenCodeService> {
  const model = startFakeModel({ turns: [{ text: "ok" }] });
  models.push(model);
  const service = await startOpenCode({
    config: model.config,
    plugins: [improvedPlugin],
    plain: { env: { PATH: path } },
  });
  services.push(service);
  return service;
}

const item = (
  number: number,
  title: string,
  day: number,
  rest: Partial<FakeRepo["items"][number]> = {},
) => ({
  number,
  kind: "issue" as const,
  title,
  createdAt: `2026-12-${String(day).padStart(2, "0")}T10:00:00Z`,
  ...rest,
});

const REPOS: FakeRepo[] = [
  {
    name: "rendair-ai/rendair-next-v1",
    items: [
      item(670, "Login fails on Safari", 1),
      item(671, "Composer hash menu", 2),
      item(672, "Open the list", 3, { kind: "pr" }),
      item(600, "Closed long ago", 4, { state: "closed" }),
    ],
  },
  {
    name: "rendair-ai/rendair-api",
    items: [item(14, "Rate limits", 5), item(671, "Same number", 6)],
  },
];

async function checkoutsFolder(service: OpenCodeService) {
  const folder = join(service.root, "rendair");
  await createFixtureRepo(folder, "next", {
    origin: "https://github.com/rendair-ai/rendair-next-v1.git",
  });
  await createFixtureRepo(folder, "api", { origin: "git@github.com:rendair-ai/rendair-api.git" });
  await createFixtureRepo(folder, "scratch");
  return folder;
}

test("work.search and work.resolve answer over the real RPC path: repositories found in the folder, one list read each, cached", async () => {
  const root = await scratch("work-search-e2e-");
  const gh = installSearchGh(join(root, "bin"), REPOS);
  const service = await serviceWith(gh.env.PATH);
  const folder = await checkoutsFolder(service);
  const session = await service.client.session.create({ location: { directory: folder } });
  const api = requests(service);
  async function search(query: string) {
    const reply = object(await api.rpc(folder, "work.search", { sessionID: session.id, query }));
    if (!Array.isArray(reply.items)) throw new Error("Missing search items");
    return { ...reply, items: reply.items.map(object) };
  }

  const all = await search("");
  expect(all).toMatchObject({ gh: "ok", repos: 2, searched: 2, failed: 0 });
  expect(
    all.items.map((entry) => {
      if (typeof entry.number !== "number") throw new Error("Missing item number");
      return `${string(entry.repo, "repository")}#${entry.number}`;
    }),
  ).toEqual([
    "rendair-ai/rendair-api#671",
    "rendair-ai/rendair-api#14",
    "rendair-ai/rendair-next-v1#672",
    "rendair-ai/rendair-next-v1#671",
    "rendair-ai/rendair-next-v1#670",
  ]);
  expect(all.items[2]).toMatchObject({
    kind: "pr",
    url: "https://github.com/rendair-ai/rendair-next-v1/pull/672",
  });
  // A New session draft has no session: the folder itself is read, with the same answer.
  expect(await api.rpc(folder, "work.search", { folder, query: "" })).toEqual(all);
  expect((await search("67")).items.map((entry) => entry.number)).toEqual([671, 672, 671, 670]);
  expect((await search("hash")).items.map((entry) => entry.title)).toEqual(["Composer hash menu"]);
  // A closed number typed whole is read on its own. A number read in a repository that has none is
  // an answer too: #67 was read in both repositories above, #600 in both here, and the cache keeps all four.
  expect((await search("600")).items).toMatchObject([{ number: 600, state: "closed" }]);
  expect(gh.lists()).toHaveLength(2);
  expect(gh.refs()).toHaveLength(4);
  expect((await search("600")).items).toHaveLength(1);
  expect(gh.refs()).toHaveLength(4);

  const resolved = object(
    await api.rpc(folder, "work.resolve", {
      sessionID: session.id,
      numbers: [14, 671, 600, 5],
    }),
  );
  const refs = object(resolved.refs);
  expect(resolved).toMatchObject({ gh: "ok", repos: 2, complete: true });
  expect(Object.keys(refs).sort()).toEqual(["14", "600", "671"]);
  expect(refs["14"]).toMatchObject([{ repo: "rendair-ai/rendair-api" }]);
  expect(refs["671"]).toHaveLength(2);
}, 90_000);

test("work.search inside one work tree reads that repository alone; a plain folder has none", async () => {
  const root = await scratch("work-search-tree-");
  const gh = installSearchGh(join(root, "bin"), REPOS);
  const service = await serviceWith(gh.env.PATH);
  const tree = await createFixtureRepo(service.root, "tree", {
    origin: "https://github.com/rendair-ai/rendair-api.git",
  });
  const plain = await createPlainFolder(service.root, "plain");
  const api = requests(service);
  const inTree = await service.client.session.create({ location: { directory: tree } });
  const inPlain = await service.client.session.create({ location: { directory: plain } });
  expect(await api.rpc(tree, "work.search", { sessionID: inTree.id, query: "671" })).toMatchObject({
    repos: 1,
    items: [{ repo: "rendair-ai/rendair-api", number: 671 }],
  });
  expect(await api.rpc(plain, "work.search", { sessionID: inPlain.id, query: "" })).toEqual({
    gh: "ok",
    repos: 0,
    searched: 0,
    failed: 0,
    items: [],
  });
}, 90_000);

test("gh signed out, gh missing and an unknown session answer plainly", async () => {
  const root = await scratch("work-search-nogh-");
  const out = installSearchGh(join(root, "out"), REPOS, { auth: "signed-out" });
  const signedOut = await serviceWith(out.env.PATH);
  const folderOut = await checkoutsFolder(signedOut);
  const sessionOut = await signedOut.client.session.create({ location: { directory: folderOut } });
  const apiOut = requests(signedOut);
  expect(
    await apiOut.rpc(folderOut, "work.search", { sessionID: sessionOut.id, query: "" }),
  ).toEqual({
    gh: "signed-out",
    repos: 0,
    searched: 0,
    failed: 0,
    items: [],
  });
  expect(
    await apiOut.rpc(folderOut, "work.resolve", { sessionID: sessionOut.id, numbers: [671] }),
  ).toEqual({ gh: "signed-out", repos: 0, complete: false, refs: {} });
  expect(out.lists()).toEqual([]);
  await expect(
    signedOut.client.rpc.call({
      rpcID: "opencode-improved",
      method: "work.search",
      input: { sessionID: "ses_missing", query: "" },
      location: { directory: folderOut },
    }),
  ).rejects.toMatchObject({ type: "work.policy", data: { code: "session_not_found" } });

  // A PATH with git and bun but no gh: the folder is not scanned, nothing runs.
  const bin = join(root, "nogh");
  await mkdir(bin, { recursive: true });
  const git = Bun.which("git");
  if (git) await symlink(git, join(bin, "git"));
  await symlink(process.execPath, join(bin, "bun"));
  const missing = await serviceWith(bin);
  const folder = await checkoutsFolder(missing);
  const session = await missing.client.session.create({ location: { directory: folder } });
  expect(
    await requests(missing).rpc(folder, "work.search", { sessionID: session.id, query: "" }),
  ).toEqual({
    gh: "missing",
    repos: 0,
    searched: 0,
    failed: 0,
    items: [],
  });
}, 90_000);
