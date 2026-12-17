// Cmd+R (mod+r) soft reload: the draft is flushed, the Core is rebuilt (new stores and
// connections) and the tree remounted, while the route and the unsent composer text survive.
// Cmd+Shift+R still renames. Harness: testing/reload-app.tsx (App.tsx's wiring over fixture Cores).
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./testing/reload-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const DRAFT_KEY = `@hoorse:draft:${JSON.stringify(["local", "ses_fx_idle"])}`;
const VIEWS_KEY = "@hoorse:reload/views";
const DISPOSED_KEY = "@hoorse:reload/disposed";
const state = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("cores:")) ?? "";
const draftText = (app: { storage(): Record<string, string> }): string => {
  const raw = app.storage()[DRAFT_KEY];
  if (!raw) return "";
  return (JSON.parse(raw) as { state?: { text?: string } }).state?.text ?? "";
};
const views = (app: { storage(): Record<string, string> }): string[] =>
  JSON.parse(app.storage()[VIEWS_KEY] ?? "[]") as string[];
const disposed = (app: { storage(): Record<string, string> }): number[] =>
  JSON.parse(app.storage()[DISPOSED_KEY] ?? "[]") as number[];
const storedRoute = (app: { storage(): Record<string, string> }) => app.storage()["@hoorse:app/last-route"] ?? "";

async function openSession(extra: object = {}) {
  const app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION }, ...extra });
  await app.waitFor("id:message-input");
  await app.waitUntil(() => state(app).includes("cores:1") && state(app).includes("route:session:ses_fx_idle"));
  return app;
}

test("mod+r flushes a just-typed draft, rebuilds the core and keeps route and text", async () => {
  const app = await openSession();
  await app.type("id:message-input", "a");
  // The first checkpoint write is immediate; the second publish is inside its 200 ms throttle, so
  // only reload's flush can have stored "ab" when the rebuilt tree (cores:2, flushes:1) shows.
  await app.waitUntil(() => draftText(app) === "a");
  await app.type("id:message-input", "b");
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:2"));
  expect(state(app)).toContain("flushes:1");
  expect(draftText(app)).toBe("ab");
  expect(state(app)).toContain("route:session:ses_fx_idle");
  await app.waitFor("id:message-input");
  await app.waitUntil(() => app.value("id:message-input") === "ab");
  app.dispose();
});

test("mod+shift+r opens the rename sheet, not Reload and not an inline edit", async () => {
  const app = await openSession();
  await app.keyboard.press("mod+shift+r");
  // frame.tsx's AdaptiveRenameModal: the shortcut opens the sheet even on a pointer layout;
  // nothing is edited in the sidebar row itself.
  await app.waitFor("id:sidebar-session-rename-modal-ses_fx_idle-input");
  expect(app.count("id:sidebar-session-rename-ses_fx_idle")).toBe(0);
  expect(state(app)).toContain("cores:1");
  await app.press("role:button[Cancel]");
  await app.waitUntil(() => !app.shows("id:sidebar-session-rename-modal-ses_fx_idle-input"));
  expect(state(app)).toContain("cores:1");
  app.dispose();
});

test("mod+shift+r: Escape dismisses the rename sheet, keyboard only", async () => {
  // The shortcut is keyboard-only, so Escape must close what it opened even with the sheet's field focused.
  const app = await openSession();
  await app.keyboard.press("mod+shift+r");
  await app.waitFor("id:sidebar-session-rename-modal-ses_fx_idle-input");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:sidebar-session-rename-modal-ses_fx_idle-input"));
  expect(state(app)).toContain("cores:1");
  app.dispose();
});

test("ctrl+r does not reload on macOS (mod is Cmd there)", async () => {
  const app = await openSession();
  await app.type("id:message-input", "hello");
  await app.keyboard.press("ctrl+r");
  await app.wait(400);
  expect(state(app)).toContain("cores:1");
  expect(app.value("id:message-input")).toBe("hello");
  app.dispose();
});

test("on iPad, mod+r reloads (mod is Cmd there, with a hardware keyboard)", async () => {
  const app = await open(ENTRY, { clock: {},
    platform: "ios" as const,
    width: 1024,
    height: 1366,
    storage: { "@hoorse:app/last-route": SESSION },
  });
  await app.waitUntil(() => state(app).includes("cores:1"));
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:2"));
  app.dispose();
});

test("on Android, ctrl+r reloads (mod is Ctrl there)", async () => {
  const app = await open(ENTRY, { clock: {},
    platform: "android" as const,
    width: 412,
    height: 915,
    storage: { "@hoorse:app/last-route": SESSION },
  });
  await app.waitUntil(() => state(app).includes("cores:1"));
  await app.keyboard.press("ctrl+r");
  await app.waitUntil(() => state(app).includes("cores:2"));
  app.dispose();
});

test("reload rewrites the last route even when storage lost it", async () => {
  const app = await openSession();
  await app.waitUntil(() => storedRoute(app).includes("ses_fx_idle"));
  // The route effect only writes on a change, so after clearing storage only reload's own write
  // can put the current route back.
  await app.press("id:reload-clear-route");
  await app.waitUntil(() => !storedRoute(app).includes("ses_fx_idle"));
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:2"));
  expect(storedRoute(app)).toContain("ses_fx_idle");
  app.dispose();
});

test("after a reload, the read service acknowledges the open chat on the NEW core", async () => {
  const app = await openSession();
  await app.press("id:reload-go-review");
  await app.waitUntil(() => state(app).includes("route:session:ses_fx_review"));
  await app.waitUntil(() => views(app).includes("1:ses_fx_review"));
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:2"));
  // The remounted OpenSessionRead service must run on core 2: the fresh fixture session is
  // unviewed again, so acknowledging it views it on core 2's transport.
  await app.waitUntil(() => views(app).includes("2:ses_fx_review"));
  app.dispose();
});

test("a failing feature registration rolls the reload back: old core kept, new core disposed", async () => {
  const app = await openSession();
  await app.press("id:reload-fail-register");
  await app.keyboard.press("mod+r");
  await app.wait(800);
  expect(state(app)).toContain("cores:1");
  expect(app.shows("id:message-input")).toBe(true);
  expect(disposed(app)).toEqual([2]);
  await app.type("id:message-input", "alive");
  expect(app.value("id:message-input")).toBe("alive");
  // And the next reload works (core 3: core 2 was the disposed failed attempt), disposing the
  // previous core.
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:3"));
  await app.waitUntil(() => disposed(app).includes(1));
  app.dispose();
});

test("reload on an archived open leaves the selection unchanged", async () => {
  const selectionKey = "hoorse:last-session-selection";
  const app = await openSession();
  await app.waitUntil(() => {
    const raw = app.storage()[selectionKey];
    return raw ? (JSON.parse(raw) as { sessionID?: string }).sessionID === "ses_fx_idle" : false;
  });
  // History's read-only open of an archived session: it is on screen but never remembered.
  await app.press("id:reload-go-archived");
  await app.waitUntil(() => state(app).includes("route:session:ses_fx_review"));
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:2"));
  await app.wait(500);
  const raw = app.storage()[selectionKey] ?? "";
  const kept = raw ? (JSON.parse(raw) as { serverId?: string; sessionID?: string }) : null;
  expect(kept?.serverId).toBe("local");
  expect(kept?.sessionID).toBe("ses_fx_idle");
  // The last-route conversion is pre-existing and stays: the archived open is saved live.
  expect(storedRoute(app)).toContain("ses_fx_review");
  expect(storedRoute(app)).not.toContain("archived");
  app.dispose();
});

test("a remote-host selection survives a reload whose new Core loads its hosts asynchronously", async () => {
  // The harness (testing/reload-remote-app.tsx) swaps in a Core whose host list gains the
  // outdated remote only a few ms after creation, as the real registry load does; between the
  // swap and that load registryLoaded must not read true against a remote-less host list, or
  // the gone-host clear would drop this selection. The local host is present throughout, so a
  // local selection (the archived-open test above) cannot catch that.
  const selectionKey = "hoorse:last-session-selection";
  const app = await open("./testing/reload-remote-app.tsx", { clock: {},
    ...WINDOW,
    storage: {
      "@hoorse:app/last-route": JSON.stringify({ kind: "history" }),
      [selectionKey]: JSON.stringify({ serverId: "remote", sessionID: "ses_fx_remote_a" }),
    },
  });
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain("Lab runs daemon v0.0.18. This app is v0.1.0.");
  const remoteState = () => app.texts().find((t) => t.startsWith("cores:")) ?? "";
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => remoteState().includes("cores:2"));
  // Let the new Core's async registry load (30 ms) settle, then the selection and the callout
  // it drives must both still name the remote host.
  await app.wait(500);
  const raw = app.storage()[selectionKey] ?? "";
  const kept = raw ? (JSON.parse(raw) as { serverId?: string; sessionID?: string }) : null;
  expect(kept?.serverId).toBe("remote");
  expect(kept?.sessionID).toBe("ses_fx_remote_a");
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain("Lab runs daemon v0.0.18. This app is v0.1.0.");
  app.dispose();
});

test("mod+r on a chat showing a tool-call group reloads instead of crashing", async () => {
  // Regression: disposing the previous Core sets the timeline's stateSignal to EMPTY_TIMELINE
  // while the old tree (with a mounted OverviewToolCallGroupView / ExpandableBadge) is still
  // subscribed. That re-ran the badge's reactive getters after the group lookup went undefined.
  const TIMELINE_SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_timeline" });
  const app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": TIMELINE_SESSION } });
  await app.waitFor("id:tool-call-group", { timeout: 10000 });
  // A timeline update before reload, as in a live chat, makes the row's guard memo re-subscribe
  // after its bindings; disposal can then wake the summary row's getters before the If unmounts it.
  await app.press("id:reload-nudge-timeline");
  await app.waitUntil(() => app.texts().includes("Done. I updated the retry loop and ran the suite:"), { timeout: 10000 });
  await app.waitFor("id:tool-call-group", { timeout: 10000 });
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:2"));
  await app.waitUntil(() => state(app).includes("gen:1"));
  await app.waitFor("id:tool-call-group", { timeout: 10000 });
  expect(state(app)).toContain("route:session:ses_fx_timeline");
  app.dispose();
});

test("mod+r on a chat scrolled up reopens on the row the reader was on, and one at the end reopens at the end", async () => {
  const LIST = "id:agent-stream-list";
  const TIMELINE_SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_timeline" });
  // The rows on screen with their place against the list's top, by their text.
  const rowsShown = (app: App) => {
    const list = app.layout(LIST);
    const rows: { name: string; y: number; bottom: number }[] = [];
    for (let i = 0; i < app.count("id:stream-row"); i++) {
      const box = app.layout("id:stream-row >> nth=" + i);
      const name = (app.accessibility("id:stream-row >> nth=" + i)?.name ?? "").replace(/\s+/g, " ").slice(0, 48);
      if (!box || box.hidden || !list || !name || box.y + box.height <= list.y || box.y >= list.y + list.height) continue;
      rows.push({ name, y: Math.round(box.y - list.y), bottom: Math.round(box.y + box.height - list.y) });
    }
    return { rows: rows.sort((x, y) => x.y - y.y), height: Math.round(list?.height ?? 0) };
  };
  const reopen = async (app: App) => {
    await app.keyboard.press("mod+r");
    await app.waitUntil(() => state(app).includes("cores:2") && state(app).includes("gen:1"));
    await app.waitFor("id:stream-row", { timeout: 10000 });
    await app.waitUntil(() => app.count("id:reading-restoration-overlay") === 0);
    await app.wait(600);
  };
  const open2 = async () => {
    const app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": TIMELINE_SESSION } });
    await app.waitFor("id:tool-call-group", { timeout: 10000 });
    await app.wait(600);
    return app;
  };

  const up = await open2();
  for (let i = 0; i < 4; i++) await up.scroll(LIST, -300);
  await up.wait(300);
  const before = rowsShown(up);
  expect(before.rows.length).toBeGreaterThan(1);
  // Reloaded at once: the flush samples the reader's place itself, it does not wait for a quiet moment.
  await reopen(up);
  const after = rowsShown(up);
  console.log("RELOAD " + JSON.stringify({ before: before.rows, after: after.rows, stored: up.storage()["@hoorse:timeline/reading-positions"] ?? null }));
  for (const row of before.rows) {
    const now = after.rows.find((r) => r.name === row.name);
    expect(now).toBeDefined();
    expect(Math.abs(now!.y - row.y)).toBeLessThanOrEqual(2);
  }
  up.dispose();

  const end = await open2();
  const last = rowsShown(end).rows.at(-1)!;
  await reopen(end);
  const again = rowsShown(end);
  expect(again.rows.at(-1)?.name).toBe(last.name);
  expect(Math.abs(again.rows.at(-1)!.bottom - last.bottom)).toBeLessThanOrEqual(2);
  end.dispose();
}, 120_000);

test("a second reload rebuilds again and disposes the earlier cores", async () => {
  const app = await openSession();
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:2"));
  await app.keyboard.press("mod+r");
  await app.waitUntil(() => state(app).includes("cores:3"));
  expect(disposed(app)).toEqual([1, 2]);
  await app.waitFor("id:message-input");
  app.dispose();
});