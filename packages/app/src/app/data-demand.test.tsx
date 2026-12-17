// Pausing data demand while the app is hidden (testing/data-demand-app.tsx). Headless only:
// `setLifecycle` is, and a macOS test window is not the frontmost app's (no `actively` demand).
import { expect, open, test } from "nsh/test";
import { warmUp } from "../testing/warm-up";

const ENTRY = "./testing/data-demand-app.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1100, height: 760 };

await warmUp(ENTRY, WINDOW);
const line = (app: { texts(): string[] }, prefix: string) => app.texts().find((t) => t.startsWith(prefix)) ?? "";
const count = (app: { texts(): string[] }, key: string) => Number(new RegExp(`${key}:(\\d+)`).exec(line(app, "polls:"))![1]);

// A poll in flight when demand pauses (or a frame not yet rendered) can land after a fixed
// wait under load. Wait until the count is unchanged across two reads one poll interval
// (100 ms) apart, then return it; the assertions after still check that it stays put.
const settled = async (
  app: { texts(): string[]; wait(ms: number): Promise<void> },
  key: string,
) => {
  let prev = count(app, key);
  for (let i = 0; i < 50; i++) {
    await app.wait(100);
    const now = count(app, key);
    if (now === prev) return now;
    prev = now;
  }
  return prev;
};

test("readers pause while the app is hidden and resume when it comes back", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:readers");
  expect(line(app, "demand")).toBe("demand starts:1 stops:0 retained:1 gated:1");
  // The first poll runs at once, then every 100 ms.
  await app.waitUntil(() => count(app, "polls") >= 3 && count(app, "active") >= 3);

  // Another app in front: still seen, so data stays active; `actively` readers pause.
  await app.setLifecycle("inactive");
  const activeAtInactive = await settled(app, "active");
  const pollsAtInactive = count(app, "polls");
  await app.wait(400);
  expect(count(app, "active")).toBe(activeAtInactive);
  expect(count(app, "polls") >= pollsAtInactive + 2).toBe(true);
  expect(line(app, "demand")).toBe("demand starts:1 stops:0 retained:1 gated:1");

  // Hidden: everything stops; the resource is released.
  await app.setLifecycle("background");
  await app.waitUntil(() => line(app, "demand") === "demand starts:1 stops:1 retained:0 gated:0");
  const pollsHidden = await settled(app, "polls");
  await app.wait(400);
  expect(count(app, "polls")).toBe(pollsHidden);

  // Back: demand starts again, and a stale poll runs at once.
  await app.setLifecycle("active");
  await app.waitUntil(() => line(app, "demand") === "demand starts:2 stops:1 retained:1 gated:1");
  await app.waitUntil(() => count(app, "polls") > pollsHidden && count(app, "active") > activeAtInactive);

  // The reader's own condition.
  await app.press("id:toggle-when");
  await app.waitUntil(() => line(app, "demand").endsWith("gated:0"));
  await app.press("id:toggle-when");
  await app.waitUntil(() => line(app, "demand").endsWith("gated:1"));

  // The owner gone: released and stopped.
  await app.press("id:unmount");
  await app.waitUntil(() => line(app, "demand") === "demand starts:2 stops:2 retained:0 gated:0");
  const pollsGone = await settled(app, "polls");
  await app.wait(300);
  expect(count(app, "polls")).toBe(pollsGone);
  app.dispose();
});

test("an archived open is remembered as the live session once the screen asks", async () => {
  const live = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": JSON.stringify({ kind: "history" }) } });
  await app.waitFor("id:readers");
  await app.press("id:remember-archived");
  await app.waitUntil(() => app.storage()["@hoorse:app/last-route"] === live);
  app.dispose();
});