// The fake GitHub's v2 answers, which slices S (items), R (pulls) and V (avatars) build their tests on.
import { afterEach, expect, test } from "bun:test";
import { fakeGhHarness, prNode } from "./fixtures";
import { graphql } from "./gql";

const harness = fakeGhHarness();
afterEach(() => harness.cleanup());

test("BoardItems answers each aliased ref, and NOT_FOUND with null at the alias of one GitHub doesn't have", async () => {
  await harness.install({
    items: { "northwind/web#702": prNode({ number: 702, repo: "northwind/web" }) },
  });
  const result = await graphql(
    'query BoardItems { viewer { login } r0: repository(owner: "northwind", name: "web") { issueOrPullRequest(number: 702) { __typename } } r1: repository(owner: "northwind", name: "web") { issueOrPullRequest(number: 9) { __typename } } }',
  );
  if (!result.ok) throw new Error(result.message);
  const data = result.value.data as Record<
    string,
    { issueOrPullRequest: { number: number } } | null
  >;
  expect(data.r0!.issueOrPullRequest.number).toBe(702);
  expect(data.r1).toBeNull();
  expect(result.value.errors).toEqual([expect.objectContaining({ type: "NOT_FOUND" })]);
});

test("BoardPulls answers every open PR of a repository, the viewer's for a search, and NOT_FOUND at a missing one's alias", async () => {
  await harness.install({
    login: "octo",
    pulls: {
      "northwind/web": [
        prNode({ number: 1, repo: "northwind/web", author: "octo" }),
        prNode({ number: 2, repo: "northwind/web", author: "mira" }),
      ],
    },
  });
  const result = await graphql(
    'query BoardPulls { viewer { login } p0: repository(owner: "northwind", name: "web") { pullRequests(states: OPEN, first: 50) { totalCount } } p1: search(type: ISSUE, first: 50, query: "repo:northwind/web is:pr is:open author:@me") { issueCount } p2: repository(owner: "northwind", name: "gone") { pullRequests(states: OPEN, first: 50) { totalCount } } }',
  );
  if (!result.ok) throw new Error(result.message);
  const data = result.value.data as Record<string, unknown>;
  expect(data.p0).toMatchObject({ pullRequests: { totalCount: 2 } });
  expect(data.p1).toMatchObject({ issueCount: 1 });
  expect(data.p2).toBeNull();
  // `graphql` keeps an error's type and message; a failed repository is the one whose alias is null.
  expect(result.value.errors).toEqual([
    {
      type: "NOT_FOUND",
      message: "Could not resolve to a Repository with the name 'northwind/gone'.",
    },
  ]);
});

test("BoardAvatarUrls answers each login's URL, and the fake CDN serves the image without a token", async () => {
  const gh = await harness.install({});
  gh.set({ avatars: { Mira: gh.avatarUrl("mira") } });
  const result = await graphql(
    'query BoardAvatarUrls { u0: user(login: "mira") { avatarUrl(size: 64) } u1: user(login: "nobody") { avatarUrl(size: 64) } }',
  );
  if (!result.ok) throw new Error(result.message);
  const data = result.value.data as Record<string, { avatarUrl: string } | null>;
  expect(data.u1).toBeNull();
  const image = await fetch(data.u0!.avatarUrl);
  expect(image.headers.get("content-type")).toBe("image/png");
  expect((await image.arrayBuffer()).byteLength).toBeGreaterThan(0);
  expect(
    (await (await fetch(gh.avatarUrl("big", { bytes: 70_000 }))).arrayBuffer()).byteLength,
  ).toBe(70_000);
  expect((await fetch(gh.avatarUrl("gone", { status: 404 }))).status).toBe(404);
});
