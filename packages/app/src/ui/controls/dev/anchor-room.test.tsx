// `anchorRoom` (autocomplete-popover/index.tsx's measured anchor, placement.ts's room): a list above an anchor
// stops 12 pt under the top inset, measured again as the anchor grows and when the list opens again. The keyboard's
// lift has no headless keyboard to drive it; `roomAboveAnchor` takes it off.
import { type App, expect, open, test } from "nsh/test";
import { roomAboveAnchor } from "../anchor-room";

const near = (a: number, b: number, slack = 1) => Math.abs(a - b) <= slack;
const room = (app: App) => app.texts().find((t) => t.startsWith("room:")) ?? "";
const safeTop = (app: App) => Number(room(app).split("safe:")[1]);

test("roomAboveAnchor: the anchor's top less the keyboard's lift, the top inset and 12 pt either side", () => {
  expect(roomAboveAnchor({ anchorTop: 500, reservedLift: 0, topInset: 0 })).toBe(476);
  expect(roomAboveAnchor({ anchorTop: 500, reservedLift: 300, topInset: 47 })).toBe(129);
  expect(roomAboveAnchor({ anchorTop: 100, reservedLift: 300, topInset: 47 })).toBe(0);
});

for (const [name, size] of [
  ["macOS", { platform: "macos" as const, width: 800, height: 600 }],
  ["android", { platform: "android" as const, width: 412, height: 600, safeArea: { top: 24, bottom: 24 } }],
] as const) {
  test(`${name}: the list stops 12 pt under the top inset, and follows the anchor as it grows and reopens`, async () => {
    const app = await open("./RoomEntry.tsx", size);
    await app.waitFor("id:list");
    await app.waitUntil(() => !room(app).startsWith("room:none"));
    const check = () => {
      const anchor = app.layout("id:anchor")!;
      const list = app.layout("id:list")!;
      expect(near(list.y + list.height, anchor.y - 12)).toBe(true);
      expect(near(list.height, anchor.y - safeTop(app) - 24)).toBe(true);
      expect(near(list.y, safeTop(app) + 12)).toBe(true);
    };
    expect(app.layout("id:anchor")!.y).toBe(600 - 300 - 60);
    check();
    await app.press("id:grow");
    await app.waitUntil(() => app.layout("id:anchor")!.y === 600 - 300 - 160);
    await app.waitUntil(() => near(app.layout("id:list")!.height, 140 - safeTop(app) - 24));
    check();
    await app.press("id:toggle");
    await app.waitFor("id:list", { state: "gone" });
    expect(room(app).startsWith("room:none")).toBe(true);
    await app.press("id:grow");
    await app.press("id:toggle");
    await app.waitFor("id:list");
    await app.waitUntil(() => near(app.layout("id:list")!.height, 240 - safeTop(app) - 24));
    check();
  });
}
