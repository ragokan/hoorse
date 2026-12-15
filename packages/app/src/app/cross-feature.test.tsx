// Headless tests of per-tab state and the cross-feature commands (Reveal in Files, Add to chat).
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/cross-feature-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const SIDE_PANEL_KEY = "@hoorse:app/side-panel";
const text = (app: { texts(): string[] }, prefix: string) => app.texts().find((t) => t.startsWith(prefix)) ?? "";

test("a tab's state is typed, saved with its tab and read back at launch", async () => {
  const first = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await first.waitFor("id:placeholder-session");
  await first.press("id:open-probe");
  await first.waitFor("text:count:0");
  expect(text(first, "raw:")).toBe("raw:null");
  await first.press("id:probe-inc");
  await first.press("id:probe-inc");
  await first.waitFor("text:count:2");
  expect(text(first, "raw:")).toBe('raw:{"count":2}');
  // Files' state lives on the panel.
  await first.press("id:set-fixed");
  await first.waitFor('text:fixed:{"collapsedFilePaths":["a.ts"],"treeVisible":true}');
  await first.waitUntil(() => (first.storage()[SIDE_PANEL_KEY] ?? "").includes('"fixedTabStates"'));
  const saved = first.storage()[SIDE_PANEL_KEY]!;
  expect(saved.includes('"state":{"count":2}')).toBe(true);
  first.dispose();

  const second = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:app/last-route": SESSION_ROUTE, [SIDE_PANEL_KEY]: saved },
  });
  await second.waitFor("text:count:2");
  expect(text(second, "fixed:")).toBe('fixed:{"collapsedFilePaths":["a.ts"],"treeVisible":true}');
  second.dispose();

  // A saved value the kind cannot parse reads as its fallback.
  const corrupt = saved.replace('"state":{"count":2}', '"state":{"count":"two"}');
  const third = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:app/last-route": SESSION_ROUTE, [SIDE_PANEL_KEY]: corrupt },
  });
  await third.waitFor("text:count:0");
  expect(text(third, "raw:")).toBe('raw:{"count":"two"}');
  third.dispose();
});

test("Reveal in Files hands the folder-relative path to the handler and shows the Files tab", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.press("id:open-probe");
  await app.waitFor("id:probe-count");
  expect(text(app, "active:").startsWith("active:tab_")).toBe(true);
  await app.press("id:reveal");
  await app.waitUntil(() => text(app, "results:") === "results:reveal inside:true outside:false");
  expect(text(app, "reveals:")).toBe("reveals:src/a.ts expand:true");
  expect(text(app, "active:")).toBe("active:files");
  app.dispose();
});

test("Add to chat goes to the session showing the folder, once the composer handles it", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.waitFor("text:can-add:false");
  await app.press("id:add-to-chat");
  await app.waitUntil(() => text(app, "results:") === "results:chat whole:false lines:false outside:false");
  await app.press("id:install-chat");
  await app.waitFor("text:can-add:true");
  await app.press("id:add-to-chat");
  await app.waitUntil(() => text(app, "results:") === "results:chat whole:true lines:true outside:false");
  expect(text(app, "chats:")).toBe("chats:local/ses_fx_idle src/a.ts whole in:true|local/ses_fx_idle src/b.ts 3-9 in:true");
  app.dispose();
});