// The Watching row in an unfolded link, the watched pull request of the dev entry's "watch" session:
// the desktop frame in a window (1200 x 800) and the phone frame in headless Chrome (390 x 844):
//   nsh test --target macos --filter desktop src/features/work/dev/work-watch.screens.test.tsx
//   nsh test --target web --browser <chrome-headless-shell> --filter phone src/features/work/dev/work-watch.screens.test.tsx
// Saved to artifacts/watch/ (pulled by rb.sh --pull packages/app/artifacts/watch).
import { type App, open, test } from "nsh/test";

const KEY = "@hoorse:dev/work-card";
const PULL_REQUEST = "rendair/rendair#677";

async function unfoldWatched(width: number, height: number, variant: string, session = "watch"): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: { [KEY]: JSON.stringify({ session, variant }) },
  });
  // The Entry's window opens at its own default size; the viewport makes it the frame's size.
  await app.setViewport(width, height);
  await app.waitFor("id:work-card", { timeout: 20_000 });
  await app.press("id:work-link-" + PULL_REQUEST);
  await app.waitFor("id:work-link-details-" + PULL_REQUEST);
  await app.wait(400);
  return app;
}

test("desktop: the watched pull request unfolded at 1200 x 800", async () => {
  using app = await unfoldWatched(1200, 800, "column");
  await app.screenshot("artifacts/watch/01-link-details-watching.png");
});

test("phone: the watched pull request unfolded at 390 x 844", async () => {
  using app = await unfoldWatched(390, 844, "sheet");
  await app.screenshot("artifacts/watch/02-phone-link-details-watching.png");
});

test("desktop: a long watch set unfolded at 1200 x 800", async () => {
  using app = await unfoldWatched(1200, 800, "column", "watch-long");
  await app.screenshot("artifacts/watch/03-desktop-watching-long.png");
});

test("phone: a long watch set unfolded at 390 x 844", async () => {
  using app = await unfoldWatched(390, 844, "sheet", "watch-long");
  await app.screenshot("artifacts/watch/04-phone-watching-long.png");
});
