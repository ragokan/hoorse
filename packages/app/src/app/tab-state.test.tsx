// Per-tab state (`defineTabState`, testing/tab-state-app.tsx): writing a tab's state keeps its body
// mounted (a fixed tab's Collapse all was undone by a remount per write). The active tab and the two
// before it stay mounted, hidden (retention.ts), so showing another tab and coming back mounts nothing;
// a tab that falls out of the last three mounts again when it shows, and its state survived. A folder's
// panel mounts no tab until it first shows, then keeps it mounted while collapsed.
// The tab and column shortcuts (shell-actions.ts) are tested on the same tabs.
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/tab-state-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1300, height: 820 };
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const mounts = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("mounts ")) ?? "";
const more = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("more ")) ?? "";

test("a tab that writes its state five times mounts once: the fixed Files tab and a closable tab", async () => {
  using app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:tab-state-probes");
  await app.press("id:show-files");
  await app.waitFor("id:files-surface");
  expect(mounts(app)).toBe("mounts files:1 probe:0");
  for (let i = 1; i <= 5; i++) {
    await app.press("id:files-write");
    await app.waitFor(`text:files writes:${i}`);
  }
  expect(mounts(app)).toBe("mounts files:1 probe:0");

  await app.press("id:open-probe");
  await app.waitFor("id:probe-surface");
  expect(mounts(app)).toBe("mounts files:1 probe:1");
  for (let i = 1; i <= 5; i++) {
    await app.press("id:probe-write");
    await app.waitFor(`text:probe writes:${i}`);
  }
  expect(mounts(app)).toBe("mounts files:1 probe:1");
});
test("only the last three tabs stay mounted: a tab dropped from them mounts again when it shows, with its state", async () => {
  using app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:tab-state-probes");
  await app.press("id:show-files");
  await app.waitFor("id:files-surface");
  await app.press("id:open-probe");
  await app.waitFor("id:probe-surface");
  await app.press("id:probe-write");
  await app.waitFor("text:probe writes:1");
  await app.press("id:open-probe-b");
  await app.waitFor("id:b-surface");
  // B, Probe and Files are the last three: each mounted once.
  expect(mounts(app)).toBe("mounts files:1 probe:1");
  expect(more(app)).toBe("more b:1 c:0");
  // The oldest of the three shows again without mounting.
  await app.press("id:show-files");
  await app.waitFor("id:files-surface");
  expect(mounts(app)).toBe("mounts files:1 probe:1");
  // C is the fourth tab: Probe, the oldest of Files, B and Probe, is dropped (its body goes; nothing mounts yet).
  await app.press("id:open-probe-c");
  await app.waitFor("id:c-surface");
  expect(mounts(app)).toBe("mounts files:1 probe:1");
  expect(more(app)).toBe("more b:1 c:1");
  // Probe shows again: its body mounts anew over the state it wrote. B, now the oldest, is dropped.
  await app.press("id:open-probe");
  await app.waitFor("text:probe writes:1");
  expect(mounts(app)).toBe("mounts files:1 probe:2");
  // C is among the last three: it shows without mounting again. B was dropped: it mounts again.
  await app.press("id:open-probe-c");
  await app.waitFor("id:c-surface");
  expect(more(app)).toBe("more b:1 c:1");
  await app.press("id:open-probe-b");
  await app.waitFor("id:b-surface");
  expect(more(app)).toBe("more b:2 c:1");
});
test("a close frees its place: with B closed, Files, Probe and C stay mounted", async () => {
  using app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:tab-state-probes");
  await app.press("id:show-files");
  await app.waitFor("id:files-surface");
  await app.press("id:open-probe");
  await app.waitFor("id:probe-surface");
  await app.press("id:open-probe-b");
  await app.waitFor("id:b-surface");
  // B closes and hands the selection to Probe: B's place is free, not held for a tab that is gone.
  await app.press("id:close-probe-b");
  await app.waitFor("id:probe-surface");
  await app.press("id:open-probe-c");
  await app.waitFor("id:c-surface");
  expect(mounts(app)).toBe("mounts files:1 probe:1");
  expect(more(app)).toBe("more b:1 c:1");
  // Files, Probe and C are the three open tabs: each shows without mounting again.
  await app.press("id:show-files");
  await app.waitFor("id:files-surface");
  expect(mounts(app)).toBe("mounts files:1 probe:1");
  await app.press("id:open-probe");
  await app.waitFor("id:probe-surface");
  expect(mounts(app)).toBe("mounts files:1 probe:1");
  await app.press("id:open-probe-c");
  await app.waitFor("id:c-surface");
  expect(more(app)).toBe("more b:1 c:1");
});
test("an evicted tab mounts again only when visited: closing another tab does not bring it back", async () => {
  using app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:tab-state-probes");
  await app.press("id:show-files");
  await app.waitFor("id:files-surface");
  await app.press("id:open-probe");
  await app.waitFor("id:probe-surface");
  await app.press("id:open-probe-b");
  await app.waitFor("id:b-surface");
  // C is the fourth tab: Files, the oldest, is dropped.
  await app.press("id:open-probe-c");
  await app.waitFor("id:c-surface");
  // B closes (C stays selected): its place is free, and Files does not come back to fill it.
  await app.press("id:close-probe-b");
  await app.wait(300);
  expect(mounts(app)).toBe("mounts files:1 probe:1");
  expect(more(app)).toBe("more b:1 c:1");
  // Visited, Files mounts again.
  await app.press("id:show-files");
  await app.waitFor("id:files-surface");
  expect(mounts(app)).toBe("mounts files:2 probe:1");
});
test("a closed panel mounts no tab until it first shows; collapsing keeps the tab mounted", async () => {
  using app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:tab-state-probes");
  await app.press("id:select-files");
  await app.wait(300);
  expect(mounts(app)).toBe("mounts files:0 probe:0");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:files-surface");
  expect(mounts(app)).toBe("mounts files:1 probe:0");
  await app.press("id:files-write");
  await app.waitFor("text:files writes:1");
  await app.keyboard.press("mod+l");
  await app.waitUntil(() => !app.shows("id:files-surface"));
  await app.keyboard.press("mod+l");
  await app.waitFor("id:files-surface");
  expect(app.shows("text:files writes:1")).toBe(true);
  expect(mounts(app)).toBe("mounts files:1 probe:0");
});
test("⌘⇧[ and ⌘⇧] step through the tabs and show a hidden panel; ⌘. hides both columns, then shows both", async () => {
  using app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:tab-state-probes");
  await app.press("id:show-files");
  await app.waitFor("id:files-surface");
  await app.press("id:open-probe");
  await app.waitFor("id:probe-surface");
  await app.press("id:open-probe-b");
  await app.waitFor("id:b-surface");
  // The order is Files, Git (fixed), State, B. Git has no probe surface: read its tab's selection.
  const showing = () => ["files", "probe", "b"].filter((name) => app.shows(`id:${name}-surface`)).join();
  const onGit = () => showing() === "" && app.accessibility("id:side-panel-tab-git")?.selected === true;
  await app.keyboard.press("mod+shift+[");
  await app.waitUntil(() => showing() === "probe");
  await app.keyboard.press("mod+shift+[");
  await app.waitUntil(onGit);
  await app.keyboard.press("mod+shift+[");
  await app.waitUntil(() => showing() === "files");
  // From the first tab, back wraps to the last, and forward wraps to the first.
  await app.keyboard.press("mod+shift+[");
  await app.waitUntil(() => showing() === "b");
  await app.keyboard.press("mod+shift+]");
  await app.waitUntil(() => showing() === "files");
  await app.keyboard.press("mod+shift+]");
  await app.waitUntil(onGit);
  // A hidden panel shows again on the tab it steps to.
  await app.keyboard.press("mod+l");
  await app.waitUntil(() => !app.shows("id:side-panel-tab-git"));
  await app.keyboard.press("mod+shift+]");
  await app.waitUntil(() => showing() === "probe");

  expect(app.shows("id:sidebar-frame")).toBe(true);
  await app.keyboard.press("mod+.");
  await app.waitUntil(() => !app.shows("id:sidebar-frame") && showing() === "");
  await app.keyboard.press("mod+.");
  await app.waitUntil(() => app.shows("id:sidebar-frame") && showing() === "probe");
});
