// What a warm session switch costs in mounted views must not grow faster than it has to with the chat's history.
// The sessions page keeps the chats you switched between mounted and hidden, so a switch shows one and hides the
// other: the host mounts and unmounts every view of both trees. The outline rail draws one tick per prompt.
//
// Numbers (headless fixture, 1280x900, Entry with the long-timeline chat padded to N messages; a switch to the
// short chat, both pages warm, means over 4 switches; mountItems):
//   base:   history 200 -> 1394, history 2000 -> 2390 (the rail: 61 ticks -> 393 ticks, 3 views each)
//   lean:   history 200 -> 1339, history 2000 -> 1997 (2 views per tick: the growth is 658, the base's 996)
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const storage = (big: number) => ({
  "@hoorse:dev/session-route": fixtureIds.longTimeline,
  "@hoorse:dev/session-fixture": "{}",
  "@hoorse:dev/session-sidebar": "1",
  "@hoorse:dev/session-big": String(big),
});

async function warmSwitchCost(big: number): Promise<{ mountItems: number; ticks: number }> {
  using app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1280, height: 900, storage: storage(big) });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  const heavy = "id:sidebar-session-row-" + fixtureIds.longTimeline;
  const light = "id:sidebar-session-row-" + fixtureIds.idle;
  await app.waitFor(light, { timeout: 20_000 });
  const ticks = app.count("id:chat-outline-pill");
  await app.press(light);
  await app.wait(400);
  await app.press(heavy);
  await app.wait(400);
  let total = 0;
  for (let i = 0; i < 4; i++) {
    const before = app.workCounts().mountItems;
    await app.press(light);
    await app.waitFor("id:session-composer", { timeout: 10_000 });
    await app.wait(400);
    total += app.workCounts().mountItems - before;
    await app.press(heavy);
    await app.wait(400);
  }
  return { mountItems: Math.round(total / 4), ticks };
}

test("a warm switch's mounted views grow by at most 2 per prompt tick between history 200 and 2000", async () => {
  const small = await warmSwitchCost(200);
  const large = await warmSwitchCost(2000);
  console.log("P3-SWITCH-COST " + JSON.stringify({ small, large }));
  const extraTicks = large.ticks - small.ticks;
  expect(extraTicks).toBeGreaterThan(200);
  // 2 views per tick (a hide and a show share the count); the base's 3 per tick is 996 extra here.
  expect(large.mountItems - small.mountItems).toBeLessThanOrEqual(extraTicks * 2 + 40);
}, 180_000);
