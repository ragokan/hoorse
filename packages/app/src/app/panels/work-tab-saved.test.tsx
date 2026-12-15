// Saved panels that name the fixed Work tab (or an old tab id that no longer exists) still load:
// Work stays active when it is shown, and falls back to Files when it is hidden (no content),
// whether the visibility settled before or after the panels loaded.
//   nsh test src/app/panels/work-tab-saved.test.tsx
import { expect, open, test } from "nsh/test";

const KEY = "@hoorse:app/side-panel";
const SESSION_KEY = "local\u0000/work/a\u0000ses_s";
const saved = (activeTabId: string) => ({
  version: 1,
  width: 412,
  panels: {
    [SESSION_KEY]: { tabs: [], activeTabId, previewTabId: null, open: true },
  },
});

async function restore(activeTabId: string, mode: "1" | "early" | "late" | "unknown"): Promise<string> {
  const app = await open("./dev/saved-work-app.tsx", {
    platform: "macos",
    width: 800,
    height: 400,
    storage: {
      [KEY]: JSON.stringify(saved(activeTabId)),
      "@hoorse:dev/saved-work-shown": mode,
    },
  });
  await app.waitUntil(() => !app.shows("text:loading"));
  return app.texts().find((text) => text.includes("/")) ?? "";
}

test("a saved active Work tab loads as Work while Work is shown", async () => {
  expect(await restore("work", "1")).toBe("work/true/-");
});

test("a saved active Work tab with Work hidden before the load falls back to Files", async () => {
  expect(await restore("work", "early")).toBe("files/true/-");
});

test("a saved active Work tab whose Work turns out hidden after the load falls back to Files", async () => {
  expect(await restore("work", "late")).toBe("files/true/-");
});

test("a saved active Work tab stays until Work visibility is known", async () => {
  expect(await restore("work", "unknown")).toBe("work/true/-");
});

test("a saved panel naming an old, unknown active tab id still loads, on Files", async () => {
  expect(await restore("tab_gone", "unknown")).toBe("files/true/-");
});
