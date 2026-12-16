// The Usage cards' own Refresh (OpenCode and OpenDesign): each re-reads its own source, keeps its figure
// until the new one arrives, spins while its read runs, and shows a failed refresh on its own card only. Over
// RefreshEntry's cards and probes (Change, Fail, Heal and Hold per source; Release; the read counts in "probe-reads").
//   nsh test src/features/usage/dev/refresh.test.tsx
import { expect, open, test, type App } from "nsh/test";
// The clock (open(…, { clock: {} })) runs a source's timers: its timeout and its quiet retry.

const PROBE = "./RefreshEntry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 860 };

const has = (app: App, scope: string, text: string) => app.shows(`${scope} >> text:${text}`);
/** The reads so far: OpenCode's and OpenDesign's counts. */
function reads(app: App) {
  const line = app.texts().find((text) => text.startsWith("opencode:")) ?? "";
  const match = /^opencode:(\d+) opendesign:(\d+)$/.exec(line);
  return {
    opencode: Number(match?.[1] ?? -1),
    opendesign: Number(match?.[2] ?? -1),
  };
}

/** The Refresh button sits in the card's header row: after the title, and level with it. */
function inHeader(app: App, title: string, button: string) {
  const text = app.layout(`text:${title}`);
  const refresh = app.layout(`id:${button}`);
  if (!text || !refresh) return false;
  const level = Math.abs(refresh.y + refresh.height / 2 - (text.y + text.height / 2)) < 8;
  return refresh.x > text.x + text.width && level;
}

/** Waits until every card's first read has answered (its Refresh is enabled). */
async function cardsReady(app: App) {
  await app.waitFor("id:cards");
  for (const card of ["usage-opencode", "usage-opendesign"]) {
    await app.waitFor(`id:${card}-refresh`);
    await app.waitUntil(() => app.enabled(`id:${card}-refresh`));
  }
}

type Reads = ReturnType<typeof reads>;

/** Each card's figure before and after its probe changes the source, and the other figure that must not move. */
const CARDS = [
  { key: "opendesign", name: "OpenDesign", before: "7% used", after: "20% used", others: [["id:usage-opencode", "23% used"]] },
  { key: "opencode", name: "OpenCode", before: "23% used", after: "50% used", others: [["id:usage-opendesign", "7% used"]] },
] as const;

function expectOnlyKeyRead(key: string, before: Reads, after: Reads) {
  expect(after[key as "opencode" | "opendesign"]).toBe(before[key as "opencode" | "opendesign"] + 1);
  if (key !== "opencode") expect(after.opencode).toBe(before.opencode);
  if (key !== "opendesign") expect(after.opendesign).toBe(before.opendesign);
}

for (const card of CARDS) {
  const scope = `id:usage-${card.key}`;
  const refresh = `id:usage-${card.key}-refresh`;
  test(`the ${card.name} card's Refresh re-reads ${card.name} alone, and only its figure moves`, async () => {
    const app = await open(PROBE, WINDOW);
    await cardsReady(app);
    expect(has(app, scope, card.before)).toBe(true);
    expect(app.accessibility(refresh)?.label).toBe(`Refresh ${card.name}`);
    expect(inHeader(app, card.name, refresh.slice(3))).toBe(true);
    const before = reads(app);
    await app.press(`id:probe-${card.key}-change`);
    await app.press(refresh);
    await app.waitUntil(() => has(app, scope, card.after));
    await app.waitUntil(() => app.enabled(refresh));
    expectOnlyKeyRead(card.key, before, reads(app));
    for (const [otherScope, figure] of card.others) expect(has(app, otherScope, figure)).toBe(true);
    expect(app.shows(`id:usage-${card.key}-refresh-error`)).toBe(false);
    app.dispose();
  });
}

test("a failed refresh shows on its own card; the other cards keep their figures and refresh on", async () => {
  const app = await open(PROBE, WINDOW);
  await cardsReady(app);
  await app.press("id:probe-opendesign-fail");
  await app.press("id:usage-opendesign-refresh");
  await app.waitFor("id:usage-opendesign-refresh-error");
  expect(has(app, "id:usage-opendesign", "OpenDesign quota read failed")).toBe(true);
  expect(has(app, "id:usage-opendesign", "7% used")).toBe(true);
  expect(app.shows("id:usage-opendesign-retained")).toBe(true);
  expect(app.enabled("id:usage-opendesign-refresh")).toBe(true);
  expect(app.shows("id:usage-error")).toBe(false);
  expect(app.shows("id:usage-opencode-refresh-error")).toBe(false);
  // Another card refreshes fine while OpenDesign's error stands.
  await app.press("id:probe-opencode-change");
  await app.press("id:usage-opencode-refresh");
  await app.waitUntil(() => has(app, "id:usage-opencode", "50% used"));
  await app.waitUntil(() => app.enabled("id:usage-opencode-refresh"));
  expect(app.shows("id:usage-opencode-refresh-error")).toBe(false);
  expect(has(app, "id:usage-opendesign", "OpenDesign quota read failed")).toBe(true);
  // A refresh that answers clears the card's error and its last-known note.
  await app.press("id:probe-opendesign-heal");
  await app.press("id:usage-opendesign-refresh");
  await app.waitUntil(() => !app.shows("id:usage-opendesign-refresh-error") && app.enabled("id:usage-opendesign-refresh"));
  expect(app.shows("id:usage-opendesign-retained")).toBe(false);
  app.dispose();
});

test("the card's Refresh spins while its read runs, and keeps the figure until the new one arrives", async () => {
  const app = await open(PROBE, WINDOW);
  await cardsReady(app);
  await app.press("id:probe-opendesign-change");
  await app.press("id:probe-opendesign-hold");
  await app.press("id:usage-opendesign-refresh");
  await app.waitFor("id:usage-opendesign-refresh >> role:progressbar[Loading]");
  expect(app.enabled("id:usage-opendesign-refresh")).toBe(false);
  expect(has(app, "id:usage-opendesign", "7% used")).toBe(true);
  expect(app.shows("id:usage-opendesign-refresh-error")).toBe(false);
  await app.press("id:probe-release");
  await app.waitUntil(() => has(app, "id:usage-opendesign", "20% used"));
  await app.waitUntil(() => app.enabled("id:usage-opendesign-refresh"));
  expect(app.shows("id:usage-opendesign-refresh >> role:progressbar[Loading]")).toBe(false);
  app.dispose();
});

test("a dropped read shows on its card, and the line clears once the source reads again, with no press", async () => {
  const app = await open(PROBE, { ...WINDOW, clock: {} });
  await cardsReady(app);
  await app.press("id:probe-opencode-drop");
  await app.press("id:usage-opencode-refresh");
  await app.waitFor("id:usage-opencode-refresh-error");
  expect(has(app, "id:usage-opencode", "Connection lost")).toBe(true);
  // The quiet retry (about a second) reads again and answers: the card heals without a press.
  await app.clock!.runFor(2_000);
  await app.waitUntil(() => !app.shows("id:usage-opencode-refresh-error"));
  expect(has(app, "id:usage-opencode", "23% used")).toBe(true);
  app.dispose();
});

test("a read that times out shows on its card, and clears once the held read answers", async () => {
  const app = await open(PROBE, { ...WINDOW, clock: {} });
  await cardsReady(app);
  await app.press("id:probe-opencode-hold");
  await app.press("id:usage-opencode-refresh");
  // The read hangs; the source gives up after 30 s and reads again.
  await app.clock!.runFor(31_000);
  await app.waitFor("id:usage-opencode-refresh-error");
  expect(has(app, "id:usage-opencode", "Reading OpenCode usage timed out.")).toBe(true);
  expect(has(app, "id:usage-opencode", "23% used")).toBe(true);
  await app.press("id:probe-release");
  await app.waitUntil(() => !app.shows("id:usage-opencode-refresh-error"));
  expect(has(app, "id:usage-opencode", "23% used")).toBe(true);
  app.dispose();
});

test("a press while a card's read runs starts no second read", async () => {
  const app = await open(PROBE, WINDOW);
  await cardsReady(app);
  const before = reads(app);
  await app.press("id:probe-opendesign-hold");
  await app.press("id:usage-opendesign-refresh");
  await app.waitFor("id:usage-opendesign-refresh >> role:progressbar[Loading]");
  // The button is unavailable while its read runs: a second press is refused and starts no read.
  await expect(app.press("id:usage-opendesign-refresh")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.press("id:probe-release");
  await app.waitUntil(() => app.enabled("id:usage-opendesign-refresh"));
  expect(reads(app).opendesign).toBe(before.opendesign + 1);
  app.dispose();
});

test("the host offline disables each card's Refresh; it is available again when the host is", async () => {
  const app = await open(PROBE, WINDOW);
  await cardsReady(app);
  await app.press("id:probe-offline");
  // Each card's figure stays through the offline host; its Refresh is unavailable.
  const cards = [
    { scope: "id:usage-opencode", refresh: "id:usage-opencode-refresh", figure: "23% used" },
    { scope: "id:usage-opendesign", refresh: "id:usage-opendesign-refresh", figure: "7% used" },
  ];
  for (const card of cards) {
    await app.waitUntil(() => !app.enabled(card.refresh));
    expect(has(app, card.scope, card.figure)).toBe(true);
  }
  await app.press("id:probe-online");
  for (const card of cards) await app.waitUntil(() => app.enabled(card.refresh));
  app.dispose();
});
