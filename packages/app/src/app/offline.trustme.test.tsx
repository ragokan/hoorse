// The offline launch of offline.test.tsx on Trustme: the Dashboard from the last data, and whose data a device shows.
//   nsh test src/app/offline.trustme.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../testing/warm-up";
import { HOST_ID, PERSON_KEY, START_KEY, TRUSTME_KEY } from "./testing/offline-app";
import { ENTRY, DESKTOP, PHONE, ROUTE_KEY, CHAT, cacheKeys, warm, openList, NOTE } from "./testing/offline-kit";

await warmUp(ENTRY, { ...DESKTOP, storage: { [ROUTE_KEY]: CHAT } });

const DASHBOARD = JSON.stringify({ kind: "dashboard" });
const HOUSEHOLD = { [TRUSTME_KEY]: "1", [ROUTE_KEY]: DASHBOARD };

/** The Dashboard's sentence under the day: there once the helpers are known, from the host or from the device. */
const SUMMARY = "id:trustme-dashboard-summary";

const AWAY = "Your host is away, so nobody can tell who needs you.";

/** What only the host can know. */
const NOBODY_WAITS = "Nobody is waiting for you.";

const KEPT = ["trustme-agents", "trustme-people", "automations"].map((name) => `opencode-kept:${HOST_ID}:${name}`);

/** Every word in one part of the screen, as one string. */
const words = (app: App, selector: string) => app.texts(selector).join("\n");

/** Opens the sidebar, which names the person and lists every helper they can see. */
async function openHelpers(app: App, person: string) {
  await openList(app, PHONE, "id:trustme-agent-list");
  await app.waitUntil(() => app.texts("id:trustme-sidebar-person-name")[0] === person);
}

/** An online Trustme run as `person` on `storage`: the Dashboard read, so its values are kept. Returns the Storage it left. */
async function warmDashboard(person: string, storage: Record<string, string> = {}) {
  const app = await open(ENTRY, { ...PHONE, storage: { ...storage, ...HOUSEHOLD, [PERSON_KEY]: person } });
  await app.waitFor(SUMMARY, { timeout: 20_000 });
  await app.waitUntil(() => KEPT.every((key) => key in app.storage()));
  await app.waitUntil(() => cacheKeys(app).some((key) => key.includes("replica")));
  await app.wait(1200);
  const saved = app.storage();
  app.dispose();
  return saved;
}

test("trustme: a cold launch offline shows the Dashboard from the last data, and its helper opens the cached chat", async () => {
  const chat = await warm(PHONE);
  const saved = await warmDashboard("alex", chat);
  using app = await open(ENTRY, { ...PHONE, storage: { ...saved, ...HOUSEHOLD, [START_KEY]: "offline" } });
  await app.waitFor(SUMMARY, { timeout: 20_000 });
  // The helper that waits, and the schedule with the helper that runs it.
  expect(words(app, "id:trustme-dashboard-waiting")).toContain("Harbor Assistant");
  expect(words(app, "id:trustme-coming-up")).toContain("Morning standup notes");
  expect(words(app, "id:trustme-coming-up")).toContain("Aurora Helper");
  expect(words(app, "id:trustme-dashboard-offline-note")).toMatch(NOTE);
  // Nothing is claimed that the host would have to confirm.
  expect(app.count("id:trustme-dashboard-offline")).toBe(0);
  // The last requests stay, and answering them waits for the host.
  expect(app.texts()).toContain("Run a command on the computer?");
  expect(app.texts()).toContain("You can answer when your host is back.");
  for (const answer of ["id:trustme-request-yes", "id:trustme-request-no"])
    for (let n = 0; n < app.count(answer); n++) expect(app.enabled(`${answer} >> nth=${n}`)).toBe(false);
  expect(app.texts()).not.toContain(NOBODY_WAITS);
  // Every helper is in the sidebar; one whose conversation the device knows opens it, read-only.
  await openHelpers(app, "Alex");
  for (const helper of ["Aurora Helper", "Harbor Assistant", "Signal Lab"]) expect(words(app, "id:trustme-agent-list")).toContain(helper);
  await app.press("id:trustme-agent-row-aurora");
  await app.waitFor("id:user-message", { timeout: 20_000 });
  expect(app.texts().some((text) => text.startsWith("Done. The short answer"))).toBe(true);
});

test("trustme: a request that could not be read in an offline launch is read once the host is back", async () => {
  const saved = await warmDashboard("alex");
  using app = await open(ENTRY, { ...PHONE, storage: { ...saved, ...HOUSEHOLD, [START_KEY]: "offline" } });
  await app.waitFor("id:trustme-request-failed", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:offline-go-online");
  await app.waitFor("id:trustme-request-failed", { state: "gone" });
  expect(app.texts("id:trustme-request-rows").join("\n")).toContain("src/dispatch/backoff.ts");
});

test("trustme: a host lost in the middle of use keeps the Dashboard on screen", async () => {
  const saved = await warmDashboard("alex");
  using app = await open(ENTRY, { ...PHONE, storage: { ...saved, ...HOUSEHOLD } });
  await app.waitFor(SUMMARY, { timeout: 20_000 });
  // The launch cover fades out after the Dashboard is up (on a loaded host it is still there): a press beneath it is refused.
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:offline-go-offline");
  await app.waitUntil(() => app.texts().some((text) => NOTE.test(text)));
  expect(words(app, "id:trustme-dashboard-waiting")).toContain("Harbor Assistant");
  expect(words(app, "id:trustme-coming-up")).toContain("Morning standup notes");
  expect(words(app, "id:trustme-coming-up")).toContain("Aurora Helper");
  expect(app.texts()).not.toContain(NOBODY_WAITS);
  await openHelpers(app, "Alex");
  for (const helper of ["Aurora Helper", "Harbor Assistant", "Signal Lab"]) expect(words(app, "id:trustme-agent-list")).toContain(helper);
});

test("trustme: another person on the same device never sees the last person's helpers, and the cache becomes theirs", async () => {
  const alex = await warmDashboard("alex");
  expect(alex[KEPT[0]!]).toContain("Harbor Assistant");
  const app = await open(ENTRY, { ...PHONE, storage: { ...alex, ...HOUSEHOLD, [PERSON_KEY]: "robin" } });
  await app.waitFor(SUMMARY, { timeout: 20_000 });
  await openHelpers(app, "Robin");
  // Neither the sidebar nor the Dashboard behind it.
  expect(words(app, "id:trustme-agent-list")).toContain("Aurora Helper");
  expect(app.texts().join("\n")).not.toContain("Harbor Assistant");
  await app.waitUntil(() => (app.storage()[KEPT[1]!] ?? "").includes("robin") && !(app.storage()[KEPT[0]!] ?? "").includes("Harbor Assistant"));
  expect(JSON.stringify(app.storage())).not.toContain("Harbor Assistant");
  await app.wait(1200);
  const robin = app.storage();
  app.dispose();
  // Robin's cold launch offline: their own last data.
  using cold = await open(ENTRY, { ...PHONE, storage: { ...robin, ...HOUSEHOLD, [PERSON_KEY]: "robin", [START_KEY]: "offline" } });
  await cold.waitFor(SUMMARY, { timeout: 20_000 });
  // Robin's helpers have no request the device knows of; offline that is not "nobody is waiting".
  expect(cold.texts(SUMMARY)).toEqual([AWAY]);
  expect(cold.texts()).not.toContain(NOBODY_WAITS);
  await openHelpers(cold, "Robin");
  expect(words(cold, "id:trustme-agent-list")).toContain("Aurora Helper");
  expect(cold.texts().join("\n")).not.toContain("Harbor Assistant");
});
