// The welcome screen's action (src/ui Button `tile-primary`) and BackHeader's back button
// (`bare`) keep the look of the plain Pressables they replaced: the geometry, colors, label
// type and accessibility below were measured on the shell's own markup before the swap. Screenshots
// where something draws, in a headless Chrome (no window):
//   nsh test --target web src/app/button-variants.test.tsx   → artifacts/app/button-*.png
import { createShot, box, WINDOW } from "../testing/screenshot";
import { type App, expect, open, test } from "nsh/test";

const HISTORY_ROUTE = JSON.stringify({ kind: "history" });

const shot = createShot(200, (name: string) => `artifacts/app/${name}.png`);

/**
 * The label 18 + 12 pt after the glyph's start, the pair centered in the tile, 18 tall (the base size's natural line at 15) in its middle.
 * Text widths are the platform's (headless and a browser measure differently), so this holds the
 * relation rather than the label's x.
 */
function expectTileLabel(app: App, tile: string, label: string) {
  const t = box(app, `id:${tile}`)!;
  const l = box(app, `id:${tile} >> text:${label}`)!;
  expect(l.height).toBe(18);
  // Centred in the tile's 18 pt row (after its 1 pt border and 16 pt padding); sub-point rounding can land on either whole point.
  expect(l.y).toBeGreaterThanOrEqual(t.y + 17);
  expect(l.y).toBeLessThanOrEqual(t.y + 18);
  const expected = t.x + (t.width - (18 + 12 + l.width)) / 2 + 18 + 12;
  if (Math.abs(l.x - expected) > 0.5) throw new Error(`${label} at x ${l.x}, expected ${expected}`);
}

test("welcome's action: 420 × 52 (py 16, an 18 pt glyph), accent; Remote SSH is gone", async () => {
  const app = await open("./testing/welcome-app.tsx", WINDOW);
  await app.waitFor("id:welcome-screen");
  // One action (no Remote SSH), so the centered column sits 32 pt lower than with two.
  expect(box(app, "id:welcome-direct-connection")).toEqual({ x: 390, y: 420, width: 420, height: 52 });
  expect(app.shows("id:welcome-remote-ssh")).toBe(false);
  expect(app.viewStyle("id:welcome-direct-connection")).toMatchObject({ backgroundColor: "#fce566ff", opacity: 1 });
  // The label after the glyph and a 12 pt gap, the pair centered; base size, medium weight.
  expectTileLabel(app, "welcome-direct-connection", "Direct connection");
  expect(app.spanStyle("id:welcome-direct-connection >> text:Direct connection")).toMatchObject({
    color: "#171717ff",
    fontSize: 15,
    fontWeight: 550,
  });
  expect(app.accessibility("id:welcome-direct-connection")).toMatchObject({ role: "button", name: "Direct connection", disabled: false });
  await shot(app, "button-welcome");
  // No add-host action registered: a press opens Settings › Saved hosts.
  await app.press("id:welcome-direct-connection");
  await app.waitUntil(() => !app.shows("id:welcome-screen"));
  app.dispose();
});

test("BackHeader's back button: 36 × 36 (p 8 around a 20 pt arrow), no fill, labelled Back", async () => {
  const app = await open("./testing/back-header-app.tsx", { ...WINDOW, storage: { "@hoorse:app/last-route": HISTORY_ROUTE } });
  await app.waitFor("id:back-header-screen");
  // In the 44 pt header (43 above its border), after its 20 pt padding; the title 8 pt after it.
  expect(box(app, "id:screen-header")).toEqual({ x: 304, y: 0, width: 896, height: 44 });
  expect(box(app, "id:back-button")).toMatchObject({ x: 324, width: 36, height: 36 });
  expect(Math.abs((box(app, "id:back-button")?.y ?? 0) - 3.5) <= 0.5).toBe(true);
  expect(box(app, "text:History")).toMatchObject({ x: 368, height: 18 });
  expect(app.viewStyle("id:back-button")?.backgroundColor ?? null).toBe(null);
  expect(app.viewStyle("id:back-button")).toMatchObject({ opacity: 1 });
  expect(app.accessibility("id:back-button")).toMatchObject({ role: "button", label: "Back", name: "Back", disabled: false });
  await shot(app, "button-back-header");
  await app.press("id:back-button");
  await app.waitFor("text:backs:1");
  app.dispose();
});