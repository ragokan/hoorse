// The daemon-outdated callout follows the saved last-session selection, not the current route: a cold
// launch restored to History still watches the remote
// outdated host it was quit on, a sidebar remount keeps it, and archiving the remembered session moves
// the selection to its parent or clears it.
//   nsh test -j 1 src/features/sidebar/dev/outdated-selection.test.tsx
import { expect, open, test } from "nsh/test";
import nshJson from "../../../../nsh.json";

const ENTRY = "./Entry.tsx";
const ROOT_ENTRY = "./outdated-root-entry.tsx";
const HARNESS = "./outdated-selection-entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SELECTION_KEY = "hoorse:last-session-selection";
const ROUTE_KEY = "@hoorse:app/last-route";
const HISTORY = JSON.stringify({ kind: "history" });
const REMOTE_A = "ses_fx_remote_a";
const REMOTE_B = "ses_fx_remote_b";

const selection = (sessionID: string, parentID?: string) =>
  JSON.stringify({
    serverId: "remote",
    sessionID,
    ...(parentID ? { parentSession: { serverId: "remote", sessionID: parentID } } : {}),
  });

function cold(scenario: string, stored: string) {
  return {
    ...WINDOW,
    storage: {
      "@hoorse:dev/sidebar-scenario": scenario,
      [ROUTE_KEY]: HISTORY,
      [SELECTION_KEY]: stored,
    },
  };
}

test("cold launch on History: the callout shows for the remembered remote host, not this Mac", async () => {
  using app = await open(ENTRY, cold("outdated-remote", selection(REMOTE_A)));
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain("Daemon out of date");
  expect(app.texts()).toContain(`Lab runs daemon v0.0.18. This app is v${nshJson.version}.`);
});

test("the remembered session archived: the selection moves to its live parent", async () => {
  using app = await open(ENTRY, cold("outdated-remote-child", selection(REMOTE_A, REMOTE_B)));
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain(`Lab runs daemon v0.0.18. This app is v${nshJson.version}.`);
  await app.waitUntil(
    () => app.storage()[SELECTION_KEY] === JSON.stringify({ serverId: "remote", sessionID: REMOTE_B }),
  );
  // The parent is the remembered chat now: Done stays collapsed, and its row is the one kept in view.
  await app.waitFor(`id:sidebar-session-row-${REMOTE_B}`);
  expect(app.accessibility("id:sidebar-status-group-done")).toMatchObject({ expanded: false });
});

test("the remembered session archived with no parent: the selection clears and the callout leaves", async () => {
  using app = await open(ENTRY, cold("outdated-remote-archived", selection(REMOTE_A)));
  // Done starts collapsed and the selection clears (no parent), so open Done to list the chat left.
  await app.waitFor("id:sidebar-status-group-done");
  await app.press("id:sidebar-status-group-done");
  await app.waitFor("id:sidebar-session-row-ses_fx_remote_b");
  await app.waitUntil(() => app.storage()[SELECTION_KEY] === undefined);
  expect(app.shows("id:daemon-outdated-callout")).toBe(false);
});

test("a new-session selection drives the callout's host", async () => {
  const stored = JSON.stringify({ serverId: "remote", newSession: { folder: "/work", draftId: "d1" } });
  using app = await open(ENTRY, cold("outdated-remote", stored));
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain(`Lab runs daemon v0.0.18. This app is v${nshJson.version}.`);
});

for (const { kind, stored } of [
  { kind: "a session", stored: selection(REMOTE_A) },
  { kind: "a new-session", stored: JSON.stringify({ serverId: "remote", newSession: { folder: "/work", draftId: "d1" } }) },
]) {
  test(`the remote host removed while mounted clears ${kind} selection`, async () => {
    using app = await open(ROOT_ENTRY, cold("outdated-remote", stored));
    await app.waitFor("id:daemon-outdated-callout");
    expect(app.texts()).toContain(`Lab runs daemon v0.0.18. This app is v${nshJson.version}.`);
    await app.press("id:root-remove-remote");
    await app.waitUntil(() => app.storage()[SELECTION_KEY] === undefined);
  });
}

test("a session archived while compact Settings is open moves the selection to its parent", async () => {
  using app = await open(ROOT_ENTRY, {
    platform: "macos" as const,
    width: 412,
    height: 915,
    storage: {
      [ROUTE_KEY]: HISTORY,
      [SELECTION_KEY]: selection(REMOTE_A, REMOTE_B),
    },
  });
  // Compact: the callout is in the drawer.
  await app.press("id:header-menu-button");
  await app.waitFor("id:daemon-outdated-callout");
  await app.press("id:root-open-settings");
  await app.waitUntil(() => !app.shows("id:session-sidebar"));
  await app.press("id:root-archive-remembered");
  await app.waitUntil(
    () => app.storage()[SELECTION_KEY] === JSON.stringify({ serverId: "remote", sessionID: REMOTE_B }),
  );
});

test("a sidebar remount keeps the remembered host", async () => {
  using app = await open(HARNESS, {
    ...WINDOW,
    storage: { [SELECTION_KEY]: selection(REMOTE_A) },
  });
  await app.waitFor("text:active:daemon-outdated-callout");
  await app.press("id:outdated-selection-hide");
  await app.waitFor("text:active:none");
  await app.press("id:outdated-selection-show");
  await app.waitFor("text:active:daemon-outdated-callout");
});
