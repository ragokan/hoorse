// The sidebar's Usage line reads only while the sidebar shows (useRetainedRead): it stays mounted while the
// sidebar is collapsed, where a source nothing has read reads once and nothing more (dev/RetainedReadEntry.tsx).
import { expect, open, test } from "nsh/test";

const ENTRY = "./RetainedReadEntry.tsx";
type App = Awaited<ReturnType<typeof open>>;
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const panel = (open: boolean) => JSON.stringify({ agentListOpen: open, focusModeEnabled: false, sidebarWidth: 320 });
const at = (sidebar: boolean, storage: Record<string, string> = {}, clock?: {}) => ({
  platform: "macos" as const,
  width: 1100,
  height: 760,
  ...(clock ? { clock } : {}),
  storage: { "@hoorse:app/last-route": SESSION, "@hoorse:app/panel-state": panel(sidebar), ...storage },
});
function reads(app: App) {
  const line = app.texts().find((text) => text.startsWith("quota:")) ?? "";
  const quota = Number(line.split(":")[1] ?? -1);
  return { quota };
}

test("a hidden sidebar reads its sources once at the start, then only while it shows", async () => {
  const app = await open(ENTRY, at(false));
  await app.waitFor("id:reads");
  await app.waitUntil(() => reads(app).quota === 1);
  await app.press("id:pool-event");
  await app.press("id:pool-event");
  await app.wait(300);
  expect(reads(app)).toEqual({ quota: 1 });

  // Shown: it reads once more, and the pool again on its events.
  await app.press("id:toggle");
  await app.waitUntil(() => reads(app).quota === 2);
  await app.waitFor("id:sidebar-usage");
  await app.press("id:pool-event");
  await app.waitUntil(() => reads(app).quota === 3);

  // Hidden again: events read nothing and the line keeps its figures.
  await app.press("id:toggle");
  await app.press("id:pool-event");
  await app.press("id:pool-event");
  await app.wait(300);
  expect(reads(app).quota).toBe(3);
  await app.press("id:toggle");
  await app.waitUntil(() => reads(app).quota === 4);
  await app.wait(300);
  expect(reads(app).quota).toBe(4);
  app.dispose();
});

test("a down pool is retried only while the sidebar shows", async () => {
  const app = await open(ENTRY, at(true, { "@hoorse:dev/retained-pool": "down" }, {}));
  await app.waitFor("id:reads");
  await app.waitUntil(() => reads(app).quota >= 1);
  const first = reads(app).quota;
  // Shown, the pool is tried again (the read's own recovery, then the pool's backoff from 5 s).
  await app.clock!.runFor(5_000);
  await app.waitUntil(() => reads(app).quota > first);

  await app.press("id:toggle");
  await app.wait(50);
  const hidden = reads(app).quota;
  await app.clock!.runFor(120_000);
  expect(reads(app).quota).toBe(hidden);
  await app.press("id:toggle");
  await app.waitUntil(() => reads(app).quota > hidden);
  app.dispose();
});

test("a pool that was down at a hidden start is not retried while hidden", async () => {
  const app = await open(ENTRY, at(false, { "@hoorse:dev/retained-pool": "down" }, {}));
  await app.waitFor("id:reads");
  await app.waitUntil(() => reads(app).quota === 1);
  await app.clock!.runFor(120_000);
  expect(reads(app).quota).toBe(1);
  await app.press("id:toggle");
  await app.waitUntil(() => reads(app).quota === 2);
  app.dispose();
});