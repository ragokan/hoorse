// Trustme's GenUI slot in the agent page's timeline (src/trustme/genui/slot.tsx): a chat with a card opens. A slot that
// started empty on every mount and grew when its renderer arrived changed its row's height each time, and the timeline
// mounted the row again, a loop that froze the chat. Run from packages/app: nsh test src/trustme/chat/dev/genui-slot.test.tsx
import { expect, open, test } from "nsh/test";

const ROUTE_KEY = "@hoorse:app/last-route";
// fixture.ts's MAIN_SESSION_ID (the core fixture's needsPermission session) and its answer above the split-cost widget.
// The test runner can't bundle the fixture core, so they are written out here.
const MAIN_SESSION_ID = "ses_fx_permission";
const ANSWER = "Three ways it is 14 each, with the tip in.";

test("phone: the main chat with its widget card opens and settles", async () => {
  using app = await open("./Entry.tsx", {
    platform: "ios",
    storage: { [ROUTE_KEY]: JSON.stringify({ kind: "session", hostId: "local", sessionId: MAIN_SESSION_ID }) },
    colorScheme: "dark",
  });
  await app.waitFor(`text:${ANSWER}`, { timeout: 20_000 });
  await app.wait(1500);
  expect(app.count(`text:${ANSWER}`)).toBeGreaterThan(0);
  expect(app.count("text:Hoorse ran into a problem.")).toBe(0);
});