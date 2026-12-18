// A question answered on another device (a phone) reaches this one live: the card on screen closes and the chat's
// sidebar row leaves Needs You, without reopening the chat (testing/answer-elsewhere-app.tsx).
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/answer-elsewhere-app.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_question" });
const ROW = "id:sidebar-session-row-ses_fx_question";

test("a question answered on another device closes its card here, and its row leaves Needs You", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: SESSION } });
  const rowLabel = () => app.accessibility(ROW)?.label ?? "";
  await app.waitFor("id:question-form-card", { timeout: 10_000 });
  await app.waitUntil(() => rowLabel().includes("Needs You"));
  await app.host.send("dev.answer-elsewhere", {});
  await app.waitUntil(() => app.count("id:question-form-card") === 0, { timeout: 10_000 });
  await app.waitUntil(() => !rowLabel().includes("Needs You"));
  expect(app.storage()[ROUTE_KEY]).toContain("ses_fx_question");
});
