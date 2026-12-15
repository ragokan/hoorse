// The shell reports the user's touches to core's interaction clock (the root view's onTouchStart/Move/End/Cancel
// call `noteInteraction`), so the phone preload (core/cache/preload.ts) waits until they have been quiet. A scroll
// is a touch the scroll view takes over: its cancel counts too.
//   nsh test src/app/interaction.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./testing/interaction-app.tsx";
const PHONE = { platform: "android" as const, width: 412, height: 915 };
const DESKTOP = { platform: "macos" as const, width: 1200, height: 800 };

const count = (app: App) => Number((app.texts().find((t) => t.startsWith("interactions:")) ?? "interactions:-1").slice("interactions:".length));

for (const [name, size] of [["a phone", PHONE], ["the Mac", DESKTOP]] as const) {
  test(`${name}: a touch down, its moves, its lift and a cancel each note an interaction, even under a view that stops them`, async () => {
    using app = await open(ENTRY, size);
    if (size === PHONE) {
      // The launch cover takes the touches until the first screen is drawn; then the drawer holds the probe.
      await app.waitFor("id:launch-cover", { state: "gone" });
    }
    await app.waitFor("id:probe-touch-target");
    const before = count(app);
    expect(before >= 0).toBe(true);
    await app.touch([{ id: 1, actions: [{ type: "down", target: "id:probe-touch-target" }] }]);
    await app.waitUntil(() => count(app) === before + 1);
    await app.touch([{ id: 1, actions: [{ type: "move", position: { x: 20, y: 30 } }, { type: "move", position: { x: 20, y: 60 } }] }]);
    await app.waitUntil(() => count(app) >= before + 2);
    const moved = count(app);
    await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
    await app.waitUntil(() => count(app) === moved + 1);
    // The scroll view taking a touch over cancels it.
    await app.touch([{ id: 2, actions: [{ type: "down", target: "id:probe-touch-target" }, { type: "cancel" }] }]);
    await app.waitUntil(() => count(app) === moved + 3);
  });
}
