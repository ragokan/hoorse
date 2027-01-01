// A saved panel that names the fixed Git tab selects it again on restore; one that names a tab that is gone opens on Files.
//   nsh test src/app/panels/git-tab-saved.test.tsx
import { expect, open, test } from "nsh/test";

const KEY = "@hoorse:app/side-panel";
const SESSION_KEY = "local\u0000/work/a\u0000ses_s";

async function restore(activeTabId: string, tabs: unknown[]): Promise<{ read: string; app: Awaited<ReturnType<typeof open>> }> {
  const app = await open("./dev/saved-git-app.tsx", {
    platform: "macos",
    width: 800,
    height: 400,
    storage: {
      [KEY]: JSON.stringify({ version: 1, width: 412, panels: { [SESSION_KEY]: { tabs, activeTabId, previewTabId: null, open: true } } }),
    },
  });
  await app.waitFor("id:saved-git-read");
  await app.waitUntil(() => !app.texts().some((text) => text === "loading"));
  return { app, read: app.texts().find((text) => text.includes("|")) ?? "" };
}

test("a saved active Git tab stays selected", async () => {
  const { app, read } = await restore("git", []);
  expect(read).toBe(`git|-|files,git`);
  app.dispose();
});

test("a panel saved on the Work tab of 0.1.11 and earlier, or on an unknown tab, opens on Files with its other tabs", async () => {
  const tabs = [{ id: "tab_a", target: { kind: "file", path: "src/a.ts" } }];
  for (const gone of ["work", "tab_gone"]) {
    const { app, read } = await restore(gone, tabs);
    expect(read).toBe("files|tab_a|files,git,tab_a");
    app.dispose();
  }
});
