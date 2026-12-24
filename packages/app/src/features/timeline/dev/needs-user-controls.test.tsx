// The Attention block's controls: Resolve and Answer while the item is open, its resolved line after, none for a viewer, and
// a failed send keeping the item open with the error in the form.
//   nsh test src/features/timeline/dev/needs-user-controls.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { NEED_DETAIL, SCREENS_NEED } from "./NeedsUserScreensEntry";

const ROW = "id:needs-user-row";

async function start(width = 1280, height = 720, platform: "web" | "macos" = "web"): Promise<App> {
  const app = await open("./NeedsUserScreensEntry.tsx", { platform, width, height, colorScheme: "dark", reducedMotion: true });
  await app.waitFor("id:agent-stream-list");
  await app.waitFor(`${ROW} >> text:${SCREENS_NEED.title}`);
  return app;
}

test("an open block has Resolve and Answer; Resolve says it was resolved by you and takes the buttons away", async () => {
  using app = await start();
  await app.waitFor("id:needs-user-resolve");
  expect(app.shows("id:needs-user-answer")).toBe(true);
  expect(app.shows("id:needs-user-resolved")).toBe(false);
  await app.press("id:needs-user-resolve");
  await app.waitFor("id:needs-user-resolved");
  expect(app.shows("id:needs-user-resolved >> text:Resolved by you")).toBe(true);
  expect(app.shows("id:needs-user-resolve")).toBe(false);
  expect(app.shows("id:needs-user-answer")).toBe(false);
});

test("Answer opens a form; Send posts the answer as the user's prompt and the block shows Answered", async () => {
  using app = await start();
  await app.press("id:needs-user-answer");
  await app.waitFor("id:needs-user-answer-form-input");
  await app.type("id:needs-user-answer-form-input", "Done");
  await app.press("id:needs-user-answer-form-submit");
  await app.waitFor("id:needs-user-resolved");
  expect(app.shows("id:needs-user-resolved >> text:Answered: Done")).toBe(true);
  expect(app.shows("id:needs-user-resolve")).toBe(false);
  expect(app.shows("id:needs-user-answer")).toBe(false);
  // The answer is a message of the session, naming the item.
  await app.waitFor('text:/Re: "Pick the admin route slug" — Done/');
});

test("a failed send keeps the item open and shows the error in the form", async () => {
  using app = await start();
  await app.host.send("fail-prompt");
  await app.press("id:needs-user-answer");
  await app.type("id:needs-user-answer-form-input", "Done");
  await app.press("id:needs-user-answer-form-submit");
  await app.waitFor("id:needs-user-answer-form-error");
  expect(app.shows("text:The session is busy")).toBe(true);
  expect(app.shows("id:needs-user-resolved")).toBe(false);
  await app.press("id:needs-user-answer-form-cancel");
  await app.waitFor("id:needs-user-resolve");
  expect(app.shows("id:needs-user-answer")).toBe(true);
});

test("a viewer sees the block without buttons", async () => {
  using app = await start();
  await app.waitFor("id:needs-user-resolve");
  await app.host.send("viewer");
  await app.waitFor("id:needs-user-resolve", { state: "gone" });
  expect(app.shows("id:needs-user-answer")).toBe(false);
  expect(app.shows("id:needs-user-resolved")).toBe(false);
  expect(app.shows(`${ROW} >> text:${SCREENS_NEED.title}`)).toBe(true);
});

test("Copy takes the title and the message, before and after it is resolved; the command's code block copies the command alone", async () => {
  using app = await start();
  await app.waitFor("id:needs-user-resolve");
  await app.press("id:needs-user-copy");
  await app.waitUntil(() => app.clipboard() === `${SCREENS_NEED.title}\n\n${NEED_DETAIL}`);
  await app.hover("text:/git grep/");
  await app.press("label:Copy code");
  await app.waitUntil(() => app.clipboard()?.trim() === 'git grep -n "/admin/" -- e2e docs');
  await app.press("id:needs-user-resolve");
  await app.waitFor("id:needs-user-resolved");
  expect(app.shows("id:needs-user-copy")).toBe(true);
});

test("a long answer wraps inside the block on a phone's width", async () => {
  using app = await start(390, 844);
  await app.press("id:needs-user-answer");
  await app.waitFor("id:needs-user-answer-form-input");
  await app.type("id:needs-user-answer-form-input", "Keep the old branch name, rebase on main first, and only then push it to the remote so the review stays readable");
  await app.press("id:needs-user-answer-form-submit");
  await app.waitFor("id:needs-user-resolved");
  const block = app.layout(ROW)!;
  const line = app.layout("text:/^Answered: Keep the old/")!;
  expect(line.x + line.width).toBeLessThanOrEqual(block.x + block.width);
});
