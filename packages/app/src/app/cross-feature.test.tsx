// Headless tests of the cross-feature commands (Reveal in Files, Add to chat).
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/cross-feature-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const text = (app: { texts(): string[] }, prefix: string) => app.texts().find((t) => t.startsWith(prefix)) ?? "";

test("Reveal in Files hands the folder-relative path to the handler and shows the Files tab", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.press("id:open-probe");
  await app.waitFor("id:probe-count");
  expect(text(app, "active:").startsWith("active:tab_")).toBe(true);
  await app.press("id:reveal");
  await app.waitUntil(() => text(app, "results:") === "results:reveal inside:true outside:false");
  expect(text(app, "reveals:")).toBe("reveals:src/a.ts expand:true");
  expect(text(app, "active:")).toBe("active:files");
});

test("Add to chat goes to the session showing the folder, once the composer handles it", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.waitFor("text:can-add:false");
  await app.press("id:add-to-chat");
  await app.waitUntil(() => text(app, "results:") === "results:chat whole:false lines:false outside:false");
  await app.press("id:install-chat");
  await app.waitFor("text:can-add:true");
  await app.press("id:add-to-chat");
  await app.waitUntil(() => text(app, "results:") === "results:chat whole:true lines:true outside:false");
  expect(text(app, "chats:")).toBe("chats:local/ses_fx_idle src/a.ts whole in:true|local/ses_fx_idle src/b.ts 3-9 in:true");
});