// The fake GitHub's avatar answers, which slice V builds its tests on.
import { afterEach, expect, test } from "bun:test";
import { fakeGhHarness } from "./fixtures";
import { graphql } from "./gql";

const harness = fakeGhHarness();
afterEach(() => harness.cleanup());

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
