// P3 probe: per-switch counters (first vs later switches).
import { open, test, type App } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const storage = (big: number) => ({
  "@hoorse:dev/session-route": fixtureIds.longTimeline,
  "@hoorse:dev/session-fixture": "{}",
  "@hoorse:dev/session-sidebar": "1",
  "@hoorse:dev/session-big": String(big),
});
const c = (app: App) => app.workCounts();
const d = (a: ReturnType<typeof c>, b: ReturnType<typeof c>) => ({ ops: b.ops - a.ops, commits: b.commits - a.commits, mountItems: b.mountItems - a.mountItems, layouts: b.layouts - a.layouts, textMeasures: b.textMeasures - a.textMeasures });

for (const big of [200, 2000]) {
  test("p3 switch per-step, history " + big, async () => {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage: storage(big) });
    await app.waitFor("id:session-composer", { timeout: 20_000 });
    await app.wait(1500);
    const heavy = "id:sidebar-session-row-" + fixtureIds.longTimeline;
    const light = "id:sidebar-session-row-" + fixtureIds.idle;
    await app.waitFor(light, { timeout: 20_000 });
    const rows: unknown[] = [];
    for (let i = 0; i < 6; i++) {
      for (const [name, row] of [["to-light", light], ["to-heavy", heavy]] as const) {
        const before = c(app);
        console.log("PROFILE-SWITCH " + name);
        await app.press(row);
        await app.waitFor("id:session-composer", { timeout: 10_000 });
        await app.wait(400);
        rows.push({ i, name, ...d(before, c(app)) });
      }
    }
    console.log("P3 " + JSON.stringify({ big, rows }));
    app.dispose();
  }, 180_000);
}

test("p3 trace", async () => {
  const app = await open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage: storage(2000) });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  const heavy = "id:sidebar-session-row-" + fixtureIds.longTimeline;
  const light = "id:sidebar-session-row-" + fixtureIds.idle;
  await app.waitFor(light, { timeout: 20_000 });
  for (let i = 0; i < 3; i++) {
    await app.press(light); await app.wait(600);
    console.log("P3-MARK to-heavy " + i);
    await app.press(heavy); await app.wait(600);
    console.log("P3-MARK end " + i);
  }
  app.dispose();
}, 180_000);

test("p3 census", async () => {
  for (const big of [200, 2000]) {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage: storage(big) });
    await app.waitFor("id:session-composer", { timeout: 20_000 });
    await app.wait(1500);
    const sels = ["id:chat-outline-rail", "id:chat-outline-pill", "role:tab", "id:agent-stream-list", "id:session-composer", "id:session-screen", "id:session-requests"];
    console.log("P3-CENSUS " + big + " " + JSON.stringify(Object.fromEntries(sels.map((q) => [q, app.count(q)]))));
    app.dispose();
  }
}, 180_000);

for (const big of [200, 2000]) {
  test("p3 native switch, history " + big, async () => {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage: storage(big) });
    await app.waitFor("id:session-composer", { timeout: 30_000 });
    await app.wait(1500);
    const heavy = "id:sidebar-session-row-" + fixtureIds.longTimeline;
    const light = "id:sidebar-session-row-" + fixtureIds.idle;
    await app.waitFor(light, { timeout: 20_000 });
    // warm both pages once
    await app.press(light); await app.wait(500); await app.press(heavy); await app.wait(500);
    console.log("P3N-START history=" + big);
    const times: Record<string, number[]> = { "to-light": [], "to-heavy": [] };
    for (let i = 0; i < 10; i++) {
      for (const [name, row] of [["to-light", light], ["to-heavy", heavy]] as const) {
        const t0 = Date.now();
        await app.press(row);
        times[name]!.push(Date.now() - t0);
        await app.wait(300);
      }
    }
    console.log("P3N-END");
    console.log("P3N " + JSON.stringify({ big, times }));
    app.dispose();
  }, 240_000);
}
