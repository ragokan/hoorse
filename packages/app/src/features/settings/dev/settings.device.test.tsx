// Settings on a real device, drawn (docs/mobile.md). One device at a time:
//   scripts/device-test.sh android src/features/settings/dev/settings.device.test.tsx
//   scripts/device-test.sh ios src/features/settings/dev/settings.device.test.tsx
// Screenshots go to artifacts/mobile/<platform>/settings-*.png (the folder scripts/device-test.sh makes). A phone shows the compact stack (the root list,
// then a page); an iPad the split view with touch rows. Headless (`nsh test`), the steps run without screenshots.
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:dev/settings-route";

async function launch(route: object): Promise<{ app: App; name: string }> {
  const storage = { [ROUTE_KEY]: JSON.stringify(route) };
  let app: App;
  let name = "android";
  try {
    app = await open(ENTRY, { platform: "android", storage });
  } catch {
    app = await open(ENTRY, { platform: "ios", storage });
    name = "ios";
  }
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.wait(400);
  return { app, name };
}

test("Settings on the device: the list or the split view, a page, Saved hosts and the host picker", async () => {
  const { app, name } = await launch({ kind: "settings", page: "" });
  let drawn = true;
  const shot = async (screen: string) => {
    if (!drawn) return;
    try {
      await app.screenshot(`artifacts/mobile/${name}/settings-${screen}.png`);
    } catch (error) {
      if (!/real platform/.test(String(error))) throw error;
      drawn = false;
    }
  };
  await app.waitFor("id:settings-section-hosts");
  const compact = app.shows("id:settings-compact-body") && !app.shows("id:settings-detail-pane");
  console.log(compact ? "compact" : "wide", "hosts row", JSON.stringify(app.layout("id:settings-section-hosts")));
  await shot("root");
  expect(app.count("id:settings-section-shortcuts")).toBe(0);
  expect(app.count("id:settings-section-notifications")).toBe(0);
  await app.press("id:settings-section-appearance");
  await app.waitFor("id:settings-appearance");
  await app.wait(300);
  // Android bundles the fonts and offers them; iOS ships none and has no font choice to show.
  const fontRows = name === "android" ? 1 : 0;
  expect(app.count("id:appearance-ui-font-row")).toBe(fontRows);
  expect(app.count("id:appearance-code-font-row")).toBe(fontRows);
  if (fontRows) {
    expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: System");
    expect(app.accessibility("id:appearance-code-font-trigger")?.label).toBe("Code font: System");
  }
  expect(app.count("id:appearance-ui-size-row")).toBe(1);
  await shot("appearance");
  if (compact) {
    await app.press("id:header-back-button");
    await app.waitFor("id:settings-section-hosts");
  }
  await app.press("id:settings-section-hosts");
  await app.waitFor("id:settings-hosts-row-local");
  await app.wait(300);
  await shot("saved-hosts");
  if (compact) {
    await app.press("id:header-back-button");
    await app.waitFor("id:settings-host-picker");
  }
  await app.press("id:settings-host-picker");
  await app.wait(600);
  await shot("host-picker");
  app.dispose();
});