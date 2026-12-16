// The Trustme runtime is loaded asynchronously in a real build (index.ts's dynamic import): registration that
// lands after the first frame must still bring the Dashboard screen, the sidebar and the header's leading slot in.
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const ROUTE_KEY = "@hoorse:app/last-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-scenario";
const at = (route: Record<string, unknown>, storage: Record<string, string> = {}) => ({
  ...WINDOW,
  storage: { [ROUTE_KEY]: JSON.stringify(route), [SCENARIO_KEY]: "late", ...storage },
});
const DASHBOARD = { kind: "dashboard" };
const IDLE = { kind: "session", hostId: "local", sessionId: "ses_fx_idle" };

await warmUp(ENTRY, at(DASHBOARD));

test("late Trustme registration brings in the Dashboard screen and the sidebar", async () => {
  const app = await open(ENTRY, at(DASHBOARD));
  await app.waitFor("id:trustme-dashboard");
  await app.waitFor("id:trustme-sidebar");
  await app.waitFor("id:trustme-agent-row-aurora");
  app.dispose();
});

test("late Trustme registration shows the agent icon in an already-open session header", async () => {
  const app = await open(ENTRY, at(IDLE));
  await app.waitFor("id:session-header");
  await app.waitFor("id:workspace-header-agent-icon");
  expect(app.shows("id:workspace-header-agent-icon >> id:project-icon-fallback")).toBe(true);
  app.dispose();
});
