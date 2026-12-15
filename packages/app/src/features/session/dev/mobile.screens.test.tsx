// Real mobile rendering of the session and its timeline (the script supplies the device's viewport): the iPad
// simulator is wide (the stacked header, tool calls expand in place), the Android emulator compact (the floating
// header, the tool call sheet, stacked card actions, the menu as a sheet), and code blocks in each theme's syntax
// colours on the default theme and on Monokai Pro, a second palette (every theme is dark, as in the source). Saved to
// artifacts/mobile/<platform>/.
//   scripts/device-test.sh ios src/features/session/dev/mobile.screens.test.tsx
//   scripts/device-test.sh android src/features/session/dev/mobile.screens.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const APP_SETTINGS_KEY = "@hoorse:app-settings";

async function start(sessionId: string, options: { fixture?: object; theme?: string } = {}): Promise<App> {
  const storage = {
    [ROUTE_KEY]: sessionId,
    ...(options.fixture ? { [FIXTURE_KEY]: JSON.stringify(options.fixture) } : {}),
    ...(options.theme ? { [APP_SETTINGS_KEY]: JSON.stringify({ theme: options.theme }) } : {}),
  };
  const app = await open("./Entry.tsx", { storage, colorScheme: "dark" });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]));
  return app;
}

async function shot(app: App, name: string) {
  await app.wait(500);
  try {
    await app.screenshot(`artifacts/mobile/${app.storage()["harness.platform"]}/session-${name}.png`);
  } catch (error) {
    // A headless run draws nothing: there it only walks the screens.
    if (!/real platform/.test(String(error))) throw error;
  }
}

const compact = (app: App) => app.shows("id:session-header >> id:compact-header");
const last = (app: App, selector: string) => `${selector} >> nth=${app.count(selector) - 1}`;

test("native session: header, menu and tool call details", async () => {
  using app = await start(fixtureIds.longTimeline);
  await app.waitFor("text:Finish the loop conversion and run the whole suite.");
  await shot(app, "01-timeline");
  expect(app.count("id:floating-header")).toBe(compact(app) ? 1 : 0);

  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-menu");
  await shot(app, "02-header-menu");
  if (compact(app)) await app.back();
  else await app.keyboard.press("escape");
  await app.wait(400);

  await app.press(last(app, "id:tool-call-badge-header"));
  if (compact(app)) {
    await app.waitFor("id:tool-call-sheet");
    await shot(app, "03-tool-call-sheet");
    await app.press("id:tool-call-sheet-close");
    await app.waitFor("id:tool-call-sheet", { state: "gone" });
  } else {
    await app.waitFor("id:tool-call-badge-details");
    await shot(app, "03-tool-call-inline");
  }
}, 180_000);

test("native session: autocomplete above the composer", async () => {
  using app = await start(fixtureIds.idle);
  await app.waitFor("id:message-input");
  await app.type("id:message-input", "/");
  await app.waitFor("id:composer-autocomplete");
  await shot(app, "04-autocomplete");
}, 120_000);

test("native session: permission and question cards", async () => {
  using permission = await start(fixtureIds.needsPermission);
  await permission.waitFor("id:permission-request-card");
  await shot(permission, "05-permission");
  using question = await start(fixtureIds.needsAnswer);
  await question.waitFor("id:question-form-card");
  await shot(question, "06-question");
}, 120_000);

test("native session: a sub-agent's notice, images and the lightbox", async () => {
  using app = await start("ses_tl_media");
  await app.waitFor("id:agent-message-row");
  await shot(app, "07-media");
  // The last reply's stored originals.
  await app.waitFor("label:Open release.png");
  await app.press("label:Open release.png");
  await app.waitFor("id:attachment-lightbox-image", { timeout: 10_000 });
  await shot(app, "08-lightbox");
}, 120_000);

// The reply's Python, diff and TypeScript blocks take the theme's syntax colours (nsh #6065): the default
// Monokai Pro Darker (Spectrum) and Monokai Pro, a second palette.
const CODE_COLORS = {
  default: { keyword: "#fc618dff", title: "#7bd88fff", string: "#fce566ff", comment: "#8b888fff" },
  monokaiPro: { keyword: "#ff6188ff", title: "#a9dc76ff", string: "#ffd866ff", comment: "#939293ff" },
} as const;
for (const theme of ["default", "monokaiPro"] as const) {
  test(`native session: code block colors (${theme} theme)`, async () => {
    const colors = CODE_COLORS[theme];
    using app = await start(TIMELINE_FIXTURE_IDS.codeReply, { fixture: { codeReply: true }, theme: theme === "default" ? undefined : theme });
    await app.waitFor("text:/export async function retry/");
    // A language's first block shows plain until the native parse lands.
    await app.waitUntil(() => app.spanStyle("text:export >> nth=0").color === colors.keyword, { timeout: 10_000 });
    await app.waitUntil(() => app.spanStyle("text:Policy >> nth=0").color === colors.title, { timeout: 10_000 });
    await shot(app, `09-code-${theme}`);
    const string = app.spanStyle("text:\"done\"");
    expect(string.color).toBe(colors.string);
    expect(string.italic).toBe(false);
    const comment = app.spanStyle("text:/# the default/");
    expect(comment.color).toBe(colors.comment);
    expect(comment.italic).toBe(true);
  }, 120_000);
}
