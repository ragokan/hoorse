// Headless tests of the "Sent by <name>" author line above user messages (metadata.trustme.author).
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "../../agents/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const ROUTE_KEY = "@hoorse:app/last-route";
const at = (route: Record<string, unknown>, storage: Record<string, string> = {}) => ({
  ...WINDOW,
  storage: { [ROUTE_KEY]: JSON.stringify(route), ...storage },
});
const IDLE = { kind: "session", hostId: "local", sessionId: "ses_fx_idle" };
const WORKING = { kind: "session", hostId: "local", sessionId: "ses_fx_working" };

await warmUp(ENTRY, at(IDLE));

test("a user message annotated with metadata.trustme.author shows Sent by <name> and the person's avatar above it", async () => {
  const app = await open(ENTRY, at(IDLE));
  await app.waitFor("id:user-message-author");
  expect(app.accessibility("id:user-message-author")?.label).toBe("Sent by Sam");
  expect(app.texts()).toContain("Sent by Sam");
  await app.waitFor("id:user-message-author >> id:person-avatar-image");
  expect(app.count("id:user-message-author >> id:person-avatar-fallback")).toBe(0);
  expect(app.count("id:user-message >> id:user-message-author")).toBe(1);
  const author = app.layout("id:user-message-author")!;
  const bubble = app.layout("id:user-message-text")!;
  expect(author.y).toBeLessThan(bubble.y);
  // The header's leading slot shows the agent icon for the session's folder.
  await app.waitFor("id:workspace-header-agent-icon");
  app.dispose();
});

test("a user message without metadata.trustme.author shows no author line", async () => {
  const app = await open(ENTRY, at(WORKING));
  await app.waitFor("id:user-message");
  expect(app.count("id:user-message-author")).toBe(0);
  expect(app.texts().some((text) => text.startsWith("Sent by "))).toBe(false);
  app.dispose();
});
