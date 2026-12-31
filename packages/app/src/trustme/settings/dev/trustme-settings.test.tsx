// Headless tests of Trustme's Settings over the fake daemon (dev/daemon.ts): the Trustme list, Profile, Providers &
// Google, Archived agents (each person's own), and the phone layout. A provider key is typed once and never shown back.
import { expect, open, test } from "nsh/test";
import { alertShown, confirmAlerts } from "../../../testing/alerts";
import { FOLDERS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { slugOf } from "../format";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:dev/trustme-settings-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-settings-scenario";
const CALLS_KEY = "@hoorse:dev/trustme-settings-calls";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "macos" as const, width: 390, height: 844 };
const SECRET = "test-only-provider-key";

type App = Awaited<ReturnType<typeof open>>;
const at = (page: string, scenario = "default", window = WINDOW) => ({
  ...window,
  storage: { [ROUTE_KEY]: JSON.stringify({ kind: "settings", page }), [SCENARIO_KEY]: scenario },
});
const calls = (app: App) => JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as { method: string; input?: { name?: string; archived?: boolean } }[];
const hasCall = (app: App, method: string) => calls(app).some((call) => call.method === method);

await warmUp(ENTRY, at("profile"));

test("the Trustme list: Profile first, then Appearance, Providers & Google, Notifications, Archived agents, Devices, About", async () => {
  const app = await open(ENTRY, at("profile"));
  await app.waitFor("id:settings-section-profile", { timeout: 20_000 });
  const y = (id: string) => app.layout(`id:settings-section-${id}`)!.y;
  const order = ["profile", "appearance", "providers", "notifications", "archived", "devices", "about"];
  for (const id of order) expect(app.shows(`id:settings-section-${id}`)).toBe(true);
  for (let i = 1; i < order.length; i++) expect(y(order[i - 1]!)).toBeLessThan(y(order[i]!));
  for (const id of ["hosts", "projects", "models", "mcp", "logs", "shortcuts"]) expect(app.shows(`id:settings-section-${id}`)).toBe(false);
  expect(app.shows("id:settings-host-section-projects")).toBe(false);
  expect(app.shows("id:settings-add-host")).toBe(false);
  app.dispose();
});

test("Profile saves a new name through trustme.people.update, and Save waits for a change", async () => {
  const app = await open(ENTRY, at("profile"));
  await app.waitFor("id:profile-name", { timeout: 20_000 });
  expect(app.enabled("id:profile-name-save")).toBe(false);
  await app.clear("id:profile-name");
  await app.type("id:profile-name", "Alex Lane");
  await app.waitUntil(() => app.enabled("id:profile-name-save"));
  await app.press("id:profile-name-save");
  await app.waitUntil(() => hasCall(app, "trustme.people.update"));
  expect(calls(app).find((call) => call.method === "trustme.people.update")?.input?.name).toBe("Alex Lane");
  app.dispose();
});

test("Providers: a saved key is never shown again, and never reaches the daemon's recorded calls", async () => {
  const app = await open(ENTRY, at("providers"));
  await app.waitFor("id:provider-row-google", { timeout: 20_000 });
  expect(app.shows("id:provider-row-aigateway")).toBe(true);
  await app.press("id:provider-set-google");
  await app.waitFor("id:provider-key-google");
  await app.type("id:provider-key-google", SECRET);
  await app.press("id:provider-save-google");
  await app.waitUntil(() => hasCall(app, "trustme.provider.update"));
  await app.waitUntil(() => !app.shows("id:provider-form-google"));
  expect(app.texts().join("\n")).not.toContain(SECRET);
  expect(app.storage()[CALLS_KEY] ?? "").not.toContain(SECRET);
  app.dispose();
});

test("Providers: the AI Gateway says it needs no key and offers no key field; Google's key can be replaced", async () => {
  const app = await open(ENTRY, at("providers"));
  await app.waitFor("id:provider-row-aigateway", { timeout: 20_000 });
  const texts = app.texts();
  expect(texts).toContain("No key needed");
  expect(texts).toContain("AI Gateway");
  expect(texts.some((text) => text.startsWith("Image generation: "))).toBe(true);
  expect(texts.join("\n")).not.toMatch(/aigateway|bifrost|gomodel/i);
  // One badge says "Key saved" (Google's), and one button offers a key (Google's "Replace key"): none for the AI Gateway.
  expect(texts.filter((text) => text === "Key saved")).toHaveLength(1);
  expect(texts.filter((text) => /^(Set key|Replace key)$/.test(text))).toEqual(["Replace key"]);
  expect(app.count("id:provider-set-aigateway")).toBe(0);
  expect(app.count("id:provider-key-aigateway")).toBe(0);
  expect(app.count("id:provider-set-google")).toBe(1);
  expect(app.enabled("id:provider-test-aigateway")).toBe(true);
  app.dispose();
});

test("Providers: Test answers with the provider's result", async () => {
  const app = await open(ENTRY, at("providers"));
  await app.waitFor("id:provider-test-google", { timeout: 20_000 });
  await app.press("id:provider-test-google");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Works: the provider answered.")));
  expect(hasCall(app, "trustme.provider.test")).toBe(true);
  app.dispose();
});

test("Google: the account and the agents that use it; Disconnect asks first, then reads Not connected", async () => {
  const app = await open(ENTRY, at("providers"));
  await app.waitFor("id:google-connection", { timeout: 20_000 });
  expect(app.texts()).toContain("alex@example.test");
  expect(app.shows(`id:google-agent-${slugOf(FOLDERS.aurora)}`)).toBe(true);
  confirmAlerts(app);
  await app.press("id:google-disconnect");
  await alertShown(app);
  await app.waitFor("id:google-none", { timeout: 20_000 });
  expect(hasCall(app, "trustme.google.disconnect")).toBe(true);
  app.dispose();
});

test("Google: Connect opens the consent page; Check again reads the connection back", async () => {
  const app = await open(ENTRY, at("providers", "robin"));
  await app.waitFor("id:google-connect", { timeout: 20_000 });
  await app.press("id:google-connect");
  await app.waitFor("id:google-check");
  expect(hasCall(app, "trustme.google.connect")).toBe(true);
  await app.press("id:google-check");
  await app.waitFor("id:google-check");
  app.dispose();
});

test("Archived agents: the owner's archived agent restores, and the list empties", async () => {
  const app = await open(ENTRY, at("archived"));
  const restore = `id:archived-restore-${slugOf(FOLDERS.notes)}`;
  await app.waitFor(restore, { timeout: 20_000 });
  await app.press(restore);
  await app.waitFor("id:archived-empty", { timeout: 20_000 });
  const restored = calls(app).find((call) => call.method === "trustme.agent.archive");
  expect(restored?.input?.archived).toBe(false);
  app.dispose();
});

test("Archived agents: Robin sees none of Alex's archived agents", async () => {
  const app = await open(ENTRY, at("archived", "robin"));
  await app.waitFor("id:archived-empty", { timeout: 20_000 });
  expect(app.texts()).toContain("No archived helpers");
  expect(app.shows(`id:archived-restore-${slugOf(FOLDERS.notes)}`)).toBe(false);
  app.dispose();
});

test("Phone: the Settings list opens a page, and the page's Back returns to the list", async () => {
  const app = await open(ENTRY, at("", "default", PHONE));
  await app.waitFor("id:settings-section-providers", { timeout: 20_000 });
  await app.press("id:settings-section-providers");
  await app.waitFor("id:providers-page", { timeout: 20_000 });
  expect(app.texts()).toContain("Providers & Google");
  await app.press("id:header-back-button");
  await app.waitFor("id:settings-section-providers", { timeout: 20_000 });
  expect(app.shows("id:providers-page")).toBe(false);
  app.dispose();
});