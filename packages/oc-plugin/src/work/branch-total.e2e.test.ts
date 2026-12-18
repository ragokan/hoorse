import { afterEach, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eventually, requests } from "../../test-utils/fixtures";
import { startOpenCode, type OpenCodeService } from "../../test-utils/opencode";
import { createBranchFixture } from "./branch-fixtures";
import { createFixtureRepo, fixtureGit, fixtureRoot } from "./repo-fixtures";
import { clearWorkCache } from "./cache";
import { readRepoGit } from "./repo-state";

const roots: string[] = [];
const services: OpenCodeService[] = [];

afterEach(async () => {
  clearWorkCache();
  for (const service of services.splice(0)) await service.stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** What the composer's pill shows: `vcs.diff` in branch mode, as the app asks for it, summed. */
async function pillFigures(service: OpenCodeService, directory: string) {
  const api = requests(service);
  let figures = { added: 0, removed: 0 };
  await eventually(async () => {
    const answer = await api.json("/api/vcs/diff?mode=branch&untracked=files&context=0", directory);
    const files: { additions: number; deletions: number }[] = answer.data;
    expect(files.length).toBeGreaterThan(0);
    figures = {
      added: files.reduce((sum, file) => sum + file.additions, 0),
      removed: files.reduce((sum, file) => sum + file.deletions, 0),
    };
  }, 20_000);
  return figures;
}

async function tree(directory: string) {
  const git = await readRepoGit({ folder: directory, linkedRepos: [] });
  if (git.kind !== "tree") throw new Error(`expected a work tree, got ${git.kind}`);
  return git.checkout;
}

test("the branch row's total is the figure the composer's pill shows for the same repository", async () => {
  const root = await fixtureRoot("branch-total-pill");
  roots.push(root);
  const service = await startOpenCode();
  services.push(service);
  const directory = await createBranchFixture(root, { untracked: true });
  const checkout = await tree(directory);
  const pill = await pillFigures(service, directory);
  expect(pill).toEqual({ added: 17, removed: 2 });
  expect(checkout.total).toEqual(pill);
  // The uncommitted row keeps its own figures: 3 tracked lines and the 4 untracked ones.
  expect({ added: checkout.added, removed: checkout.removed }).toEqual({ added: 7, removed: 0 });
}, 60_000);

test("a clone on its default branch with nothing ahead shows no total, and the pill shows the uncommitted lines", async () => {
  const root = await fixtureRoot("branch-total-default");
  roots.push(root);
  const service = await startOpenCode();
  services.push(service);
  const upstream = await createFixtureRepo(root, "upstream");
  const clone = join(root, "clone");
  await fixtureGit(root, "clone", upstream, clone);
  await writeFile(join(clone, "wip.txt"), "one\ntwo\n");
  await fixtureGit(clone, "add", "wip.txt");
  const checkout = await tree(clone);
  expect(checkout.branch).toBe("main");
  expect(checkout.total).toBeUndefined();
  const pill = await pillFigures(service, clone);
  expect(pill).toEqual({ added: checkout.added, removed: checkout.removed });
}, 60_000);
