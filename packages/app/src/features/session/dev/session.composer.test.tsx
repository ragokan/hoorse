// Headless checks of where the composer sits at the bottom of the session pane on the Mac, against the
// source's layout: the dock pads its composer 16 from the pane's bottom (composer/dock/index.tsx `composer`,
// paddingBottom spacing[4]), and the tracks bar floats 10 above the composer (COMPOSER_PILL_CLEARANCE.wide),
// with nothing between the two when no request card is docked (composer/index.tsx `inputAreaContent`).
// And Stop's condition: the session runs, or it owns an automatic resume (session/pool-resume.tsx `canStop`).
//   nsh test src/features/session/dev/session.composer.test.tsx
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

type App = Awaited<ReturnType<typeof open>>;

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const MEDIA = "ses_tl_media";

async function session(route: string, fixture: Record<string, unknown> = {}): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1200,
    height: 900,
    storage: {
      [ROUTE_KEY]: route,
      [FIXTURE_KEY]: JSON.stringify(fixture),
      "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width: 1200, height: 900 } } }),
    },
  });
  await app.waitFor("id:session-screen");
  return app;
}

const bottom = (box: { y: number; height: number }) => box.y + box.height;

test("the composer sits 16 above the pane's bottom and 8 under the pills", async () => {
  const app = await session(MEDIA);
  await app.waitFor("id:composer-mcp-pill");
  await app.waitFor("id:message-input-surface");
  const screen = app.layout("id:session-screen")!;
  const surface = app.layout("id:message-input-surface")!;
  // Its bottom border is inside the pane, 16 clear of its edge.
  expect(bottom(screen) - bottom(surface)).toBe(16);
  // No card is docked: the empty dock takes no room (no gap of the column), so the bar (its 8 of clearance
  // included) ends where the input begins and the pills end 8 above it.
  expect(app.layout("id:session-requests")?.height ?? 0).toBe(0);
  expect(surface.y - bottom(app.layout("id:composer-track-bar")!)).toBe(0);
  expect(surface.y - bottom(app.layout("id:composer-mcp-pill")!)).toBe(8);
  app.dispose();
});

test("a notice above the composer sits right on its input, outside the column's 12", async () => {
  // session/screen.tsx: the notices' ScrollView and the question bar's column come before the composer in
  // `inputAreaWrapper`, outside `inputAreaContent`'s gap.
  const app = await session(MEDIA, { service: "older" });
  await app.waitFor("id:session-service-version");
  await app.waitFor("id:message-input-surface");
  const notice = app.layout("id:session-service-version")!;
  expect(app.layout("id:message-input-surface")!.y - bottom(notice)).toBe(0);
  app.dispose();
});

test("the archived callout keeps the dock's 16 under its own 16", async () => {
  const app = await session(`archived:${fixtureIds.archived}`);
  await app.waitFor("id:agent-archived-callout", { timeout: 10_000 });
  const screen = app.layout("id:session-screen")!;
  expect(bottom(screen) - bottom(app.layout("id:agent-archived-callout")!)).toBe(32);
  app.dispose();
});
test("an idle session that owns an automatic resume offers Stop, which cancels it", async () => {
  // session/screen.tsx: isAgentRunning={poolResume.canStop}, `running || owned.length > 0`; stop() says so.
  const app = await session(MEDIA, { poolResume: [MEDIA] });
  await app.waitFor("id:pool-resume-notice");
  await app.waitFor("id:message-input-stop-button");
  expect(app.accessibility("id:message-input-stop-button")?.label).toBe("Stop agent");
  await app.waitUntil(() => app.enabled("id:message-input-stop-button"));
  await app.press("id:message-input-stop-button");
  await app.waitFor("text:Automatic resume canceled. An already-starting turn may still arrive.");
  app.dispose();
});

test("Stop and the composer's actions follow the session's writability, not only the host's connection", async () => {
  // session/screen.tsx sessionAllowsWrites (connected, the lease active, the service taking writes, no version
  // mismatch): ComposerCancelButton disabled={!writable || !!action.pending}; stop() refuses without it.
  const app = await session(MEDIA, { service: "stopped", poolResume: [MEDIA] });
  await app.waitFor("text:OpenCode service: unavailable.");
  await app.waitFor("id:message-input-stop-button");
  await app.wait(200);
  expect(app.enabled("id:message-input-stop-button")).toBe(false);
  app.dispose();
});

test("an empty session offers its three starting points instead of the empty line", async () => {
  const app = await session(fixtureIds.untitled);
  await app.waitFor("id:empty-session-starters", { timeout: 15_000 });
  expect(app.count("id:empty-starter-attach")).toBe(1);
  expect(app.count("id:empty-starter-model")).toBe(1);
  expect(app.count("id:empty-starter-commands")).toBe(1);
  expect(app.count("id:agent-stream-empty-text")).toBe(0);
  app.dispose();
});

test("the commands starting point puts / in the input, opens its list and hides the rows", async () => {
  const app = await session(fixtureIds.untitled);
  await app.waitFor("id:empty-starter-commands", { timeout: 15_000 });
  await app.press("id:empty-starter-commands");
  await app.waitFor("id:composer-autocomplete-list", { timeout: 15_000 });
  await app.waitUntil(() => app.count("id:empty-session-starters") === 0);
  app.dispose();
});

test("the model starting point opens the model picker", async () => {
  const app = await session(fixtureIds.untitled);
  await app.waitFor("id:empty-starter-model", { timeout: 15_000 });
  await app.press("id:empty-starter-model");
  await app.waitFor("id:model-picker", { timeout: 15_000 });
  app.dispose();
});

test("typing hides the starting points, as does a session that already has messages", async () => {
  const app = await session(fixtureIds.untitled);
  await app.waitFor("id:empty-session-starters", { timeout: 15_000 });
  await app.type("id:message-input", "hi");
  await app.waitUntil(() => app.count("id:empty-session-starters") === 0);
  app.dispose();
  const busy = await session(fixtureIds.idle);
  await busy.waitFor("id:message-input", { timeout: 15_000 });
  await busy.wait(500);
  expect(busy.count("id:empty-session-starters")).toBe(0);
  busy.dispose();
});

