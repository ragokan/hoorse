// The side panel's session and Side chat tabs' marks (workspace-tab-presentation.tsx `unread`, `statusBucket`).
//   nsh test src/features/session/tab-presentation.test.ts
import { expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../core/fixtures";
import { sessionTabStatus, sideChatUnread } from "./tab-presentation";

async function until(condition: () => boolean, what: string, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function readyCore() {
  const core = createFixtureCore({ streamDelayMs: 5, offlineHost: false });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host");
  return { core, host };
}

test("status: sessionActivityState, with the source's \"done\" as no mark", async () => {
  const { host } = await readyCore();
  expect(sessionTabStatus(host, fixtureIds.needsPermission)).toBe("needs_input");
  expect(sessionTabStatus(host, fixtureIds.needsAnswer)).toBe("needs_input");
  expect(sessionTabStatus(host, fixtureIds.working)).toBe("running");
  expect(sessionTabStatus(host, fixtureIds.waitingRetry)).toBe("running");
  expect(sessionTabStatus(host, fixtureIds.failed)).toBe("failed");
  expect(sessionTabStatus(host, fixtureIds.readyToReview)).toBe(null);
  expect(sessionTabStatus(host, fixtureIds.idle)).toBe(null);
  expect(sessionTabStatus(host, "ses_missing")).toBe(null);
});

test("unread: a reply that finished after the last look, held while the session still works", async () => {
  const { core, host } = await readyCore();
  // idle after viewed
  expect(sideChatUnread(host, fixtureIds.readyToReview)).toBe(true);
  // idle at viewed, and no idle at all
  expect(sideChatUnread(host, fixtureIds.longTimeline)).toBe(false);
  expect(sideChatUnread(host, fixtureIds.childRunning)).toBe(false);
  expect(sideChatUnread(host, "ses_missing")).toBe(false);
  const turn = fixtureTransport(core).streamTurn(fixtureIds.readyToReview, { text: "Again." });
  await until(() => host.sessionStatus(fixtureIds.readyToReview)?.type === "busy", "the turn");
  expect(sideChatUnread(host, fixtureIds.readyToReview)).toBe(false);
  await turn;
  await until(() => host.sessionStatus(fixtureIds.readyToReview)?.type !== "busy", "the turn's end");
  expect(sideChatUnread(host, fixtureIds.readyToReview)).toBe(true);
});
