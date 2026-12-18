// The Add project flow's input across pages, and the empty text of the host page:
//   nsh test src/features/add-project/dev/add-project-input.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const HOME = "/Users/demo";
const INPUT = "id:add-project-flow-input";
const pathRow = (path: string) => `id:add-project-flow-path-${encodeURIComponent(path)}`;

async function openFlow(storage: Record<string, string>, page: string): Promise<App> {
  const app = await open(ENTRY, { platform: "macos" as const, width: 1200, height: 800, storage });
  await app.waitFor("id:open-project-submit");
  await app.wait(50);
  await app.press("id:open-project-submit");
  await app.waitFor(`id:add-project-flow-page-${page}`);
  return app;
}

test("the input holds each page's own text: the parent's search, then the new directory's name, then the search again", async () => {
  using app = await openFlow({}, "method");
  await app.press("id:add-project-flow-method-new-directory");
  await app.waitFor("id:add-project-flow-page-new-directory-parent");
  await app.type(INPUT, `${HOME}/code`);
  await app.waitFor(pathRow(`${HOME}/code`));
  expect(app.value(INPUT)).toBe(`${HOME}/code`);
  await app.press(pathRow(`${HOME}/code`));
  await app.waitFor("id:add-project-flow-page-new-directory-name");
  expect(app.value(INPUT)).toBe("");
  await app.type(INPUT, "fresh-app");
  await app.waitUntil(() => app.value(INPUT) === "fresh-app");
  await app.press("id:add-project-flow-back");
  await app.waitFor("id:add-project-flow-page-new-directory-parent");
  await app.waitUntil(() => app.value(INPUT) === `${HOME}/code`);
});

test("a host filter that matches nothing says No connected hosts", async () => {
  using app = await openFlow({ "@hoorse:dev/add-project-hosts": "both" }, "host");
  await app.waitFor("id:add-project-flow-host-local");
  await app.type(INPUT, "zzz");
  await app.waitFor("id:add-project-flow-empty");
  expect(app.texts()).toContain("No connected hosts");
  expect(app.texts()).not.toContain("No matching options");
});
