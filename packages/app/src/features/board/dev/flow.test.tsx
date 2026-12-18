// The Board ↔ Work flow end to end, over the whole app and the fake Board source (PLAN §1.10, §1.12): the Board, Start
// session from an item, the new session's Work card linking it, its Board link, and the item page listing the session.
//   nsh test src/features/board/dev/flow.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const AURORA = "northwind/aurora";
const REF = `${AURORA}#387`;
const TITLE = "#387 Sign-in: keep the redirect after a password reset";
const PROMPT = `Pick up #387 (https://github.com/${AURORA}/issues/387). Read it and its comments with gh, then work on it.`;

function at(route: object, platform: "macos" | "android", width: number, height: number) {
  return { clock: {}, platform, width, height, storage: { "@hoorse:app/last-route": JSON.stringify(route), "@hoorse:dev/board": "{}" } };
}

async function startFromMenu(app: App): Promise<void> {
  await app.waitFor("id:board-item-more", { timeout: 10_000 });
  await app.press("id:board-item-more");
  await app.waitFor("id:board-start-here", { timeout: 10_000 });
  await app.press("id:board-start-here");
  await app.waitFor("id:route-session", { timeout: 10_000 });
}

test("Board → Start session → the new session's Work card links #387 → its Board link → the item page lists the session", async () => {
  const app = await open(ENTRY, at({ kind: "board" }, "macos", 1440, 860));
  await app.waitFor(`id:project-card-${REF}`, { timeout: 10_000 });
  await app.press(`id:project-card-${REF}`);
  await app.waitFor("id:board-item-page");
  // Nobody works on #387 yet.
  expect(app.texts()).not.toContain(TITLE);
  await startFromMenu(app);
  // The composer holds the prompt, not sent.
  await app.waitUntil(() => app.value("id:message-input") === PROMPT);
  // The Work card beside the chat links #387, with no agent: "Linked".
  await app.waitFor(`id:work-link-${REF}`, { timeout: 10_000 });
  await app.press(`id:work-link-${REF}`);
  await app.waitFor("id:work-link-board");
  await app.press("id:work-link-board");
  // The item page, through the Board, lists the session that links it.
  await app.waitFor("id:board-item-page", { timeout: 10_000 });
  await app.waitFor("id:board-sessions", { timeout: 10_000 });
  await app.waitUntil(() => app.texts().includes(TITLE));
  app.dispose();
});

test("phone: Start session from the item sheet closes the sheet's route first, so the session sits on the list", async () => {
  const app = await open(ENTRY, at({ kind: "board", item: REF }, "android", 390, 844));
  await app.waitFor("id:board-item-sheet", { timeout: 10_000 });
  await startFromMenu(app);
  await app.waitUntil(() => app.value("id:message-input") === PROMPT);
  const history = JSON.parse(app.storage()["@hoorse:dev/board-history"] ?? "[]") as { kind: string; item?: string }[];
  expect(history.at(-1)?.kind).toBe("session");
  expect(history.at(-2)).toEqual({ kind: "board" });
  expect(history.some((entry) => entry.kind === "board" && entry.item)).toBe(false);
  app.dispose();
});