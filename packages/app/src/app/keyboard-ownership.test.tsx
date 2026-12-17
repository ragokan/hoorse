// Overlay key ownership, the multi OverlaySlot and focus regions (testing/keyboard-ownership-app.tsx).
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/keyboard-ownership-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const state = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("route:")) ?? "";

async function openApp() {
  const app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:ownership-state");
  await app.waitUntil(() => state(app).startsWith("route:session"));
  return app;
}

test("a modal overlay owns every key: shell shortcuts stand down except the actions it allows", async () => {
  const app = await openApp();
  expect(state(app)).toContain("owns-escape:false owns-mod-n:false");
  await app.press("id:open-modal");
  await app.waitUntil(() => state(app).includes("modal:true owns-escape:true owns-mod-n:true"));
  await app.keyboard.press("mod+,");
  await app.wait(300);
  expect(state(app)).toContain("route:session");
  await app.keyboard.press("escape");
  await app.waitUntil(() => state(app).includes("modal:false owns-escape:false"));
  // Closed: the shortcut is the shell's again.
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => state(app).startsWith("route:settings"));
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => state(app).startsWith("route:session"));
  // An allowed action keeps its key under the modal.
  await app.press("id:open-modal-allowing");
  await app.waitUntil(() => state(app).includes("modal:true"));
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => state(app).startsWith("route:settings"));
  app.dispose();
});

test("OverlaySlot renders every registration", async () => {
  const app = await openApp();
  expect(app.shows("id:slot-a")).toBe(true);
  expect(app.shows("id:slot-b")).toBe(true);
  app.dispose();
});

test("a focus region's Cmd+A fires only while the focus is inside it", async () => {
  const app = await openApp();
  await app.press("id:show-region");
  // It takes the focus as it mounts: nothing else claims it.
  await app.waitUntil(() => state(app).includes("region:true"));
  await app.keyboard.press("mod+a");
  await app.waitUntil(() => state(app).includes("select-all:1"));
  await app.press("id:focus-elsewhere");
  await app.waitUntil(() => state(app).includes("region:false"));
  await app.keyboard.press("mod+a");
  await app.wait(200);
  expect(state(app)).toContain("select-all:1");
  await app.press("id:focus-region");
  await app.waitUntil(() => state(app).includes("region:true"));
  await app.keyboard.press("mod+a");
  await app.waitUntil(() => state(app).includes("select-all:2"));
  app.dispose();
});