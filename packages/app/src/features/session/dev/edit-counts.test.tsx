// The edit row's +N -M in the session: a pending edit reads its permission request's proposed patch (ses_fx_timeline:
// +3 -1), a completed edit its tool result (+2 -1) once its group is open. Each count is in the row's accessible name.
//   nsh test src/features/session/dev/edit-counts.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ROUTE_KEY = "@hoorse:dev/session-route";

async function openLongSession(): Promise<App> {
  const app = await open("./Entry.tsx", { platform: "macos", width: 1200, height: 800, storage: { [ROUTE_KEY]: "ses_fx_timeline" } });
  await app.waitFor("id:permission-request-card", { timeout: 20_000 });
  return app;
}

test("a pending edit row shows its proposed +N -M after the file name", async () => {
  const app = await openLongSession();
  await app.waitFor("label:Edit src/dispatch/backoff.ts +3 -1");
  expect(app.count("label:Edit src/dispatch/backoff.ts +3 -1")).toBe(1);
  expect(app.shows("text:+3")).toBe(true);
  app.dispose();
});

test("a completed edit row shows its +N -M once its group is open", async () => {
  const app = await openLongSession();
  for (let step = 0; step < 30 && app.count("label:Edited 2 files and ran 2 commands") === 0; step++) {
    await app.scroll("id:agent-stream-list", -600);
  }
  await app.press("label:Edited 2 files and ran 2 commands");
  await app.waitFor("label:Edit src/dispatch/backoff.ts +2 -1");
  expect(app.count("label:Edit src/dispatch/backoff.ts +2 -1")).toBe(1);
  app.dispose();
});

test("a denied edit row drops its +N -M and stays", async () => {
  const app = await openLongSession();
  await app.waitFor("label:Edit src/dispatch/backoff.ts +3 -1");
  await app.press("label:Deny >> nth=0");
  await app.waitUntil(() => app.count("id:permission-request-card") === 0);
  expect(app.count("label:Edit src/dispatch/backoff.ts +3 -1")).toBe(0);
  expect(app.count("label:/Edit src.dispatch.backoff.ts/")).toBe(1);
  app.dispose();
});
