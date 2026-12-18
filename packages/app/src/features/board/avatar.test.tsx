// The Board's avatar over the fake Board source: the initial first, the host's image over it, one call for what one tick asks,
// and the fallbacks (no image, a read that failed, an older host).
//   nsh test src/features/board/avatar.test.tsx
import { type App, expect, open, test } from "nsh/test";

const KEY = "@hoorse:dev/board-avatar";

async function start(config: object): Promise<App> {
  const app = await open("./dev/AvatarEntry.tsx", { platform: "macos", width: 600, height: 300, clock: {}, storage: { [KEY]: JSON.stringify(config) } });
  await app.waitFor("id:avatar-more", { timeout: 20_000 });
  return app;
}

/** The logins of each `board.avatars` call so far, as the entry prints them. */
const calls = (app: App): string[][] => JSON.parse(app.texts().find((text) => text.startsWith("[")) ?? "[]");
/** How many of the shown people have an image, as the entry counts them: the store's answers the avatars draw over their initials. */
const images = (app: App) => Number((app.texts().find((text) => text.startsWith("images ")) ?? "images 0").slice(7));

test("the people one tick draws are one call, and their images land over the initials of those with one", async () => {
  using app = await start({ logins: ["Mira", "tomas", "ines", "demo-dev", "mira"] });
  // Mira and mira are one person: four of the five have an image.
  await app.waitUntil(() => images(app) === 4);
  expect(calls(app)).toEqual([["mira", "tomas", "ines", "demo-dev"]]);
  // ines has no image on GitHub: her initial stays.
  expect(app.texts()).toContain("I");
  expect(app.shows("id:avatar-ines")).toBe(true);
});

test("a person already known asks nothing, and a new one is one more call", async () => {
  using app = await start({ logins: ["mira", "tomas"], more: ["mira", "sam"] });
  await app.waitUntil(() => images(app) === 2);
  await app.press("id:avatar-more");
  await app.waitUntil(() => images(app) === 4);
  expect(calls(app)).toEqual([["mira", "tomas"], ["sam"]]);
});

test("a bot draws its glyph and is never asked for", async () => {
  using app = await start({ logins: ["review-bot", "mira"], bots: ["review-bot"] });
  await app.waitUntil(() => images(app) === 1);
  expect(calls(app)).toEqual([["mira"]]);
});

test("a person whose read failed keeps their initial, and isn't asked again at once", async () => {
  using app = await start({ logins: ["gone-sam", "mira"], more: ["gone-sam"] });
  await app.waitUntil(() => images(app) === 1);
  await app.press("id:avatar-more");
  await app.wait(100);
  expect(images(app)).toBe(1);
  expect(app.texts()).toContain("G");
  expect(calls(app)).toEqual([["gone-sam", "mira"]]);
});

test("an older host: every initial stays, and nothing is asked again", async () => {
  using app = await start({ logins: ["mira", "tomas"], more: ["sam"], outdated: true });
  await app.wait(200);
  await app.press("id:avatar-more");
  await app.wait(200);
  expect(images(app)).toBe(0);
  for (const initial of ["M", "T", "S"]) expect(app.texts()).toContain(initial);
  expect(calls(app)).toEqual([["mira", "tomas"]]);
});
