// `board.avatars` (PLAN-v2 §1.9): the host fetches the images, so the app never calls GitHub. The fake GitHub answers
// each login's URL (`BoardAvatarUrls`) and its CDN serves the image.
import { afterEach, expect, test } from "bun:test";
import { boardDeps, fakeGhHarness, type BoardGh } from "./fixtures";
import { readAvatars } from "./avatars";
import { BoardPolicyError } from "./errors";
import { BOARD } from "./shared";

const harness = fakeGhHarness();
const servers: { stop(close?: boolean): void }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await harness.cleanup();
});

/** The fake CDN's tiny PNG, as the plugin base64-encodes it. */
async function tiny(gh: BoardGh): Promise<string> {
  return Buffer.from(await (await fetch(gh.avatarUrl("probe"))).arrayBuffer()).toString("base64");
}

/** Every login with its fake CDN URL. */
function withUrls(gh: BoardGh, logins: string[]): Record<string, string> {
  return Object.fromEntries(logins.map((login) => [login, gh.avatarUrl(login)]));
}

const asked = (gh: BoardGh) => gh.calls().filter((call) => call.op === "BoardAvatarUrls");
/** The logins a BoardAvatarUrls query named, in order. */
const named = (query: string) =>
  [...query.matchAll(/user\(login: "([^"]+)"\)/g)].map((match) => match[1]);

test("each login's image comes from one aliased query and a GET of its URL, keyed in lower case", async () => {
  const gh = await harness.install({});
  gh.set({ avatars: withUrls(gh, ["Mira", "sam"]) });
  const answer = await readAvatars(boardDeps(), { logins: ["Mira", "sam"] });
  const data = await tiny(gh);
  expect(answer).toEqual({
    gh: "ok",
    avatars: { mira: { mime: "image/png", data }, sam: { mime: "image/png", data } },
  });
  expect(asked(gh)).toHaveLength(1);
  expect(asked(gh)[0]).toMatchObject({ via: "http" });
  expect(named(asked(gh)[0].query)).toEqual(["mira", "sam"]);
  expect(asked(gh)[0].query).toContain(`avatarUrl(size: ${BOARD.avatarSize})`);
});

test("logins are de-duplicated without regard to case, and 50 of them are one query", async () => {
  const gh = await harness.install({});
  const logins = Array.from({ length: BOARD.avatarsMax }, (_, index) => `user${index}`);
  gh.set({ avatars: withUrls(gh, [...logins, "mira"]) });
  const answer = await readAvatars(boardDeps(), { logins });
  expect(Object.keys(answer.avatars).sort()).toEqual([...logins].sort());
  expect(asked(gh)).toHaveLength(1);
  expect(named(asked(gh)[0].query)).toHaveLength(50);
  await readAvatars(boardDeps(), { logins: ["Mira", "mira", "MIRA"] });
  expect(named(asked(gh)[1].query)).toEqual(["mira"]);
});

test("a bot is never asked and is not in the answer", async () => {
  const gh = await harness.install({});
  gh.set({ avatars: withUrls(gh, ["mira"]) });
  const answer = await readAvatars(boardDeps(), {
    logins: ["dependabot[bot]", "Mira", "Copilot[BOT]"],
  });
  expect(Object.keys(answer.avatars)).toEqual(["mira"]);
  expect(named(asked(gh)[0].query)).toEqual(["mira"]);
  // Only bots: nothing to ask.
  await readAvatars(boardDeps(), { logins: ["dependabot[bot]"] });
  expect(asked(gh)).toHaveLength(1);
});

test("a login that can't be a GitHub login is no user, and never reaches the query", async () => {
  const gh = await harness.install({});
  gh.set({ avatars: withUrls(gh, ["mira"]) });
  const evil = 'x") { avatarUrl } y: user(login: "mira';
  const answer = await readAvatars(boardDeps(), {
    logins: ["mira", evil, "-lead", "a".repeat(40)],
  });
  expect(answer.avatars[evil.toLowerCase()]).toBeNull();
  expect(answer.avatars["-lead"]).toBeNull();
  expect(answer.avatars["a".repeat(40)]).toBeNull();
  expect(named(asked(gh)[0].query)).toEqual(["mira"]);
});

test("no such user, no image, an image that is too large or not an image are null; a server error is absent", async () => {
  const gh = await harness.install({});
  gh.set({
    avatars: {
      ok: gh.avatarUrl("ok"),
      noimage: gh.avatarUrl("noimage", { status: 404 }),
      huge: gh.avatarUrl("huge", { bytes: BOARD.avatarMaxBytes + 1 }),
      exact: gh.avatarUrl("exact", { bytes: BOARD.avatarMaxBytes }),
      broken: gh.avatarUrl("broken", { status: 503 }),
    },
  });
  const answer = await readAvatars(boardDeps(), {
    logins: ["ok", "nobody", "noimage", "huge", "exact", "broken"],
  });
  expect(answer.avatars.ok).toMatchObject({ mime: "image/png" });
  expect(answer.avatars.exact).toMatchObject({ mime: "image/png" });
  // GitHub answers NOT_FOUND at the alias of a user it doesn't have.
  expect(answer.avatars.nobody).toBeNull();
  expect(answer.avatars.noimage).toBeNull();
  expect(answer.avatars.huge).toBeNull();
  expect("broken" in answer.avatars).toBe(false);
});

test("only png, jpeg, gif and webp are images: another type, or an empty body, is null", async () => {
  const gh = await harness.install({});
  const bodies: Record<string, [string, BodyInit]> = {
    svg: ["image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg'/>"],
    page: ["text/html; charset=utf-8", "<html></html>"],
    empty: ["image/png", ""],
    jpeg: ["image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xd9])],
    webp: ["IMAGE/WEBP; q=1", new Uint8Array([0x52, 0x49, 0x46, 0x46])],
  };
  const cdn = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const [type, body] = bodies[new URL(request.url).pathname.slice(1)];
      return new Response(body, { headers: { "content-type": type } });
    },
  });
  servers.push(cdn);
  gh.set({
    avatars: Object.fromEntries(
      Object.keys(bodies).map((name) => [name, new URL(name, cdn.url).href]),
    ),
  });
  const answer = await readAvatars(boardDeps(), { logins: Object.keys(bodies) });
  expect(answer.avatars).toEqual({
    svg: null,
    page: null,
    empty: null,
    jpeg: { mime: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64") },
    webp: { mime: "image/webp", data: Buffer.from([0x52, 0x49, 0x46, 0x46]).toString("base64") },
  });
});

test("the image is fetched with no token: the CDN sees no Authorization header", async () => {
  const gh = await harness.install({});
  const seen: (string | null)[] = [];
  const cdn = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      seen.push(request.headers.get("authorization"));
      return new Response(new Uint8Array([0x89, 0x50]), {
        headers: { "content-type": "image/png" },
      });
    },
  });
  servers.push(cdn);
  gh.set({ avatars: { mira: new URL("mira.png", cdn.url).href } });
  const answer = await readAvatars(boardDeps(), { logins: ["mira"] });
  expect(answer.avatars.mira).not.toBeNull();
  expect(seen).toEqual([null]);
});

test("a network error is absent, not null, and is asked again; an image that stalls is cut at five seconds", async () => {
  const gh = await harness.install({});
  const gone = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const refused = new URL("mira.png", gone.url).href;
  await gone.stop(true);
  const stalled = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Promise<Response>(() => {}),
  });
  servers.push(stalled);
  gh.set({ avatars: { mira: refused, sam: new URL("sam.png", stalled.url).href } });
  const deps = boardDeps();
  const started = Date.now();
  const answer = await readAvatars(deps, { logins: ["mira", "sam"] });
  expect(answer.avatars).toEqual({});
  expect(Date.now() - started).toBeLessThan(8_000);
  // Nothing was kept: the next ask goes to GitHub again, and now both have an image.
  gh.set({ avatars: withUrls(gh, ["mira", "sam"]) });
  const again = await readAvatars(deps, { logins: ["mira", "sam"] });
  expect(Object.keys(again.avatars).sort()).toEqual(["mira", "sam"]);
  expect(asked(gh)).toHaveLength(2);
}, 20_000);

test("a failed GraphQL read leaves every login absent, and gh's own status answers without a read", async () => {
  const gh = await harness.install({ down: true });
  const answer = await readAvatars(boardDeps(), { logins: ["mira"] });
  expect(answer).toEqual({ gh: "ok", avatars: {} });
  const calls = gh.calls().length;
  expect(
    await readAvatars(boardDeps({ ghStatus: async () => "signed-out" }), { logins: ["mira"] }),
  ).toEqual({
    gh: "signed-out",
    avatars: {},
  });
  expect(gh.calls()).toHaveLength(calls);
});

test("an answer is kept for 24 hours, a missing user too, and the first ask after that goes to GitHub again", async () => {
  const gh = await harness.install({});
  gh.set({ avatars: withUrls(gh, ["mira"]) });
  let now = 1_000_000;
  const deps = boardDeps({ now: () => now });
  const first = await readAvatars(deps, { logins: ["mira", "nobody"] });
  expect(first.avatars.nobody).toBeNull();
  now += 24 * 3_600_000 - 1;
  expect(await readAvatars(deps, { logins: ["nobody", "mira"] })).toEqual(first);
  expect(asked(gh)).toHaveLength(1);
  now += 1;
  expect(await readAvatars(deps, { logins: ["mira", "nobody"] })).toEqual(first);
  expect(asked(gh)).toHaveLength(2);
});

test("only the logins not kept are asked, and two reads at once ask for a login once", async () => {
  const gh = await harness.install({});
  gh.set({ avatars: withUrls(gh, ["mira", "sam", "ines"]) });
  const deps = boardDeps();
  await Promise.all([
    readAvatars(deps, { logins: ["mira", "sam"] }),
    readAvatars(deps, { logins: ["sam", "mira"] }),
  ]);
  expect(asked(gh)).toHaveLength(1);
  await readAvatars(deps, { logins: ["mira", "ines", "sam"] });
  expect(asked(gh)).toHaveLength(2);
  expect(named(asked(gh)[1].query)).toEqual(["ines"]);
});

test("500 answers are kept, and the one used longest ago goes first", async () => {
  const gh = await harness.install({});
  const logins = Array.from({ length: 560 }, (_, index) => `user${index}`);
  gh.set({ avatars: withUrls(gh, logins) });
  const deps = boardDeps();
  const read = (names: string[]) => readAvatars(deps, { logins: names });
  for (let at = 0; at < 500; at += 50) await read(logins.slice(at, at + 50));
  expect(asked(gh)).toHaveLength(10);
  // user0 is used again, so it is no longer the oldest; 50 more push out user1 to user50.
  await read(["user0"]);
  await read(logins.slice(500, 550));
  expect(asked(gh)).toHaveLength(11);
  await read(["user0", "user51", "user549"]);
  expect(asked(gh)).toHaveLength(11);
  await read(["user1"]);
  expect(asked(gh)).toHaveLength(12);
  expect(named(asked(gh)[11].query)).toEqual(["user1"]);
}, 60_000);

test("more than the limit is refused invalid_input, before anything is read", async () => {
  const gh = await harness.install({});
  const logins = Array.from({ length: BOARD.avatarsMax + 1 }, (_, index) => `user${index}`);
  const refused = await readAvatars(boardDeps(), { logins }).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(BoardPolicyError);
  if (!(refused instanceof BoardPolicyError)) throw refused;
  expect(refused.code).toBe("invalid_input");
  expect(gh.calls()).toHaveLength(0);
});
