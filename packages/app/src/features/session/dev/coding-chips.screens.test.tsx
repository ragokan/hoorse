// Hoorse's session shows the composer's coding chips: the MCP pill and the diff stat pill, both in a git folder. The
// Trustme agent page shows neither (src/trustme/chat/dev/chat.screens.test.tsx). Web target only (headless runs draw nothing):
//   nsh test --target web --browser <chrome-headless-shell> src/features/session/dev/coding-chips.screens.test.tsx
import { type App, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const APP_SETTINGS_KEY = "@hoorse:app-settings";

async function start(sessionId: string): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1200,
    height: 800,
    storage: {
      [ROUTE_KEY]: sessionId,
      [FIXTURE_KEY]: "{}",
      [APP_SETTINGS_KEY]: JSON.stringify({ theme: "monokaiPro" }),
    },
    colorScheme: "dark",
  });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  return app;
}

test("Hoorse: a session in a git folder shows the MCP and diff chips", async () => {
  using app = await start(fixtureIds.needsPermission);
  if (app.storage()["harness.platform"] !== "web") return;
  await app.waitFor("id:composer-mcp-pill", { timeout: 30_000 });
  await app.waitFor("id:composer-diff-stat-pill", { timeout: 30_000 });
});
