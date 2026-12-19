// The OpenCode Go usage in the Usage modal and the sidebar strip, over the dev Entry's fixture
// transport (Storage @hoorse:dev/usage-opencode) and StripEntry (for the strip order).
// The fixture Go reading: rolling 23%, weekly 41% (resets 2026-12-08T17:57:39Z / 2026-12-15T12:57:39Z).
//   nsh test src/features/usage/dev/opencode.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const STRIP = "./StripEntry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 860 };
const at = (storage: Record<string, string> = {}) => ({ ...WINDOW, storage, clock: { time: Date.parse("2026-12-08T14:00:00.000Z") } });
const MODAL = { "@hoorse:dev/usage-open": "modal" };
const GO = { ...MODAL, "@hoorse:dev/usage-opencode": "go" };
type App = Awaited<ReturnType<typeof open>>;
const has = (app: App, scope: string, text: string) => app.shows(`${scope} >> text:${text}`);
function reads(app: App, id: string, text: string): boolean {
  const view = app.layout(`id:${id}`);
  const match = app.layout(`text:${text}`);
  return !!view && !!match && view.x === match.x && view.y === match.y && view.width === match.width;
}
function figures(app: App, expected: readonly string[]): boolean {
  if (app.count("id:sidebar-usage-average") !== expected.length) return false;
  if (!expected.every((figure) => has(app, "id:sidebar-usage", figure))) return false;
  const xs = expected.map((figure) => app.layout(`id:sidebar-usage >> text:${figure}`)?.x ?? 0);
  return xs.every((x, index) => index === 0 || x > xs[index - 1]!);
}

test("the card shows each Go window's share used and its reset time", async () => {
  using app = await open(ENTRY, at(GO));
  await app.waitFor("id:usage-opencode-5h-reset");
  const card = "id:usage-opencode";
  expect(has(app, card, "OpenCode")).toBe(true);
  expect(has(app, card, "5-hour")).toBe(true);
  expect(has(app, card, "Weekly")).toBe(true);
  expect(has(app, card, "23% used")).toBe(true);
  expect(has(app, card, "41% used")).toBe(true);
  expect(has(app, "id:usage-opencode-5h-reset", "resets in 3h 57m")).toBe(true);
  expect(has(app, "id:usage-opencode-7d-reset", "resets in 6d 22h")).toBe(true);
  expect(app.shows("id:usage-opencode-retained")).toBe(false);
  // A host without an OpenKodo key has no OpenKodo card.
  expect(app.count("id:usage-openkodo")).toBe(0);
  // Between Claude and OpenDesign (OpenDesign hidden in this fixture), after the Claude pool.
  const pool = app.layout("id:usage-claude-pool")!;
  const oc = app.layout("id:usage-opencode")!;
  expect(oc.y).toBeGreaterThanOrEqual(pool.y + pool.height);
});

test("OpenKodo's quota is OpenCode's card after OpenDesign's, and pins on its own", async () => {
  using app = await open(ENTRY, at({ ...GO, "@hoorse:dev/usage-opendesign": "quota", "@hoorse:dev/usage-openkodo": "quota" }));
  await app.waitFor("id:usage-openkodo-5h-reset");
  const card = "id:usage-openkodo";
  expect(has(app, card, "OpenKodo")).toBe(true);
  expect(has(app, card, "12% used")).toBe(true);
  expect(has(app, card, "28% used")).toBe(true);
  expect(has(app, "id:usage-openkodo-5h-reset", "resets in 3h 6m")).toBe(true);
  const design = app.layout("id:usage-opendesign")!;
  expect(app.layout(card)!.y).toBeGreaterThanOrEqual(design.y + design.height);
  // The strip ends with OpenKodo's Weekly; its 5h pin moves only OpenKodo's figure.
  const label = () => app.accessibility("id:sidebar-usage")?.label ?? "";
  await app.waitUntil(() => label().includes("OpenKodo Weekly: 28% used"));
  expect(label().indexOf("OpenDesign")).toBeLessThan(label().indexOf("OpenKodo"));
  await app.press("id:usage-pin-openkodo-5h");
  await app.waitUntil(() => label().includes("OpenKodo 5-hour: 12% used"));
  expect(label()).toContain("OpenCode Weekly: 41% used");
  const pins = JSON.parse(app.storage()["@hoorse:app/device-settings"] ?? "{}").usage?.pins ?? [];
  expect(pins).toContainEqual({ sourceId: "openkodo", windowId: "5h" });
});

test("pressing the 5h pin changes the strip to the rolling window", async () => {
  using app = await open(ENTRY, at(GO));
  await app.waitFor("id:usage-opencode-5h-reset");
  // No stored pin: OpenCode's Weekly is pinned, as Claude's is.
  await app.waitUntil(() => figures(app, ["48%", "41%"]));
  expect(app.accessibility("id:sidebar-usage")?.label).toContain("OpenCode Weekly: 41% used");
  await app.press("id:usage-pin-opencode-5h");
  await app.waitUntil(() => figures(app, ["48%", "23%"]));
  expect(app.accessibility("id:sidebar-usage")?.label).toContain("OpenCode 5-hour: 23% used");
  expect(app.shows("id:usage-pin-opencode-5h >> id:usage-pin-glyph-pinned")).toBe(true);
  const pins = JSON.parse(app.storage()["@hoorse:app/device-settings"] ?? "{}").usage?.pins ?? [];
  expect(pins).toContainEqual({ sourceId: "opencode", windowId: "5h" });
});

test("the last-known note shows after a failed read keeps an earlier reading", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-opencode": "failafter" }));
  await app.waitFor("id:usage-opencode-5h-reset");
  await app.wait(300);
  await app.press("id:usage-refresh-all");
  await app.waitUntil(() => app.enabled("id:usage-refresh-all"));
  await app.waitUntil(() => app.shows("id:usage-opencode-retained"));
  expect(reads(app, "usage-opencode-retained", "Showing last known quota")).toBe(true);
  expect(has(app, "id:usage-opencode", "23% used")).toBe(true);
});

test("a failed refresh of the card shows on the card, not as the modal's failure", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-opencode": "failafter" }));
  await app.waitFor("id:usage-opencode-5h-reset");
  await app.waitUntil(() => app.enabled("id:usage-opencode-refresh"));
  await app.press("id:usage-opencode-refresh");
  await app.waitFor("id:usage-opencode-refresh-error");
  expect(has(app, "id:usage-opencode", "OpenCode usage read failed")).toBe(true);
  expect(has(app, "id:usage-opencode", "23% used")).toBe(true);
  expect(reads(app, "usage-opencode-retained", "Showing last known quota")).toBe(true);
  expect(app.shows("id:usage-error")).toBe(false);
});

test("hidden cases: no workspace, no Go, and a failed first read show no card", async () => {
  for (const mode of ["hidden", "nogo", "error"]) {
    using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-opencode": mode }));
    await app.waitFor("id:usage-claude-account-claude_a");
    await app.wait(400);
    expect(app.shows("id:usage-opencode")).toBe(false);
    expect(app.texts().some((text) => text === "OpenCode")).toBe(false);
  }
});

test("the strip runs Claude, OpenCode, OpenDesign", async () => {
  using app = await open(STRIP, {
    ...WINDOW,
    storage: {
      "@hoorse:dev/strip-opencode": "go",
      "@hoorse:dev/strip-opendesign": "quota",
    },
  });
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => figures(app, ["48%", "41%", "2%"]));
  const sources = [0, 1, 2].map((n) => app.layout(`id:sidebar-usage-source >> nth=${n}`)!);
  for (let n = 1; n < sources.length; n++) expect(sources[n]!.x - (sources[n - 1]!.x + sources[n - 1]!.width)).toBe(12);
  // Three sources still share the one 32 pt line.
  expect(app.layout("id:sidebar-usage")!.height).toBe(32);
  expect(app.accessibility("id:sidebar-usage")?.label).toBe(
    "Usage: Claude Weekly: 48% used (average of 2 accounts), OpenCode Weekly: 41% used, OpenDesign Weekly: 2% used",
  );
});

test("OpenCode stays out of the strip without a Go reading", async () => {
  using app = await open(STRIP, { ...WINDOW, storage: { "@hoorse:dev/strip-opendesign": "quota" } });
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => figures(app, ["48%", "2%"]));
  await app.wait(300);
  expect(figures(app, ["48%", "2%"])).toBe(true);
  expect(app.accessibility("id:sidebar-usage")?.label).not.toContain("OpenCode");
});
