// The compact and touch shell on a real device, drawn (docs/mobile.md). One device at a time:
//   scripts/device-test.sh android src/app/mobile.device.test.tsx
//   scripts/device-test.sh ios src/app/mobile.device.test.tsx
// Screenshots go to artifacts/mobile/<platform>/app-*.png (the folder scripts/device-test.sh makes in its mirror).
import { type App, expect, open, test } from "nsh/test";
import { COMPACT_PHONE_HEADER_HEIGHT } from "./constants";

const ENTRY = "./testing/mobile-app.tsx";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const ROUTE_KEY = "@hoorse:app/last-route";

const probe = (app: App, prefix: string) => (app.texts().find((t) => t.startsWith(prefix)) ?? "").slice(prefix.length);

test("the shell on the device: header below the status bar, the drawer, the settings stack", async () => {
  let app: App;
  let name = "device";
  try {
    app = await open(ENTRY, { platform: "android", storage: { [ROUTE_KEY]: SESSION_ROUTE } });
    name = "android";
  } catch {
    app = await open(ENTRY, { platform: "ios", storage: { [ROUTE_KEY]: SESSION_ROUTE } });
    name = "ios";
  }
  await app.waitFor("id:placeholder-session");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.wait(300);
  const [surfaceTop, pageTop, bottom] = probe(app, "insets:").split("/").map(Number);
  console.log(`insets surface top ${surfaceTop}, page top ${pageTop}, bottom ${bottom}`);
  const shell = app.layout("id:app-shell");
  console.log("app-shell", JSON.stringify(shell));
  const compact = app.shows("id:compact-header");
  const header = app.layout(compact ? "id:compact-header" : "id:screen-header");
  console.log(compact ? "compact" : "wide", "header", JSON.stringify(header));
  await app.screenshot(`artifacts/mobile/${name}/app-session.png`);
  if (compact) {
    // A device lays the header out at a fractional height; the expectation is rounded.
    // The phone's header has no top padding of its own (the mockup's `.ph-hd`): the status bar, then its row.
    expect(Math.round(header!.height)).toBe(Math.round(pageTop! + COMPACT_PHONE_HEADER_HEIGHT));
    await app.press("id:header-menu-button");
    await app.waitUntil(() => probe(app, "drawer:") === "agent-list");
    await app.wait(300);
    await app.screenshot(`artifacts/mobile/${name}/app-drawer.png`);
    await app.drag("id:mobile-panel-agent-list", { x: -250, y: 0 });
    await app.waitUntil(() => probe(app, "drawer:") === "agent");
    await app.drag("id:mobile-panel-agent", { x: 250, y: 0 });
    await app.waitUntil(() => probe(app, "drawer:") === "agent-list");
    await app.press("id:probe-open-settings");
    await app.waitFor("id:settings-hosts");
    await app.wait(300);
    await app.screenshot(`artifacts/mobile/${name}/app-settings.png`);
  } else {
    expect(app.shows("id:sidebar-frame")).toBe(true);
    await app.press("id:sidebar-session-row-ses_fx_idle").catch(() => undefined);
  }
  app.dispose();
});
