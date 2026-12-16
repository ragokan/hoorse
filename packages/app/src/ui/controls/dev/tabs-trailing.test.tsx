// Tabs' optional trailing slot: a tab without trailing renders as before (same frame and label),
// and a tab with trailing draws it after the label.
//   nsh test src/ui/controls/dev/tabs-trailing.test.tsx
import { expect, open, test } from "nsh/test";

test("a tab without trailing is unchanged; trailing renders after its label", async () => {
  using app = await open("./TabsTrailingEntry.tsx", { platform: "macos", width: 500, height: 200 });
  await app.waitFor("id:tabs-after >> id:tab-work");
  const before = app.layout("id:row-before >> id:tab-files")!;
  const after = app.layout("id:row-after >> id:tab-files")!;
  expect([before.width, before.height]).toEqual([after.width, after.height]);
  expect(app.accessibility("id:row-before >> id:tab-files")?.label).toBe("Files");
  // The plain tab has its label and nothing else.
  expect(app.count("id:row-before >> text:2")).toBe(0);
  expect(app.count("id:row-after >> id:tab-files >> text:2")).toBe(0);
  // The trailing slot sits after the label inside the Work tab.
  const label = app.layout("id:row-after >> id:tab-work >> text:Work")!;
  const trailing = app.layout("id:tab-work-trailing")!;
  expect(trailing.x).toBeGreaterThanOrEqual(label.x + label.width);
  expect(app.texts()).toContain("2");
});
