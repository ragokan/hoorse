// Escape in the integrated app (testing/escape-app.tsx, dev/FixtureApp.tsx plus probes): an open ui
// Menu, Popover or Dialog takes Escape before a shell shortcut on the key (Settings' close), and a
// screen's own Escape binding keeps the key when the shell re-binds its shortcuts.
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/escape-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const state = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("route:")) ?? "";

async function openApp(where: "session" | "settings") {
  const app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:escape-state");
  await app.waitUntil(() => state(app).startsWith("route:session"));
  if (where === "settings") {
    await app.keyboard.press("mod+,");
    await app.waitUntil(() => state(app).startsWith("route:settings"));
  }
  return app;
}

for (const where of ["session", "settings"] as const) {
  test(`Escape closes a ui Menu, Popover, Dialog and confirm dialog on ${where}, and only then leaves the page`, async () => {
    const app = await openApp(where);
    const cases = [
      { open: "id:open-menu", opened: "menu:true", closed: "menu:false" },
      { open: "id:open-popover", opened: "popover:true", closed: "popover:false" },
      { open: "id:open-dialog", opened: "dialog:true", closed: "dialog:false" },
      { open: "id:open-confirm", opened: "confirm:open", closed: "confirm:false" },
    ];
    for (const c of cases) {
      await app.press(c.open);
      await app.waitUntil(() => state(app).includes(c.opened));
      await app.keyboard.press("escape");
      await app.wait(300);
      expect(`${c.open}: ${state(app)}`).toContain(c.closed);
      expect(`${c.open}: ${state(app)}`).toContain(`route:${where}`);
    }
    if (where === "settings") {
      // With nothing open, Escape is Settings' again.
      await app.keyboard.press("escape");
      await app.waitUntil(() => state(app).startsWith("route:session"));
    }
    app.dispose();
  });
}

test("a screen's own Escape binding keeps the key when the shell re-binds its shortcuts", async () => {
  const app = await openApp("settings");
  await app.press("id:own-escape");
  await app.keyboard.press("escape");
  await app.waitUntil(() => state(app).includes("own:1"));
  expect(state(app)).toContain("route:settings");
  // Registering any action makes the shell re-bind: Settings' Escape must not come back on top.
  await app.press("id:bump");
  await app.wait(100);
  await app.keyboard.press("escape");
  await app.wait(300);
  expect(state(app)).toContain("own:2");
  expect(state(app)).toContain("route:settings");
  // Once the screen lets the key go, Escape closes Settings.
  await app.press("id:own-escape");
  await app.keyboard.press("escape");
  await app.waitUntil(() => state(app).startsWith("route:session"));
  app.dispose();
});