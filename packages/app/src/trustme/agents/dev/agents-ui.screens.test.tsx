// Frames of Trustme's agents UI on the real targets (nothing here runs in headless tests: the probes stand down
// when the target is not theirs). Web (Mac desktop layout, headless Chrome on the GUI build host):
//   mkdir -p artifacts/agents-ui/web && cd packages/app && nsh test --target web src/trustme/agents/dev/agents-ui.screens.test.tsx
//   → artifacts/agents-ui/web/*.png
// Android emulator (phone):
//   mkdir -p artifacts/mobile/android && scripts/device-test.sh android src/trustme/agents/dev/agents-ui.screens.test.tsx
//   → artifacts/mobile/android/agents-ui-*.png
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const ROUTE_NOW_KEY = "@hoorse:dev/trustme-route-now";
const DASHBOARD = JSON.stringify({ kind: "dashboard" });

async function start(
  options: { platform: "macos" | "android"; width?: number; height?: number },
): Promise<App | null> {
  let app: App;
  try {
    const storage = { [ROUTE_KEY]: DASHBOARD, "@hoorse:dev/trustme-share-probe": "1" };
    app =
      options.platform === "macos"
        ? await open(ENTRY, {
            platform: "macos",
            width: options.width ?? 1200,
            height: options.height ?? 800,
            storage,
            colorScheme: "dark",
          })
        : await open(ENTRY, { platform: "android", storage, colorScheme: "dark" });
  } catch (error) {
    // Another target's test: open() refuses what this target cannot honor. Any other failure is this test's.
    if ((error as { code?: unknown }).code === "ERR_NSH_TEST_UNSUPPORTED") return null;
    throw error;
  }
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  const platform = app.storage()["harness.platform"];
  if (options.platform === "android" && platform !== "android") {
    app.dispose();
    return null;
  }
  if (options.platform === "macos" && platform !== "web" && platform !== "macos") {
    app.dispose();
    return null;
  }
  await app.waitFor("id:trustme-dashboard", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  // A phone starts with the drawer closed, and what is in it does not show.
  if (options.platform !== "android") await app.waitFor("id:trustme-agent-row-aurora", { timeout: 20_000 });
  return app;
}

async function shot(app: App, dir: "agents-ui-web" | "android", name: string) {
  await app.wait(450);
  const path = dir === "android" ? `artifacts/mobile/android/agents-ui-${name}.png` : `artifacts/agents-ui/web/${name}.png`;
  await app.screenshot(path);
}

test("web: Trustme Dashboard, sharing, agent conversation and side panel column", async () => {
  const app = await start({ platform: "macos", width: 1200, height: 800 });
  if (!app) return;
  expect(app.shows("id:trustme-dashboard")).toBe(true);
  await shot(app, "agents-ui-web", "01-dashboard");
  // Sharing card over the Dashboard.
  await app.press("id:trustme-agent-share-harbor-api");
  await app.waitFor("id:trustme-share-dialog");
  await app.waitFor("id:trustme-share-person-robin");
  await shot(app, "agents-ui-web", "02-share-dialog");
  await app.press("id:trustme-share-dialog-close");
  await app.waitFor("id:trustme-share-dialog", { state: "gone" });
  // Aurora Helper's main conversation: header icon + name, and Sam's author line above the user message.
  await app.press("id:trustme-agent-row-aurora");
  await app.waitFor("id:workspace-header-agent-icon", { timeout: 20_000 });
  await app.waitFor("id:session-header");
  await app.waitFor("id:user-message-author");
  await app.waitUntil(() => (app.storage()[ROUTE_NOW_KEY] ?? "").includes("ses_fx_idle"));
  await shot(app, "agents-ui-web", "03-agent-conversation");
  // Chats and files: the agent's folder, read only, over the conversation.
  await app.press("id:trustme-chat-more");
  await app.waitFor("id:trustme-chat-files");
  await app.press("id:trustme-chat-files");
  await app.waitFor("id:trustme-files");
  await shot(app, "agents-ui-web", "04-files");
  await app.press("id:trustme-more-dialog-close");
  await app.waitFor("id:trustme-more-dialog", { state: "gone" });
  // Signal Lab's own icon override in the header, with the side panel still open beside it.
  await app.press("id:trustme-agent-row-signal-lab");
  await app.waitFor("id:session-header");
  await app.waitUntil(() => (app.storage()[ROUTE_NOW_KEY] ?? "").includes("ses_fx_working"));
  await app.waitFor("id:workspace-header-agent-icon");
  await shot(app, "agents-ui-web", "05-agent-icon-override");
  app.dispose();
}, 240_000);

test("android: Trustme Dashboard, drawer, sharing sheet, conversation and chats sheet", async () => {
  const app = await start({ platform: "android" });
  if (!app) return;
  await app.waitFor("id:trustme-waiting-harbor-api", { timeout: 20_000 });
  await shot(app, "android", "01-dashboard");
  // The sidebar drawer.
  await app.press("id:header-menu-button");
  await app.waitFor("id:trustme-sidebar");
  await app.waitFor("id:trustme-agent-row-harbor-api");
  await shot(app, "android", "02-sidebar-drawer");
  // The sharing sheet (a bottom sheet in the compact layout).
  await app.press("id:trustme-agent-share-harbor-api");
  await app.waitFor("id:trustme-share-dialog");
  await app.waitFor("id:trustme-share-person-robin");
  await shot(app, "android", "03-share-sheet");
  await app.press("id:trustme-share-dialog-close");
  await app.waitFor("id:trustme-share-dialog", { state: "gone" });
  // Aurora Helper's main conversation (opened from the drawer; the drawer closes): header icon + agent name,
  // and Sam's author line above the user message.
  await app.press("id:trustme-agent-row-aurora");
  await app.waitFor("id:session-header", { timeout: 20_000 });
  await app.waitFor("id:workspace-header-agent-icon");
  await app.waitFor("id:user-message-author");
  await app.waitUntil(() => (app.storage()[ROUTE_NOW_KEY] ?? "").includes("ses_fx_idle"));
  await shot(app, "android", "04-agent-conversation");
  // The header's chat icon opens the agent's chats and files as a sheet.
  await app.press("id:trustme-chat-more");
  await app.waitFor("id:trustme-more-dialog");
  await shot(app, "android", "05-chats-sheet");
  app.dispose();
}, 240_000);
