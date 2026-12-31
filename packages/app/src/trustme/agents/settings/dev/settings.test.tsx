// Headless tests of the agent settings sheet, the new agent dialog and sharing over the fixture daemon.
import { expect, open, test } from "nsh/test";
import { alertShown, cancelAlerts, confirmAlerts } from "../../../../testing/alerts";
import { FOLDERS, fixtureIds } from "../../../../core/fixtures";
import { warmUp } from "../../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "android" as const, width: 412, height: 915 };
const ROUTE_KEY = "@hoorse:app/last-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-settings-scenario";
const CALLS_KEY = "@hoorse:dev/trustme-settings-calls";

type Window = { platform: "macos" | "android"; width: number; height: number };
const at = (scenario: string, window: Window = WINDOW) => ({
  ...window,
  storage: { [ROUTE_KEY]: JSON.stringify({ kind: "dashboard" }), [SCENARIO_KEY]: scenario },
});
type App = Awaited<ReturnType<typeof open>>;
const calls = (app: App) => (JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as [string, Record<string, unknown>][]).filter(([method]) => method !== "trustme.agent.settings");
const lastCall = (app: App, method: string) => calls(app).findLast(([name]) => name === method)?.[1];

await warmUp(ENTRY, at("owner"));

test("the owner's sheet shows General, Instructions, Tools and Sharing; saving sends only what changed", async () => {
  const app = await open(ENTRY, at("owner"));
  await app.waitFor("id:trustme-settings-dialog");
  await app.waitFor("id:trustme-settings-general");
  expect(app.texts()).toContain("Harbor Assistant · Settings");
  expect(app.enabled("id:trustme-settings-save")).toBe(false);
  // The fields show what the agent has (the web target showed them empty when they only took a default value).
  expect(app.value("id:trustme-settings-name")).toBe("Harbor Assistant");
  await app.press("id:trustme-settings-tab-instructions");
  await app.waitFor("id:trustme-settings-instructions-text");
  expect(app.value("id:trustme-settings-instructions-text")).toContain("Keep the harbour schedule.");
  expect(app.texts().some((text) => text.includes("What it always keeps in mind."))).toBe(true);
  await app.press("id:trustme-settings-tab-tools");
  await app.waitFor("id:trustme-settings-gmail");
  expect(String(app.accessibility("id:trustme-settings-gmail-switch")?.checked)).toBe("true");
  expect(String(app.accessibility("id:trustme-settings-browser-switch")?.checked)).toBe("false");
  expect(app.texts().some((text) => text.includes("only works when the person whose browser it is asks"))).toBe(true);
  // Web search and pictures are on for this agent; turning pictures off sends just that.
  expect(String(app.accessibility("id:trustme-settings-web-switch")?.checked)).toBe("true");
  expect(String(app.accessibility("id:trustme-settings-images-switch")?.checked)).toBe("true");
  await app.press("id:trustme-settings-images-switch");
  await app.press("id:trustme-settings-browser-switch");
  await app.press("id:trustme-settings-message-aurora-switch");
  await app.press("id:trustme-settings-tab-general");
  await app.waitFor("id:trustme-settings-name");
  await app.press("id:trustme-settings-thinking-xhigh");
  expect(app.enabled("id:trustme-settings-save")).toBe(true);
  await app.press("id:trustme-settings-save");
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  expect(lastCall(app, "trustme.agent.update")).toEqual({
    directory: FOLDERS.harbor,
    model: "claude-agent/claude-sonnet-5-6#xhigh",
    browser: true,
    images: false,
    messageAgents: [FOLDERS.aurora],
  });
  app.dispose();
});

test("saving another thinking level moves the helper's chats to it, and only those; one that failed is said and tried again", async () => {
  const model = { providerID: "claude-agent", id: "claude-sonnet-5-6", variant: "xhigh" };
  const moved = (app: App) => JSON.parse(app.storage()[CALLS_KEY + "-models"] ?? "{}") as Record<string, unknown>;
  const save = async (app: App) => {
    await app.waitFor("id:trustme-settings-general");
    await app.press("id:trustme-settings-thinking-xhigh");
    await app.press("id:trustme-settings-save");
  };
  using app = await open(ENTRY, at("owner"));
  await save(app);
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  const chats = moved(app);
  expect(chats[fixtureIds.needsPermission]).toEqual(model);
  expect(chats[fixtureIds.idle]).toBeUndefined();
  for (const value of Object.values(chats)) expect(value).toEqual(model);
  using half = await open(ENTRY, at("half"));
  await save(half);
  await half.waitFor("text:The settings are saved, but not every chat got the new model. Save again to finish.");
  await half.press("id:trustme-settings-save");
  await half.waitFor("id:trustme-settings-dialog", { state: "gone" });
  expect(Object.keys(moved(half)).sort()).toEqual(Object.keys(chats).sort());
});

test("a chat still on another model can be moved with nothing else to save", async () => {
  using app = await open(ENTRY, at("stray"));
  await app.waitFor("id:trustme-settings-strays");
  expect(app.enabled("id:trustme-settings-save")).toBe(true);
  await app.press("id:trustme-settings-save");
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  // Only that chat moves, and the settings are not written again.
  expect(JSON.parse(app.storage()[CALLS_KEY + "-models"]!)).toEqual({ [fixtureIds.needsPermission]: { providerID: "claude-agent", id: "claude-sonnet-5-6", variant: "high" } });
  expect(lastCall(app, "trustme.agent.update")).toBeUndefined();
});

test("the owner shares per person at once and archives after confirming", async () => {
  const app = await open(ENTRY, at("owner"));
  await app.waitFor("id:trustme-settings-dialog");
  await app.waitFor("id:trustme-settings-general");
  await app.press("id:trustme-settings-tab-sharing");
  await app.waitFor("id:trustme-share-person-robin");
  expect(String(app.accessibility("id:trustme-share-switch-sam")?.checked)).toBe("true");
  expect(String(app.accessibility("id:trustme-share-switch-robin")?.checked)).toBe("false");
  await app.press("id:trustme-share-switch-robin");
  await app.waitUntil(() => lastCall(app, "trustme.agent.share") !== undefined);
  expect(lastCall(app, "trustme.agent.share")).toEqual({ directory: FOLDERS.harbor, sharedWith: ["sam", "robin"] });
  await app.press("id:trustme-share-switch-sam");
  await app.waitUntil(() => (lastCall(app, "trustme.agent.share")?.sharedWith as string[]).length === 1);
  expect(lastCall(app, "trustme.agent.share")).toEqual({ directory: FOLDERS.harbor, sharedWith: ["robin"] });
  confirmAlerts(app);
  await app.press("id:trustme-settings-archive-button");
  await alertShown(app);
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  expect(lastCall(app, "trustme.agent.archive")).toEqual({ directory: FOLDERS.harbor, archived: true });
  app.dispose();
});

test("the owner deletes after a confirmation that names the agent and says its chats and memories go too", async () => {
  const app = await open(ENTRY, at("owner"));
  await app.waitFor("id:trustme-settings-dialog");
  await app.waitFor("id:trustme-settings-general");
  expect(app.texts()).toContain("Harbor Assistant");
  await app.press("id:trustme-settings-tab-sharing");
  await app.waitFor("id:trustme-settings-delete-button");
  expect(app.texts()).toContain("Deletes this helper for everyone, with its chats and memories.");
  cancelAlerts(app);
  await app.press("id:trustme-settings-delete-button");
  const alert = await alertShown(app);
  expect(alert.title).toBe("Delete Harbor Assistant?");
  expect(alert.message).toBe("Harbor Assistant, its chats and its memories are deleted for everyone it's shared with. Running chats stop first.");
  expect(lastCall(app, "trustme.agent.delete")).toBeUndefined();
  confirmAlerts(app);
  await app.press("id:trustme-settings-delete-button");
  await alertShown(app);
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  expect(lastCall(app, "trustme.agent.delete")).toEqual({ directory: FOLDERS.harbor });
  expect(lastCall(app, "trustme.agent.archive")).toBeUndefined();
  await app.waitUntil(() => !app.texts().includes("Harbor Assistant"));
  app.dispose();
});

test("a person it is shared with reads the settings and who owns it; nothing to edit, share or archive", async () => {
  const app = await open(ENTRY, at("shared"));
  await app.waitFor("id:trustme-settings-dialog");
  await app.waitFor("id:trustme-settings-readonly");
  expect(app.texts()).toContain("Owned by Alex");
  expect(app.texts().some((text) => text.includes("Only its owner can change"))).toBe(true);
  for (const id of ["trustme-settings-save", "trustme-settings-tabs", "trustme-share-switch-robin", "trustme-settings-archive-button", "trustme-settings-delete-button", "trustme-settings-gmail-switch"])
    expect(app.shows(`id:${id}`)).toBe(false);
  expect(calls(app).filter(([method]) => method === "trustme.agent.update")).toEqual([]);
  await app.press("id:trustme-settings-close");
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  app.dispose();
});

test("a refused save shows the daemon's text and keeps the sheet open", async () => {
  const app = await open(ENTRY, at("refuse"));
  await app.waitFor("id:trustme-settings-dialog");
  await app.waitFor("id:trustme-settings-general");
  await app.press("id:trustme-settings-tab-tools");
  await app.press("id:trustme-settings-browser-switch");
  await app.press("id:trustme-settings-save");
  await app.waitFor("id:trustme-settings-error");
  expect(app.texts()).toContain("No such agent");
  expect(app.shows("id:trustme-settings-dialog")).toBe(true);
  await app.press("id:trustme-settings-save");
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  app.dispose();
});

test("creating an agent sends its name, picture, model and instructions and opens its conversation", async () => {
  const app = await open(ENTRY, at("new"));
  await app.waitFor("id:trustme-new-agent-dialog");
  expect(app.enabled("id:trustme-new-agent-create")).toBe(false);
  await app.type("id:trustme-new-agent-name", "Garden Helper");
  await app.press("id:trustme-new-agent-picture-color-2f9e44");
  await app.press("id:trustme-new-agent-thinking-medium");
  await app.type("id:trustme-new-agent-instructions", "Water the plants.");
  await app.press("id:trustme-new-agent-create");
  await app.waitFor("id:trustme-new-agent-dialog", { state: "gone" });
  expect(lastCall(app, "trustme.agent.create")).toEqual({
    name: "Garden Helper",
    model: "claude-agent/claude-sonnet-5-6#medium",
    icon: "bot",
    color: "#2f9e44",
    instructions: "Water the plants.",
  });
  await app.waitUntil(() => app.storage()["@hoorse:dev/trustme-settings-route"]?.includes("session") === true);
  app.dispose();
});

test("on a phone the sheet opens full height with 44 pt press areas", async () => {
  const app = await open(ENTRY, at("owner", PHONE));
  await app.waitFor("id:trustme-settings-dialog");
  await app.waitFor("id:trustme-settings-general");
  // The footer is the last part of the sheet to slide onto the screen.
  await app.waitFor("id:trustme-settings-save");
  await app.waitFor("id:trustme-settings-cancel");
  const ids = ["trustme-settings-tab-general", "trustme-settings-tab-instructions", "trustme-settings-tab-tools", "trustme-settings-tab-sharing", "trustme-settings-thinking-high", "trustme-settings-save", "trustme-settings-cancel", "trustme-settings-picture-color-2f9e44", "trustme-settings-picture-upload"];
  const short = ids.map((id) => [id, app.layout(`id:${id}`)?.height ?? 0] as const).filter(([, height]) => height < 44);
  expect(short).toEqual([]);
  app.dispose();
});

// KNOWN VIOLATION (app-wide, reported to the manager): the shared TextField (src/ui/controls/fields.tsx) is a 44 pt
// box on touch, but only its inner Input (one 21 pt line) takes a tap; the box has no press handler and the field
// chrome passes no hitSlop (only chrome="settings" does). The agent-name field is that shared field, unchanged.
// This test pins the 21 pt so it fails the day the shared field is fixed; then move "trustme-settings-name" into the
// 44 pt list above and delete this test.
test("KNOWN VIOLATION: the name field's tap target is the shared field's 21 pt input, not 44 pt", async () => {
  const app = await open(ENTRY, at("owner", PHONE));
  await app.waitFor("id:trustme-settings-dialog");
  await app.waitFor("id:trustme-settings-general");
  expect(app.layout("id:trustme-settings-name")!.height).toBeLessThan(44);
  app.dispose();
});